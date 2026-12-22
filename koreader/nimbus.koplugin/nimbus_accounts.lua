--[[--
nimbus_accounts.lua
Named cloud accounts. An account is a sign-in (a token "slot") plus a Nimbus folder, with its
own local data. Without accounts.lua the plugin behaves as it did with a single provider.

Code asks which account it is working for through Accounts.currentId(): the active one, unless
it runs inside Accounts.with(), as background jobs and the sync of an open book do.
--]]

local Constants = require("nimbus_constants")

local Accounts = {}

-- Settings that belong to one account. Everything else is shared by all of them.
Accounts.KEYS = { "provider", "remote_root", "match_cloud_folders", "match_cloud_folders_auto" }

-- The files each account keeps for itself.
Accounts.FILES = {
    "catalog_cache.json", "catalog_cache.lua", "book_links.lua", "local_state.lua", "queue.lua",
    "annotations_state.lua", "bookinfo_state.lua", "xray_state.lua", "organized.lua", "organize_declined.lua",
    "local_books_cache.json", "local_books_cache.lua", "cloud_folders.json",
}

local _store = nil
local _override = nil
local _by_coroutine = setmetatable({}, { __mode = "k" })
local _listeners = {}

local function Settings()
    return require("nimbus_settings")
end

local function storePath()
    return Settings().getNimbusDir() .. "/accounts.lua"
end

function Accounts.load()
    if not _store then
        _store = Settings().readLuaTable(storePath()) or {}
        _store.accounts = _store.accounts or {}
    end
    return _store
end

function Accounts.save()
    return Settings().writeLuaTable(storePath(), Accounts.load())
end

function Accounts.clearCache()
    _store = nil
end

--- A dialog title that says which account it acts on, once there is more than one.
function Accounts.title(text)
    local acc = Accounts.count() > 1 and Accounts.current()
    if not acc then return text end
    return text .. " · " .. tostring(acc.name)
end

--- Calls fn(id) after the active account changes.
function Accounts.onSwitch(key, fn)
    _listeners[key] = fn
end

function Accounts.list()
    return Accounts.load().accounts
end

function Accounts.count()
    return #Accounts.list()
end

function Accounts.get(id)
    for _, acc in ipairs(Accounts.list()) do
        if acc.id == id then return acc end
    end
    return nil
end

function Accounts.activeId()
    return Accounts.load().active
end

function Accounts.currentId()
    local co = coroutine.running()
    return (co and _by_coroutine[co]) or _override or Accounts.activeId()
end

function Accounts.current()
    local id = Accounts.currentId()
    return id and Accounts.get(id) or nil
end

local function pack(...)
    return { n = select("#", ...), ... }
end

--- Runs fn as the given account. A nil id runs it unchanged.
function Accounts.with(id, fn, ...)
    if not id then return fn(...) end
    local co = coroutine.running()
    local previous
    if co then
        previous, _by_coroutine[co] = _by_coroutine[co], id
    else
        previous, _override = _override, id
    end
    local res = pack(pcall(fn, ...))
    if co then _by_coroutine[co] = previous else _override = previous end
    if not res[1] then error(res[2], 0) end
    return unpack(res, 2, res.n)
end

--- fn bound to the account that is current now, for callbacks that run later.
function Accounts.bind(fn)
    if not fn then return nil end
    local id = Accounts.currentId()
    if not id then return fn end
    return function(...)
        return Accounts.with(id, fn, ...)
    end
end

local function newId()
    local used = {}
    for _, acc in ipairs(Accounts.list()) do
        used[acc.id] = true
    end
    local n = os.time() % 0xFFFFFF
    local id
    repeat
        id = string.format("acc_%06x", n)
        n = n + 1
    until not used[id]
    return id
end

--- The directory holding an account's files. The first account keeps the plugin's own directory,
-- so upgrading moves nothing and downgrading still finds its data.
function Accounts.dirFor(id)
    local base = Settings().getNimbusDir()
    if not id then return base end
    local acc = Accounts.get(id)
    -- A job still running for a removed account must not write into another one's files.
    if not acc then return base .. "/accounts/removed" end
    if not acc.dir or acc.dir == "" then return base end
    return base .. "/accounts/" .. acc.dir
end

