--[[--
nimbus_settings.lua
Settings persistence, device slug generation, book link map, and 1-tap backup.koplugin importer.
--]]

local ok_ds, DataStorage = pcall(require, "datastorage")
local ok_util, util = pcall(require, "util")
local ok_lfs, lfs = pcall(require, "libs/libkoreader-lfs")
if not ok_lfs or not lfs then
    ok_lfs, lfs = pcall(require, "lfs")
end

local Constants = require("nimbus_constants")
local Accounts = require("nimbus_accounts")

local Settings = {}

local function getDataDir()
    return (ok_ds and DataStorage and DataStorage.getDataDir and DataStorage:getDataDir()) or "."
end

function Settings.getNimbusDir()
    return getDataDir() .. "/settings/nimbus"
end

function Settings.getCacheDir()
    return getDataDir() .. "/cache/nimbus"
end

--- Where the current account keeps its own files.
function Settings.getAccountDir()
    return Accounts.dirFor(Accounts.currentId())
end

function Settings.getCoversCacheDir()
    return Settings.getCacheDir() .. "/covers"
end

function Settings.getDefaultDownloadDir()
    return getDataDir() .. "/nimbus_books"
end

local function ensureDir(path)
    if util and util.makePath then
        util.makePath(path)
    elseif lfs and lfs.mkdir then
        local made = path:sub(1, 1) == "/" and "" or "."
        for part in path:gmatch("[^/]+") do
            made = made .. "/" .. part
            lfs.mkdir(made)
        end
    end
end

local function serializeLua(tbl)
    local seen = {}
    local function ser(o, indent)
        indent = indent or ""
        local next_indent = indent .. "    "
        local t = type(o)
        if t == "number" then
            if o ~= o or o == math.huge or o == -math.huge then
                return "nil"
            end
            return tostring(o)
        elseif t == "boolean" then
            return tostring(o)
        elseif t == "string" then
            return string.format("%q", o)
        elseif t == "table" then
            if seen[o] then return "{}" end
            seen[o] = true
            local lines = { "{\n" }
            for k, v in pairs(o) do
                local kt = type(k)
                local vt = type(v)
                if (kt == "string" or kt == "number" or kt == "boolean")
                    and (vt == "string" or vt == "number" or vt == "boolean" or vt == "table") then
                    local key_str
                    if kt == "string" and k:match("^[%a_][%a%d_]*$") then
                        key_str = k
                    else
                        key_str = "[" .. ser(k) .. "]"
                    end
                    table.insert(lines, string.format("%s%s = %s,\n", next_indent, key_str, ser(v, next_indent)))
                end
            end
            seen[o] = nil
            table.insert(lines, indent .. "}")
            return table.concat(lines)
        end
        return "nil"
    end
    return "return " .. ser(tbl) .. "\n"
end

function Settings.readLuaTable(path)
    local ok, data = pcall(dofile, path)
    if ok and type(data) == "table" then
        return data
    end
    return nil
end

function Settings.writeAtomicFile(path, content)
    local dir = path:match("^(.*)/[^/]+$")
    if dir then ensureDir(dir) end
    local tmp = path .. ".tmp"
    local f = io.open(tmp, "wb")
    if not f then return false end
    f:write(content)
    f:close()
    os.remove(path)
    if os.rename(tmp, path) then
        return true
    end
    os.remove(tmp)
    return false
end

function Settings.writeLuaTable(path, tbl)
    return Settings.writeAtomicFile(path, serializeLua(tbl))
end

local function getJsonCodec()
    local ok_j, j = pcall(require, "json")
    if ok_j and j and j.encode and j.decode then return j end
    local ok_dk, dk = pcall(require, "dkjson")
    if ok_dk and dk and dk.encode and dk.decode then return dk end
    return nil
end

function Settings.readJsonCache(path, legacy_lua_path)
    local codec = getJsonCodec()
    if codec then
        local f = io.open(path, "rb")
        if f then
            local raw = f:read("*a")
            f:close()
            if raw and raw ~= "" then
                local ok, data = pcall(codec.decode, raw)
                if ok and type(data) == "table" then
                    return Constants.stripJsonNulls(data)
                end
            end
        end
    end
    if legacy_lua_path then
        local legacy = Settings.readLuaTable(legacy_lua_path)
        if type(legacy) == "table" then
            if codec then
                Settings.writeJsonCache(path, legacy)
                pcall(os.remove, legacy_lua_path)
            end
            return legacy
        end
    end
    return nil
end

