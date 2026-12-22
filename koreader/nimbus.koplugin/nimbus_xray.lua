--[[--
nimbus_xray.lua
Shares what the X-Ray plugin knows about a book with the web reader.

X-Ray keeps its data beside each book. When that file has changed, a copy goes to
_sync/devices/<device>/xray/<book id>.json with the chapter each entry first appears in, so the
web reader can hide what has not been reached yet. X-Ray's own files are only ever read.
--]]

local Settings = require("nimbus_settings")
local Cloud = require("nimbus_cloud")
local Http = require("nimbus_http")
local Logger = require("nimbus_logger")

local XRay = {}

local FORMAT = 1
-- X-Ray's own limit for files from elsewhere.
local MAX_BYTES = 5 * 1024 * 1024
local KINDS = { "characters", "locations", "terms", "historical_figures" }

function XRay.statePath()
    return Settings.getAccountDir() .. "/xray_state.lua"
end

local function str(v)
    if type(v) == "string" and v:match("%S") then return v end
end

-- The entries of a list in order, even if some numbers are missing.
local function items(list)
    local keys, out = {}, {}
    for k, v in pairs(type(list) == "table" and list or {}) do
        if type(k) == "number" and type(v) == "table" then table.insert(keys, k) end
    end
    table.sort(keys)
    for _, k in ipairs(keys) do table.insert(out, list[k]) end
    return out
end

-- An empty table would become {} in JSON where a list is expected.
local function orNil(list)
    if next(list) ~= nil then return list end
end

local function gate(g)
    if type(g) ~= "table" then return nil end
    return { chapter_index = tonumber(g.chapter_index), chapter_pct = tonumber(g.chapter_pct) }
end

local function describe(e)
    return str(e.biography) or str(e.definition) or str(e.description)
end

local function buildEntity(e)
    local name = str(e.name)
    if not name then return nil end
    local out = {
        name = name,
        role = str(e.role),
        status = str(e.status),
        category = str(e.category),
        description = describe(e),
        prior = (e.source == "series_prior" or (e.source_book ~= nil and not e.visible_from)) or nil,
    }
    if type(e.visible_from) == "table" then out.visible_from = gate(e.visible_from) end

    local aliases = {}
    for _, alias in ipairs(type(e.aliases) == "table" and e.aliases or {}) do
        if str(alias) then table.insert(aliases, alias) end
    end
    out.aliases = orNil(aliases)
    local alias_gates = {}
    for alias, g in pairs(type(e.alias_visible_from) == "table" and e.alias_visible_from or {}) do
        if type(alias) == "string" then alias_gates[alias] = gate(g) end
    end
    out.alias_visible_from = orNil(alias_gates)

    local states = {}
    local function addState(at, fields)
        local state = gate(at)
        state.name, state.role, state.status = str(fields.name), str(fields.role), str(fields.status)
        state.description = describe(fields)
        table.insert(states, state)
    end
    for _, s in ipairs(items(e.states)) do
        if not s.stale then addState(s, s) end
    end
    -- The reader's own corrections apply from where they were made, over what X-Ray had by then.
    for _, edit in ipairs(items(e.user_edits)) do
        if type(edit.fields) == "table" then
            if #states > 0 then
                addState(edit, edit.fields)
            else
                for _, key in ipairs({ "name", "role", "status", "description" }) do
                    out[key] = str(edit.fields[key]) or out[key]
                end
            end
        end
    end
    out.states = orNil(states)
    return out
end

--- X-Ray's data in the layout the web reader uses, or nil when there is nothing in it.
function XRay.build(data, toc)
    if type(data) ~= "table" then return nil end
    local out = { version = FORMAT, updated_at = os.date("!%Y-%m-%dT%H:%M:%SZ"), toc = orNil(toc or {}) }
    local any = false
    for _, kind in ipairs(KINDS) do
        local list = {}
        for _, entity in ipairs(items(data[kind])) do
            local built = buildEntity(entity)
            if built then table.insert(list, built) end
        end
        out[kind] = orNil(list)
        any = any or #list > 0
    end
    return any and out or nil
end

local function flatten(nodes, list)
    for _, node in ipairs(type(nodes) == "table" and nodes or {}) do
        if type(node) == "table" then
            table.insert(list, node)
            flatten(#node > 0 and node or node.sub_item_table or node.children, list)
        end
    end
    return list
end

--- What an upload needs from the open book. Reads the file's time and size but not the file, so
-- it is cheap enough for the main process.
-- @return table|nil nil when X-Ray has nothing for this book
function XRay.prepare(ui, filepath)
    local doc = ui and ui.document
    if not (doc and filepath) then return nil end
    local lfs = require("libs/libkoreader-lfs")
    local dir = require("docsettings"):getSidecarDir(filepath)
    local job
    -- X-Ray itself uses whichever of the two is newer.
    for _, name in ipairs({ "xray_cache.lua", "xray_cache.json" }) do
        local attr = lfs.attributes(dir .. "/" .. name)
        if type(attr) == "table" and attr.mode == "file" and attr.size > 0 and attr.size <= MAX_BYTES
            and (not job or attr.modification > job.modification) then
            job = { path = dir .. "/" .. name, modification = attr.modification, size = attr.size }
        end
    end
    if not job then return nil end

    local total = doc.getPageCount and tonumber(doc:getPageCount()) or 0
    job.toc = {}
    if total > 0 and doc.getToc then
        for _, node in ipairs(flatten(doc:getToc(), {})) do
            table.insert(job.toc, {
                title = str(node.title) or "",
                percent = math.max(0, math.min(1, ((tonumber(node.page) or 1) - 1) / total)),
            })
        end
    end
    job.sig = string.format("%d:%d:%d:%d", FORMAT, job.modification, job.size, #job.toc)
    return job
end

local function readData(path)
    if path:match("%.json$") then
        local f = io.open(path, "rb")
        if not f then return nil end
        local body = f:read("*a")
        f:close()
        return Http.jsonDecode(body)
    end
    local chunk = loadfile(path)
    if not chunk then return nil end
    -- The file is only a table, so it needs none of KOReader's functions.
    if setfenv then setfenv(chunk, {}) end
    local ok, data = pcall(chunk)
    return ok and data or nil
end

--- Uploads the data if it changed since the last upload. Meant for a background task.
function XRay.upload(book_id, job)
    if not (book_id and job) then return end
    local state = Settings.readLuaTable(XRay.statePath()) or {}
    if state[book_id] == job.sig then return end
    -- An odd file must not stop the rest of the sync this is part of.
    local ok_build, data = pcall(function() return XRay.build(readData(job.path), job.toc) end)
    if not ok_build then Logger.warn("Could not read X-Ray data: " .. tostring(data)) end
    if not ok_build or not data then return end
    local rel = "_sync/devices/" .. Settings.load().device_id .. "/xray/" .. book_id .. ".json"
    Cloud.uploadString(rel, Http.jsonEncode(data), "application/json", function(ok, err)
        if not ok then
            Logger.warn("X-Ray upload failed: " .. tostring(err))
            return
        end
        state[book_id] = job.sig
        Settings.writeLuaTable(XRay.statePath(), state)
    end)
end

return XRay