local function removeTree(path)
    local ok_lfs, lfs = pcall(require, "libs/libkoreader-lfs")
    if not ok_lfs or not lfs then ok_lfs, lfs = pcall(require, "lfs") end
    if not ok_lfs or not lfs or not lfs.attributes(path) then return end
    if lfs.attributes(path, "mode") == "directory" then
        for name in lfs.dir(path) do
            if name ~= "." and name ~= ".." then removeTree(path .. "/" .. name) end
        end
        if lfs.rmdir then lfs.rmdir(path) end
    else
        os.remove(path)
    end
end

-- Covers are not removed: one cache, keyed by book, serves every account.
local function removeData(dir)
    for _, name in ipairs(Accounts.FILES) do
        os.remove(dir .. "/" .. name)
    end
    removeTree(dir .. "/bookinfo_covers")
    if dir:find("/accounts/", 1, true) then removeTree(dir) end
end

local function notify(id)
    Settings().onAccountsChanged()
    for _, fn in pairs(_listeners) do
        pcall(fn, id)
    end
end

function Accounts.activate(id)
    local acc = Accounts.get(id)
    if not acc then return false end
    local store = Accounts.load()
    local changed = store.active ~= id
    local previous = store.active and Accounts.get(store.active)
    -- Two switches can land in the same second, so the order is counted rather than timed.
    if previous then
        store.use_seq = (store.use_seq or 0) + 1
        previous.last_used = store.use_seq
    end
    store.use_seq = (store.use_seq or 0) + 1
    acc.last_used = store.use_seq
    store.active = id
    Accounts.save()
    if changed then notify(id) end
    return true
end

--- Adds an account. fields: name, provider (token slot), remote_root, identity_key, identity_label.
function Accounts.add(fields)
    local store = Accounts.load()
    local id = newId()
    local first = #store.accounts == 0
    local acc = {
        id = id,
        name = fields.name,
        provider = fields.provider,
        remote_root = fields.remote_root or Constants.DEFAULT_REMOTE_ROOT,
        identity_key = fields.identity_key,
        identity_label = fields.identity_label,
        match_cloud_folders = fields.match_cloud_folders ~= false,
        match_cloud_folders_auto = fields.match_cloud_folders_auto == true,
        dir = first and "" or id,
        last_used = 0,
    }
    -- Left over from a provider that was disconnected: it belongs to another library.
    if first and not fields.keep_data then
        removeData(Accounts.dirFor(nil))
    end
    table.insert(store.accounts, acc)
    if not store.active then store.active = id end
    Accounts.save()
    if store.active == id then notify(id) end
    return acc
end

function Accounts.update(id, fields)
    local acc = Accounts.get(id)
    if not acc then return false end
    local root_changed = fields.remote_root and fields.remote_root ~= acc.remote_root
    for k, v in pairs(fields) do
        acc[k] = v
    end
    Accounts.save()
    if root_changed then
        -- Another folder is another library, so nothing cached or unsent carries over.
        removeData(Accounts.dirFor(id))
    end
    notify(id)
    return true
end

--- The account already using this sign-in identity and folder, if any.
function Accounts.find(identity_key, remote_root)
    if not identity_key then return nil end
    local function clean(root)
        return tostring(root or ""):gsub("^/+", ""):gsub("/+$", ""):lower()
    end
    for _, acc in ipairs(Accounts.list()) do
        if acc.identity_key == identity_key and clean(acc.remote_root) == clean(remote_root) then
            return acc
        end
    end
    return nil
end

function Accounts.slotInUse(slot, except_id)
    for _, acc in ipairs(Accounts.list()) do
        if acc.provider == slot and acc.id ~= except_id then return true end
    end
    return false
end

--- A token slot for a new sign-in that no other account is using. base is "gdrive",
-- "backup:gdrive" and so on.
function Accounts.newSlot(base)
    local n = os.time() % 0xFFFF
    local slot
    repeat
        slot = string.format("%s#%04x", base, n)
        n = n + 1
    until not Accounts.slotInUse(slot)
    return slot
end