function Settings.writeJsonCache(path, tbl)
    local codec = getJsonCodec()
    if not codec or type(tbl) ~= "table" then return false end
    local ok, encoded = pcall(codec.encode, tbl)
    if not ok or type(encoded) ~= "string" then return false end
    return Settings.writeAtomicFile(path, encoded)
end

local function sanitizeDeviceModel(model)
    local s = tostring(model or "KOReader")
    s = s:gsub("[^%w%-_]", "-")
    s = s:gsub("%-+", "-")
    s = s:gsub("^%-+", ""):gsub("%-+$", "")
    if s == "" then s = "KOReader" end
    return s:sub(1, 24)
end

local function randomHex4()
    math.randomseed(os.time() + math.floor((os.clock() or 0) * 1000))
    return string.format("%04x", math.random(0, 0xFFFF))
end

local function detectDeviceModel()
    local ok_dev, Device = pcall(require, "device")
    if ok_dev and Device and Device.model then
        return tostring(Device.model)
    end
    return "KOReader"
end

Settings.DEFAULTS = {
    provider = Constants.CLOUD_PROVIDERS.NONE,
    provider_user_selected = false,
    remote_root = Constants.DEFAULT_REMOTE_ROOT,
    download_dir = nil, -- computed lazily
    device_id = nil,    -- generated once and persisted
    auto_sync_open = true,
    auto_sync_close = true,
    sync_highlights = true,
    sync_stats = true,
    import_remote_stats = true,
    library_view_mode = "cover",
    library_filter = "all",
    library_active_tab = "device",
    custom_books_dirs = nil,
    use_as_home_screen = false,
    match_cloud_folders = true,
    match_cloud_folders_auto = false,
    sync_book_info = true,
    kosync_enabled = false,
    kosync_server = "https://sync.koreader.rocks",
    kosync_username = "",
    kosync_userkey = "",
    kosync_checksum_method = "filename",
    kosync_user_configured = false,
    kosync_source = nil, -- "sink", "kosync", or "custom"
}

local _settings_cache = nil
local _backup_accounts_cache = nil
local _book_links_cache = {} -- by account directory
local _views = {}             -- account id -> settings as that account sees them

--- Detects whether backup.koplugin has saved credentials, OAuth tokens, or active cloud_provider.
function Settings.detectBackupPluginAccounts()
    if _backup_accounts_cache then
        return _backup_accounts_cache.available, _backup_accounts_cache.creds, _backup_accounts_cache.tokens, _backup_accounts_cache.provider
    end
    local data_dir = getDataDir()
    local backup_cfg = Settings.readLuaTable(data_dir .. "/settings/backup.lua") or {}
    local creds = Settings.readLuaTable(data_dir .. "/settings/backup_cloud_creds.lua") or {}
    local tokens = Settings.readLuaTable(data_dir .. "/settings/backup_cloud_tokens.lua")
        or Settings.readLuaTable(data_dir .. "/settings/backup_cloud_oauth.lua")
        or {}

    local available = {}
    for _, p in ipairs({ "gdrive", "onedrive", "dropbox" }) do
        if type(tokens[p]) == "table" and (tokens[p].refresh_token or tokens[p].access_token) then
            table.insert(available, p)
        end
    end
    if type(creds.webdav) == "table" and creds.webdav.url and creds.webdav.url ~= "" then
        table.insert(available, "webdav")
    end
    _backup_accounts_cache = {
        available = available,
        creds = creds,
        tokens = tokens,
        provider = backup_cfg.cloud_provider,
    }
    return available, creds, tokens, backup_cfg.cloud_provider
end

--- Auto-selects an available Device Backup and Restore slot ("backup:<provider>") without modifying backup.koplugin or copying its credentials.
function Settings.autoImportFromBackupPlugin(merged, force_provider)
    local available, _, _, backup_provider = Settings.detectBackupPluginAccounts()
    if #available == 0 then
        return false
    end

    local should_pick_provider = force_provider
        or ((not merged.provider or merged.provider == Constants.CLOUD_PROVIDERS.NONE) and not merged.provider_user_selected)
    if not should_pick_provider then
        return false
    end

    local available_set = {}
    for _, p in ipairs(available) do available_set[p] = true end

    local chosen = nil
    if backup_provider and available_set[backup_provider] then
        chosen = backup_provider
    else
        for _, p in ipairs({ "gdrive", "onedrive", "dropbox", "webdav" }) do
            if available_set[p] then
                chosen = p
                break
            end
        end
    end
    if chosen then
        local target_slot = "backup:" .. chosen
        if merged.provider ~= target_slot then
            merged.provider = target_slot
            return true
        end
    end

    return false
