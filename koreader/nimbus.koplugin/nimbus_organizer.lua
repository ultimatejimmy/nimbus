--[[--
nimbus_organizer.lua
Moves books on this device into the folders they have in the cloud library, and reads the
metadata.calibre files Calibre leaves on a device, which say which book each file is.
--]]

local ok_lfs, lfs = pcall(require, "libs/libkoreader-lfs")
if not ok_lfs or not lfs then
    ok_lfs, lfs = pcall(require, "lfs")
end

local Settings = require("nimbus_settings")
local Logger = require("nimbus_logger")
local ok_loc, Localization = pcall(require, "localization_nimbus")
local _ = (ok_loc and Localization and Localization.getHelper) and Localization:getHelper() or require("gettext")

local Organizer = {}

local CALIBRE_NAMES = { "metadata.calibre", ".metadata.calibre" }
local _calibre_cache = {}

-- rapidjson keeps nulls intact, which matters when the file is written back.
local function codec()
    local ok, rapidjson = pcall(require, "rapidjson")
    if ok and rapidjson then return rapidjson, true end
    local ok_json, json = pcall(require, "json")
    return ok_json and json or nil, false
end

local function readCalibreFile(path)
    local f = io.open(path, "rb")
    if not f then return nil end
    local body = f:read("*a")
    f:close()
    local json = codec()
    if not json then return nil end
    local ok, data = pcall(json.decode, body)
    return (ok and type(data) == "table") and data or nil
end

--- The metadata.calibre of one folder: { path, books, by_lpath }, or nil. Reread when it changes.
local function calibreIn(dir)
    for _, name in ipairs(CALIBRE_NAMES) do
        local path = dir .. "/" .. name
        local attr = lfs and lfs.attributes(path)
        if attr and attr.mode == "file" then
            local stamp = tostring(attr.modification) .. ":" .. tostring(attr.size)
            local cached = _calibre_cache[path]
            if not cached or cached.stamp ~= stamp then
                cached = { path = path, stamp = stamp, books = readCalibreFile(path) or {}, by_lpath = {} }
                for _, book in ipairs(cached.books) do
                    if type(book) == "table" and type(book.lpath) == "string" then
                        cached.by_lpath[book.lpath] = book
                    end
                end
                _calibre_cache[path] = cached
            end
            return cached
        end
    end
    return nil
end

--- Calibre's record of a file, from the nearest metadata.calibre above it.
-- @return table|nil book record, table|nil the file it came from, string|nil its folder
function Organizer.calibreRecord(filepath)
    local dir = tostring(filepath or ""):match("^(.*)/[^/]+$")
    while dir and dir ~= "" do
        local found = calibreIn(dir)
        if found then
            local record = found.by_lpath[filepath:sub(#dir + 2)]
            if record then return record, found, dir end
        end
        dir = dir:match("^(.*)/[^/]+$")
    end
    return nil
end

--- Tells Calibre's record where a file went, so Calibre doesn't think it was deleted.
local function moveCalibreRecord(from, to)
    local record, found, dir = Organizer.calibreRecord(from)
    local json, keeps_nulls = codec()
    if not record or not keeps_nulls or to:sub(1, #dir + 1) ~= dir .. "/" then return end
    record.lpath = to:sub(#dir + 2)
    local ok, body = pcall(json.encode, found.books)
    if ok and body then Settings.writeAtomicFile(found.path, body) end
    _calibre_cache[found.path] = nil
end

local function statePath()
    return Settings.getNimbusDir() .. "/organized.lua"
end

local function openDocument()
    local reader = package.loaded["apps/reader/readerui"]
    local document = reader and reader.instance and reader.instance.document
    return document and document.file
end

local function rootOf(path, roots)
    local best
    for _, root in ipairs(roots) do
        local r = tostring(root):gsub("/+$", "")
        if r ~= "" and path:sub(1, #r + 1) == r .. "/" and (not best or #r > #best) then best = r end
    end
    return best
end

local function move(from, to)
    local ok_util, util = pcall(require, "util")
    if ok_util and util.makePath then util.makePath(to:match("^(.*)/[^/]+$")) end
    local Clipboard = require("nimbus_clipboard")
    return Clipboard.transfer("cut", from, to, false)
end

--- Moves each linked book into its cloud folder, keeping its file name. A book is placed once per
-- cloud folder, so moving it by hand afterwards sticks until its cloud folder changes. Must run in
-- the main process: reading history and collections are held in memory there.
-- @return number of books moved
function Organizer.run(catalog)
    if not Settings.load().match_cloud_folders then return 0 end
    if type(catalog) ~= "table" or type(catalog.books) ~= "table" then return 0 end
    local Scanner = require("nimbus_scanner")
    local books = Scanner.getCachedLocalBooks(catalog)

    local copies = {}
    for _, book in ipairs(books) do
        if book.cloud_id then
            copies[book.cloud_id] = (copies[book.cloud_id] or 0) + #Scanner.localPathsOf(book)
        end
    end

    local state = Settings.readLuaTable(statePath()) or {}
    local roots = Scanner.getEffectiveBooksDirs()
    local open_file = openDocument()
    local ops, changed = {}, false

    for _, book in ipairs(books) do
        local id, from = book.cloud_id, book.local_path
        local entry = id and catalog.books[id]
        if entry and not entry.deleted and from and from ~= open_file and copies[id] == 1 then
            local rel = Scanner.safeRelativeDir(entry.relative_dir)
            local root = rootOf(from, roots)
            -- An empty folder only counts when someone chose the top level on purpose.
            if root and (rel ~= "" or entry.relative_dir_set_at) and state[id] ~= rel
                    and lfs.attributes(from, "mode") == "file" then
                local to = root .. (rel ~= "" and ("/" .. rel) or "") .. "/" .. from:match("([^/]+)$")
                if to == from then
                    state[id], changed = rel, true
                elseif not lfs.attributes(to, "mode") then
                    if move(from, to) then
                        moveCalibreRecord(from, to)
                        table.insert(ops, { from = from, to = to })
                        state[id], changed = rel, true
                    else
                        Logger.warn("Could not move book into its cloud folder: " .. from)
                    end
                end
            end
        end
    end

    if #ops > 0 then
        Scanner.applyPaste(ops, "cut")
        -- KOReader's file list would otherwise keep showing the old places.
        local files = package.loaded["apps/filemanager/filemanager"]
        if files and files.instance and files.instance.onRefresh then pcall(files.instance.onRefresh, files.instance) end
    end
    if changed then Settings.writeLuaTable(statePath(), state) end
    return #ops
end

--- Runs after a sync and says how many books moved. Never lets an error reach the sync.
function Organizer.runAfterSync(catalog)
    local ok, moved = pcall(Organizer.run, catalog)
    if not ok then
        Logger.warn("Matching cloud folders failed: " .. tostring(moved))
        return 0, nil
    end
    if moved == 0 then return 0, nil end
    Logger.info("Moved " .. moved .. " book(s) into their cloud folders")
    return moved, string.format(_("Moved %d book(s) into your cloud folders"), moved)
end

return Organizer