--- Forgets an account and its local data. Cloud files and downloaded books stay.
function Accounts.remove(id)
    local acc = Accounts.get(id)
    if not acc then return false end
    local dir = Accounts.dirFor(id)
    local store = Accounts.load()
    for i, other in ipairs(store.accounts) do
        if other.id == id then
            table.remove(store.accounts, i)
            break
        end
    end
    local was_active = store.active == id
    if was_active then
        local best
        for _, other in ipairs(store.accounts) do
            if not best or (other.last_used or 0) > (best.last_used or 0) then best = other end
        end
        store.active = best and best.id or nil
    end
    Accounts.save()
    removeData(dir)
    if not Accounts.slotInUse(acc.provider) then
        require("nimbus_cloud").clearCredentials(acc.provider)
    end
    if #store.accounts == 0 then
        local cfg = Settings().load()
        cfg.provider = Constants.CLOUD_PROVIDERS.NONE
        cfg.provider_user_selected = true
        Settings().save(cfg)
    end
    if was_active then notify(store.active) end
    return true
end

--- Turns the provider set up before accounts existed into the first account, and any other
-- saved sign-ins into further ones.
function Accounts.ensure()
    if Accounts.count() > 0 then return false end
    local Cloud = require("nimbus_cloud")
    local cfg = Settings().load()
    local current = cfg.provider
    if not current or not Cloud.isProviderConfigured(current) then return false end
    local root = cfg.remote_root
    local first = Accounts.add({
        name = Cloud.getProviderShortLabel(current),
        provider = current,
        remote_root = root,
        match_cloud_folders = cfg.match_cloud_folders,
        match_cloud_folders_auto = cfg.match_cloud_folders_auto,
        keep_data = true,
    })
    -- Saved before backup sign-ins are copied into this plugin, so it cannot change under us.
    if current:match("^backup:") then Cloud.pinCredentials(current) end
    for _, p in ipairs({ "gdrive", "onedrive", "dropbox", "webdav" }) do
        if p ~= current and Cloud.isProviderConfigured(p) then
            Accounts.add({ name = Cloud.getProviderShortLabel(p), provider = p, remote_root = root })
        end
    end
    Accounts.activate(first.id)
    return true
end

--- Accounts other than the current one, most recently used first.
function Accounts.others()
    local current = Accounts.currentId()
    local out = {}
    for _, acc in ipairs(Accounts.list()) do
        if acc.id ~= current then table.insert(out, acc) end
    end
    table.sort(out, function(a, b) return (a.last_used or 0) > (b.last_used or 0) end)
    return out
end

--- path -> account, for files linked in an account other than the current one. The second
-- table is path -> that account's id for the book.
function Accounts.otherLinks()
    local out, ids = {}, {}
    for _, acc in ipairs(Accounts.others()) do
        local links = Accounts.with(acc.id, Settings().loadBookLinks)
        for path, id in pairs(links.by_path or {}) do
            if not out[path] then out[path], ids[path] = acc, id end
        end
    end
    return out, ids
end

--- Where a download should go: never over a file that is a different book. A file that is the
-- same book, such as one already linked in another cloud, is used as it is.
function Accounts.downloadPath(dest, book_id, partial_md5)
    local mine = Settings().loadBookLinks()
    local elsewhere = Accounts.otherLinks()
    local function taken(path)
        local f = io.open(path, "rb")
        if not f then return false end
        f:close()
        if mine.by_path[path] then return mine.by_path[path] ~= book_id end
        if elsewhere[path] == nil then return false end
        return not (partial_md5 and require("nimbus_hash").partialMD5(path) == partial_md5)
    end
    local stem, ext = dest:match("^(.*)(%.[^%./]+)$")
    if not stem then stem, ext = dest, "" end
    local path, n = dest, 1
    while taken(path) do
        n = n + 1
        path = string.format("%s (%d)%s", stem, n, ext)
    end
    return path
end

--- Every account whose cloud has this book, the selected one first and then the others by how
-- recently they were used. A book is not tied to one cloud: it syncs with each of them.
function Accounts.forBook(filepath, props)
    if Accounts.count() < 2 then
        local only = Accounts.activeId()
        return only and { only } or {}
    end
    local Matcher = require("nimbus_matcher")
    local Sync = require("nimbus_sync")
    local active = Accounts.activeId()
    local candidates = {}
    if active then table.insert(candidates, Accounts.get(active)) end
    for _, acc in ipairs(Accounts.others()) do table.insert(candidates, acc) end

    local found = {}
    for _, acc in ipairs(candidates) do
        local has = Accounts.with(acc.id, function()
            return Matcher.resolve(filepath, (Sync.loadCachedCatalog()), props, { defer_link = true })
        end)
        if has then table.insert(found, acc.id) end
    end
    return found
end

return Accounts