end

local _pending_sync_import_notice = nil

function Settings.consumeSyncImportNotice()
    local msg = _pending_sync_import_notice
    _pending_sync_import_notice = nil
    return msg
end

local SYNC_PLUGIN_ADAPTERS = {
    {
        id = "sink",
        label = "Sink",
        detect = function(data_dir)
            -- Sink's own file comes first: an older copy can linger in the reader settings.
            local own = Settings.readLuaTable(data_dir .. "/sink_settings.lua")
            local sink_cfg = type(own) == "table" and type(own.sink_sync) == "table" and own.sink_sync or nil
            if not sink_cfg and _G.G_reader_settings and _G.G_reader_settings.readSetting then
                local from_mem = _G.G_reader_settings:readSetting("sink_sync")
                if type(from_mem) == "table" then sink_cfg = from_mem end
            end
            if not sink_cfg then
                local reader_raw = Settings.readLuaTable(data_dir .. "/settings.reader.lua")
                if type(reader_raw) == "table" and type(reader_raw.sink_sync) == "table" then
                    sink_cfg = reader_raw.sink_sync
                end
            end
            if not sink_cfg then
                local raw = Settings.readLuaTable(data_dir .. "/settings/sink_settings.lua")
                sink_cfg = (type(raw) == "table" and type(raw.sink_sync) == "table") and raw.sink_sync or raw
            end
            if type(sink_cfg) == "table"
                and type(sink_cfg.server_url) == "string" and sink_cfg.server_url ~= ""
                and type(sink_cfg.username) == "string" and sink_cfg.username ~= ""
                and type(sink_cfg.userkey) == "string" and sink_cfg.userkey ~= "" then
                return {
                    id = "sink",
                    label = "Sink",
                    server = sink_cfg.server_url:gsub("/+$", ""),
                    username = sink_cfg.username,
                    userkey = sink_cfg.userkey,
                    checksum_method = sink_cfg.checksum_method or "filename",
                }
            end
            return nil
        end,
    },
    {
        id = "kosync",
        label = "KOReader KOSync",
        detect = function(data_dir)
            local raw = Settings.readLuaTable(data_dir .. "/settings/kosync.lua")
            local ko_cfg = (type(raw) == "table" and type(raw.settings) == "table") and raw.settings or raw
            if type(ko_cfg) == "table"
                and type(ko_cfg.username) == "string" and ko_cfg.username ~= ""
                and type(ko_cfg.userkey) == "string" and ko_cfg.userkey ~= "" then
                local srv = (type(ko_cfg.custom_server) == "string" and ko_cfg.custom_server ~= "")
                    and ko_cfg.custom_server:gsub("/+$", "")
                    or "https://sync.koreader.rocks"
                local method = (ko_cfg.checksum_method == 1 or ko_cfg.checksum_method == "filename")
                    and "filename" or "binary"
                return {
                    id = "kosync",
                    label = "KOReader KOSync",
                    server = srv,
                    username = ko_cfg.username,
                    userkey = ko_cfg.userkey,
                    checksum_method = method,
                }
            end
            return nil
        end,
    },
}

--- Detects all installed & configured sync plugins (Sink, KOReader KOSync, etc.) in priority order.
function Settings.detectSyncPlugins()
    local data_dir = getDataDir()
    local found = {}
    for _, adapter in ipairs(SYNC_PLUGIN_ADAPTERS) do
        local ok, profile = pcall(adapter.detect, data_dir)
        if ok and profile then
            table.insert(found, profile)
        end
    end
    return found
end

function Settings.applySyncPluginProfile(merged, profile)
    if type(merged) ~= "table" or type(profile) ~= "table" then return false end
    merged.kosync_server = profile.server
    merged.kosync_username = profile.username
    merged.kosync_userkey = profile.userkey
    merged.kosync_checksum_method = profile.checksum_method or "filename"
    merged.kosync_enabled = true
    merged.kosync_source = profile.id
    return true
end

function Settings.autoImportSyncPlugin(merged, force, source_id)
    local found = Settings.detectSyncPlugins()
    if #found == 0 then return false end
    local has_creds = (type(merged.kosync_username) == "string" and merged.kosync_username ~= "")
        and (type(merged.kosync_userkey) == "string" and merged.kosync_userkey ~= "")
    if not force and (has_creds or (merged.kosync_user_configured and merged.kosync_enabled == false)) then
        return false
    end
    local chosen = found[1]
    if source_id then
        for _, p in ipairs(found) do
            if p.id == source_id then chosen = p; break end
        end
    end
    Settings.applySyncPluginProfile(merged, chosen)
    if not force then
        _pending_sync_import_notice = string.format("Detected %s: imported", chosen.label)
    end
    return true
end

--- Backward-compatible Sink detector/importer aliases.
function Settings.detectSinkPluginConfig()
    for _, p in ipairs(Settings.detectSyncPlugins()) do
        if p.id == "sink" then return p end
    end
    return nil
end

function Settings.autoImportFromSinkPlugin(merged, force)
    return Settings.autoImportSyncPlugin(merged, force, "sink")
end

local function loadShared()
    if _settings_cache then return _settings_cache end
    local path = Settings.getNimbusDir() .. "/settings.lua"
    local saved = Settings.readLuaTable(path) or {}
    local merged = {}
    for k, v in pairs(Settings.DEFAULTS) do
        merged[k] = v
    end
    for k, v in pairs(saved) do
        merged[k] = v
    end
    local dirty = false
    if not merged.download_dir or merged.download_dir == "" then
        merged.download_dir = Settings.getDefaultDownloadDir()
        dirty = true
    end
    if not merged.device_id or merged.device_id == "" then
        merged.device_id = sanitizeDeviceModel(detectDeviceModel()) .. "_" .. randomHex4()
        dirty = true
    end
    -- Earlier versions saved this as off before there was any way to choose it.
    if not merged.stats_import_migrated then
        merged.import_remote_stats = true
        merged.stats_import_migrated = true
        dirty = true
    end
    if Settings.autoImportFromBackupPlugin(merged, false) then
        dirty = true
    end
    if Settings.autoImportSyncPlugin(merged, false) then
        dirty = true
    end
    if dirty then
        Settings.writeLuaTable(path, merged)
    end
    _settings_cache = merged
    return _settings_cache
end

local ACCOUNT_KEY = {}
for _, k in ipairs(Accounts.KEYS) do ACCOUNT_KEY[k] = true end

local function applyAccount(view, acc)
    for _, k in ipairs(Accounts.KEYS) do
        if acc and acc[k] ~= nil then view[k] = acc[k] end
    end
    -- A removed account is connected to nothing.
    if not acc then view.provider = Constants.CLOUD_PROVIDERS.NONE end
end

local function copyShared(from, to)
    for k in pairs(to) do
        if not ACCOUNT_KEY[k] and k ~= "account_id" and from[k] == nil then to[k] = nil end
    end
    for k, v in pairs(from) do
        if not ACCOUNT_KEY[k] and k ~= "account_id" then to[k] = v end
    end
end

--- The shared settings, with the current account's provider and folder.
function Settings.load()
    local shared = loadShared()
    local id = Accounts.currentId()
    if not id then return shared end
    local view = _views[id]
    if not view then
        view = {}
        for k, v in pairs(shared) do view[k] = v end
        applyAccount(view, Accounts.get(id))
        view.account_id = id
        _views[id] = view
    end
    return view
end

function Settings.save(tbl)
    local path = Settings.getNimbusDir() .. "/settings.lua"
    local id = tbl.account_id
    if not id then
        _settings_cache = tbl
        for other_id, view in pairs(_views) do
            copyShared(tbl, view)
            applyAccount(view, Accounts.get(other_id))
        end
        return Settings.writeLuaTable(path, tbl)
    end

    local acc = Accounts.get(id)
    if acc then
        for _, k in ipairs(Accounts.KEYS) do acc[k] = tbl[k] end
        Accounts.save()
    end
    local shared = loadShared()
    copyShared(tbl, shared)
    -- Mirrors the active account, which is what an older version of the plugin would read.
    local active = Accounts.get(Accounts.activeId())
    if active then applyAccount(shared, active) end
    for _, view in pairs(_views) do
        if view ~= tbl then copyShared(shared, view) end
    end
    _views[id] = tbl
    return Settings.writeLuaTable(path, shared)
end

--- Drops what was worked out for the accounts as they were.
function Settings.onAccountsChanged()
    _views = {}
    local active = Accounts.get(Accounts.activeId())
    if active then
        local shared = loadShared()
        applyAccount(shared, active)
        Settings.writeLuaTable(Settings.getNimbusDir() .. "/settings.lua", shared)
    end
    _book_links_cache = {}
end

function Settings.clearCache()
    _settings_cache = nil
    _backup_accounts_cache = nil
    _book_links_cache = {}
    _views = {}
    Accounts.clearCache()
end

function Settings.clearBookLinksCache()
    _book_links_cache = {}
end

--- Local book_links map: { by_path = { [filepath] = book_id }, by_id = { [book_id] = filepath } }
function Settings.loadBookLinks()
    local dir = Settings.getAccountDir()
    if _book_links_cache[dir] then return _book_links_cache[dir] end
    local tbl = Settings.readLuaTable(dir .. "/book_links.lua") or {}
    tbl.by_path = tbl.by_path or {}
    tbl.by_id = tbl.by_id or {}
    _book_links_cache[dir] = tbl
    return tbl
end

-- A sync or upload subprocess may have written links this process hasn't seen.
local function freshBookLinks()
    _book_links_cache[Settings.getAccountDir()] = nil
    return Settings.loadBookLinks()
end

function Settings.saveBookLinks(links)
    local dir = Settings.getAccountDir()
    _book_links_cache[dir] = links
    return Settings.writeLuaTable(dir .. "/book_links.lua", links)
end

function Settings.linkBooksBatch(path_to_id_map)
    if type(path_to_id_map) ~= "table" or next(path_to_id_map) == nil then return true end
    local links = freshBookLinks()
    local changed = false
    for filepath, book_id in pairs(path_to_id_map) do
        if filepath and book_id and (links.by_path[filepath] ~= book_id or links.by_id[book_id] ~= filepath) then
            links.by_path[filepath] = book_id
            links.by_id[book_id] = filepath
            changed = true
        end
    end
    if not changed then return true end
    return Settings.saveBookLinks(links)
end

function Settings.linkBook(filepath, book_id)
    if not filepath or not book_id then return false end
    local links = freshBookLinks()
    if links.by_path[filepath] == book_id and links.by_id[book_id] == filepath then
        return true
    end
    links.by_path[filepath] = book_id
    links.by_id[book_id] = filepath
    return Settings.saveBookLinks(links)
end

--- Where `path` ends up after one paste operation, or nil when the operation does not touch it.
function Settings.remapPath(path, op)
    if path == op.from then return op.to end
    if op.is_dir and path:sub(1, #op.from + 1) == op.from .. "/" then
        return op.to .. path:sub(#op.from + 1)
    end
    return nil
end

--- Carries book links along with moved ("cut") or copied files and folders.
function Settings.relocateLinks(ops, mode)
    local links = freshBookLinks()
    local changed = false
    for _, op in ipairs(ops or {}) do
        local added, removed = {}, {}
        for path, id in pairs(links.by_path) do
            local new_path = Settings.remapPath(path, op)
            if new_path then
                added[new_path] = id
                if mode ~= "copy" then table.insert(removed, path) end
            end
        end
        for _, path in ipairs(removed) do links.by_path[path] = nil end
        for path, id in pairs(added) do
            links.by_path[path] = id
            changed = true
        end
        if mode ~= "copy" then
            for id, path in pairs(links.by_id) do
                local new_path = Settings.remapPath(path, op)
                if new_path then
                    links.by_id[id] = new_path
                    changed = true
                end
            end
        end
    end
    if not changed then return true end
    return Settings.saveBookLinks(links)
end

--- Drops links to removed files. A book with a surviving copy is re-linked to it.
-- @param gone table set of removed paths
-- @param survivors table|nil map of book id -> remaining path
function Settings.unlinkPaths(gone, survivors)
    local links = freshBookLinks()
    local changed = false
    for path in pairs(gone or {}) do
        if links.by_path[path] then
            links.by_path[path] = nil
            changed = true
        end
    end
    for id, path in pairs(links.by_id) do
        if gone and gone[path] then
            local survivor = survivors and survivors[id]
            links.by_id[id] = survivor
            if survivor then links.by_path[survivor] = id end
            changed = true
        end
    end
    if not changed then return true end
    return Settings.saveBookLinks(links)
end

function Settings.unlinkBook(book_id, filepath)
    local links = freshBookLinks()
    if book_id then
        links.by_id[book_id] = nil
        for p, id in pairs(links.by_path) do
            if id == book_id then
                links.by_path[p] = nil
            end
        end
    end
    if filepath and links.by_path[filepath] then
        local id = links.by_path[filepath]
        links.by_path[filepath] = nil
        if id then links.by_id[id] = nil end
    end
    return Settings.saveBookLinks(links)
end

return Settings
