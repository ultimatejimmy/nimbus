--[[--
nimbus_sync.lua
Core sync orchestrator for nimbus.koplugin:
- Offline pending queue
- Remote catalog & device shard read/write
- Whispersync progress & annotation merge on book open/close
- Book upload + cover extraction + catalog update
--]]

local ok_lfs, lfs = pcall(require, "libs/libkoreader-lfs")
if not ok_lfs or not lfs then
    ok_lfs, lfs = pcall(require, "lfs")
end
local ok_util, util = pcall(require, "util")

local Constants = require("nimbus_constants")
local Conductor = require("nimbus_conductor")
local Logger = require("nimbus_logger")
local Settings = require("nimbus_settings")
local Accounts = require("nimbus_accounts")
local Http = require("nimbus_http")
local Cloud = require("nimbus_cloud")
local Hash = require("nimbus_hash")
local Matcher = require("nimbus_matcher")
local Merge = require("nimbus_merge")
local Stats = require("nimbus_stats")
local ok_loc, Localization = pcall(require, "localization_nimbus")
local _ = (ok_loc and Localization and Localization.getHelper) and Localization:getHelper() or require("gettext")

local Sync = {}

local function getQueuePath()
    return Settings.getAccountDir() .. "/queue.lua"
end

local function getLocalStatePath()
    return Settings.getAccountDir() .. "/local_state.lua"
end

function Sync.loadQueue()
    return Settings.readLuaTable(getQueuePath()) or {}
end

function Sync.saveQueue(q)
    return Settings.writeLuaTable(getQueuePath(), q or {})
end

function Sync.enqueue(op)
    local q = Sync.loadQueue()
    table.insert(q, op)
    Sync.saveQueue(q)
end

function Sync.loadLocalState()
    local st = Settings.readLuaTable(getLocalStatePath()) or {}
    st.progress = st.progress or {}
    st.annotations = st.annotations or {}
    return st
end

function Sync.saveLocalState(st)
    return Settings.writeLuaTable(getLocalStatePath(), st)
end

local function getCatalogCachePaths()
    local dir = Settings.getAccountDir()
    return dir .. "/catalog_cache.json", dir .. "/catalog_cache.lua"
end

-- The catalog is read several times for one sync or account switch, and decoding it is slow
-- on an e-reader. The decoded copy is kept until the file changes, whoever changes it.
local _catalog_memo = {}

local function fileSignature(path)
    local a = lfs and lfs.attributes(path)
    return a and string.format("%s:%s:%s", tostring(a.modification), tostring(a.size), tostring(a.ino)) or nil
end

--- Forgets decoded catalogs, for when something is known to have rewritten them.
function Sync.forgetCatalogMemo()
    _catalog_memo = {}
end

function Sync.loadCachedCatalogMeta()
    local json_p, lua_p = getCatalogCachePaths()
    local sig = fileSignature(json_p)
    local memo = sig and _catalog_memo[json_p]
    if memo and memo.sig == sig then return memo.value end
    local cached = Settings.readJsonCache(json_p, lua_p)
    if type(cached) == "table" and type(cached.catalog) == "table" then
        if sig then
            -- Only the last few accounts' catalogs are worth the memory.
            local n = 0
            for _ in pairs(_catalog_memo) do n = n + 1 end
            if n >= 3 then _catalog_memo = {} end
            _catalog_memo[json_p] = { sig = sig, value = cached }
        end
        return cached
    end
    return {
        saved_at = 0,
        catalog = { books = {} },
        merged_progress = {},
    }
end

--- Adds this device's own progress to the merged progress where it is newer.
function Sync.mergeLocalProgress(merged_progress)
    local local_st = Sync.loadLocalState()
    if type(local_st) == "table" and type(local_st.progress) == "table" then
        merged_progress = merged_progress or {}
        for cid, rec in pairs(local_st.progress) do
            if type(rec) == "table" then
                local cur = merged_progress[cid]
                local r_ts = tonumber(rec.updated_at) or 0
                local c_ts = cur and (tonumber(cur.updated_at) or 0) or 0
                local r_pct = tonumber(rec.percent) or 0
                local c_pct = cur and (tonumber(cur.percent) or 0) or 0
                if not cur or r_ts > c_ts or (r_ts == c_ts and r_pct > c_pct) then
                    merged_progress[cid] = rec
                end
            end
        end
    end
    return merged_progress
end

function Sync.loadCachedCatalog()
    local cached = Sync.loadCachedCatalogMeta()
    return cached.catalog, cached.merged_progress or {}, cached.saved_at or 0
end

function Sync.saveCachedCatalog(catalog, merged_progress, meta_updates)
    if type(catalog) ~= "table" then return false end
    local prev = Sync.loadCachedCatalogMeta()
    -- false forgets the etag, nil keeps the previous one.
    local catalog_etag = meta_updates and meta_updates.catalog_etag
    if catalog_etag == nil then catalog_etag = prev.catalog_etag end
    local payload = {
        saved_at = os.time(),
        catalog = catalog,
        merged_progress = merged_progress or prev.merged_progress or {},
        catalog_etag = catalog_etag or nil,
        device_shard_etags = (meta_updates and meta_updates.device_shard_etags) or prev.device_shard_etags or {},
        shard_cache = (meta_updates and meta_updates.shard_cache) or prev.shard_cache or {},
        last_uploaded_progress_sig = (meta_updates and meta_updates.last_uploaded_progress_sig) or prev.last_uploaded_progress_sig,
        last_stats_sig = (meta_updates and meta_updates.last_stats_sig) or prev.last_stats_sig,
        last_history_sig = (meta_updates and meta_updates.last_history_sig) or prev.last_history_sig,
        last_history_month = (meta_updates and meta_updates.last_history_month) or prev.last_history_month,
        last_import_full_sig = (meta_updates and meta_updates.last_import_full_sig) or prev.last_import_full_sig,
        stats_import_announced = (meta_updates and meta_updates.stats_import_announced) or prev.stats_import_announced,
        stats_import_notice = (meta_updates and meta_updates.stats_import_notice) or prev.stats_import_notice,
        last_uploaded_annotations_sig = (meta_updates and meta_updates.last_uploaded_annotations_sig)
            or prev.last_uploaded_annotations_sig,
        last_uploaded_bookinfo_sig = (meta_updates and meta_updates.last_uploaded_bookinfo_sig)
            or prev.last_uploaded_bookinfo_sig,
        stats_seen = (meta_updates and meta_updates.stats_seen) or prev.stats_seen,
    }
    local json_p = getCatalogCachePaths()
    _catalog_memo[json_p] = nil
    return Settings.writeJsonCache(json_p, payload)
end

-- A library sync started for the account just left would hold up the new one's.
Accounts.onSwitch("sync", function()
    Sync._last_bg_sync_ts = nil
    if Sync._bg_cancel then Sync._bg_cancel() end
end)

function Sync.clearCachedCatalog()
    Sync._last_bg_sync_ts = nil
    local json_p, lua_p = getCatalogCachePaths()
    _catalog_memo[json_p] = nil
    pcall(os.remove, json_p)
    pcall(os.remove, lua_p)
end

local function getParsedEntryMeta(entry)
    local ok_sc, Scanner = pcall(require, "nimbus_scanner")
    if ok_sc and Scanner and Scanner.parseFilenameMetadata then
        local src = (entry.filename and entry.filename ~= "") and entry.filename or entry.title
        if src and src ~= "" then
            return Scanner.parseFilenameMetadata(src)
        end
    end
    return nil
end

local function isCleanFilename(filename)
    local stem = tostring(filename or ""):gsub("%.[^%.]+$", "")
    if stem == "" then return true end
    return stem:match("%(%d+%)$") == nil and stem:match(" %- [Cc][Oo][Pp][Yy]$") == nil
end

local function isCleanTitle(title)
    local t = tostring(title or "")
    if t == "" then return false end
    if t:match("^%d+%.?%d*%s+%-%s+") or t:match("%(%d+%)$") then return false end
    if t:match("%s+%-%s+[^%-]+$") then return false end
    return true
end

local function canonicalAuthorKey(entry)
    local raw = ""
    if type(entry.authors) == "table" and entry.authors[1] then
        raw = tostring(entry.authors[1])
    elseif type(entry.authors) == "string" then
        raw = entry.authors
    end
    local norm = Matcher.normalizeText(raw)
    if norm == "" or norm == "unknown" or norm == "unknown author" or norm == "various" then
        local parsed = getParsedEntryMeta(entry)
        if parsed and parsed.authors ~= "" then
            norm = Matcher.normalizeText(parsed.authors)
        else
            return ""
        end
    end
    local tokens = {}
    for w in norm:gmatch("%w+") do
        table.insert(tokens, w)
    end
    if #tokens == 0 then return "" end
    table.sort(tokens)
    return table.concat(tokens, " ")
end

local function canonicalTitleKeys(title, entry)
    local raw = tostring(title or "")
    if entry and (not entry.authors or (type(entry.authors) == "table" and #entry.authors == 0) or entry.authors == "") then
        local parsed = getParsedEntryMeta(entry)
        if parsed and parsed.title ~= "" and parsed.authors ~= "" then
            raw = parsed.title
        end
    end
    local full = Matcher.normalizeText(raw)
    if full == "" or full == "untitled" then return "", "" end
    local stripped = raw:gsub("%b()", " "):gsub("%b[]", " ")
    stripped = stripped:gsub(":.*$", "")
    local base = Matcher.normalizeText(stripped)
    if base == "" or base == "untitled" then base = full end
    return full, base
end

local function entryQualityGreater(a, b)
    local a_cf = isCleanFilename(a.filename) and 1 or 0
    local b_cf = isCleanFilename(b.filename) and 1 or 0
    if a_cf ~= b_cf then return a_cf > b_cf end

    local a_au = (type(a.authors) == "table" and #a.authors > 0 and Matcher.normalizeText(a.authors[1]) ~= "")
        or (type(a.authors) == "string" and Matcher.normalizeText(a.authors) ~= "")
    local b_au = (type(b.authors) == "table" and #b.authors > 0 and Matcher.normalizeText(b.authors[1]) ~= "")
        or (type(b.authors) == "string" and Matcher.normalizeText(b.authors) ~= "")
    if a_au ~= b_au then return a_au end

    local a_ct = isCleanTitle(a.title) and 1 or 0
    local b_ct = isCleanTitle(b.title) and 1 or 0
    if a_ct ~= b_ct then return a_ct > b_ct end

    local ac = a.has_cover and 1 or 0
    local bc = b.has_cover and 1 or 0
    if ac ~= bc then return ac > bc end

    local as = (a.hashes and a.hashes.sha256 and a.hashes.sha256 ~= "") and 1 or 0
    local bs = (b.hashes and b.hashes.sha256 and b.hashes.sha256 ~= "") and 1 or 0
    if as ~= bs then return as > bs end

    local aa = tostring(a.added_at or "9999")
    local ba = tostring(b.added_at or "9999")
    if aa ~= ba then return aa < ba end
    return tostring(a.id) < tostring(b.id)
end

local function mergeEntryFields(keep, dup)
    keep.hashes = keep.hashes or {}
    local sha = dup.hashes and dup.hashes.sha256 or ""
    local pmd5 = dup.hashes and dup.hashes.partial_md5 or ""
    if (not keep.hashes.sha256 or keep.hashes.sha256 == "") and sha ~= "" then
        keep.hashes.sha256 = sha
    end
    if (not keep.hashes.partial_md5 or keep.hashes.partial_md5 == "") and pmd5 ~= "" then
        keep.hashes.partial_md5 = pmd5
    end
    if not keep.has_cover and dup.has_cover then
        keep.has_cover = true
        keep.cover_etag = dup.cover_etag
    end
    if (not keep.authors or (type(keep.authors) == "table" and #keep.authors == 0) or keep.authors == "")
        and dup.authors and ((type(dup.authors) == "table" and #dup.authors > 0) or (type(dup.authors) == "string" and dup.authors ~= "")) then
        keep.authors = dup.authors
    end
    if (not keep.series or keep.series == "") and dup.series and dup.series ~= "" then
        keep.series = dup.series
        keep.series_index = keep.series_index or dup.series_index
    end
end

--- Deduplicates catalog.books in-place by sha256, partial_md5, isbn, calibre_uuid,
-- (filename, size_bytes), canonical (title, author), and folder.
-- Also restores clean deleted entries when paired with an active (number) duplicate,
-- and repairs raw filename titles/authors on surviving entries.
-- @return number removed_count, table dup_folders, number repaired_count
function Sync.deduplicateCatalog(catalog)
    if type(catalog) ~= "table" or type(catalog.books) ~= "table" then
        return 0, {}, 0
    end
    local active_entries = {}
    local deleted_entries = {}
    for id, entry in pairs(catalog.books) do
        if type(entry) == "table" then
            entry.id = entry.id or id
            if entry.deleted then
                table.insert(deleted_entries, entry)
            else
                table.insert(active_entries, entry)
            end
        end
    end
    table.sort(active_entries, entryQualityGreater)

    local by_sha, by_pmd5, by_isbn, by_uuid = {}, {}, {}, {}
    local by_ta, by_ba, by_file, by_tsize, by_folder = {}, {}, {}, {}, {}
    local by_title_author_any = {}
    local id_remap = {}
    local dup_folders = {}
    local removed = 0
    local repaired = 0
    local now_iso = os.date("!%Y-%m-%dT%H:%M:%SZ")

    -- Details typed in the web app say nothing about the file, and "Saga: Volume 1" and
    -- "Saga: Volume 2" are two books. Only the file, Calibre's id or the folder can match those.
    local function editedByHand(entry)
        return type(entry.details_original) == "table"
    end

    local function computeMatchKeys(entry)
        local sha = entry.hashes and entry.hashes.sha256 or ""
        local pmd5 = entry.hashes and entry.hashes.partial_md5 or ""
        local isbn = entry.isbn and tostring(entry.isbn):gsub("[^%w]", "") or ""
        local uuid = entry.calibre_uuid and tostring(entry.calibre_uuid) or ""
        local norm_t, base_t = canonicalTitleKeys(entry.title, entry)
        local norm_a = canonicalAuthorKey(entry)
        local ta_key = (norm_t ~= "" and norm_a ~= "") and (norm_t .. "\0" .. norm_a) or nil
        local ba_key = (base_t ~= "" and #base_t >= 4 and norm_a ~= "") and (base_t .. "\0" .. norm_a) or nil
        local fname = entry.filename and tostring(entry.filename):lower() or ""
        local sz = tonumber(entry.size_bytes) or 0
        local file_key = (fname ~= "" and sz > 0) and (fname .. "\0" .. tostring(sz)) or nil
        local tsize_key = (norm_t ~= "" and sz > 0) and (norm_t .. "\0" .. tostring(sz)) or nil
        local folder_key = (entry.folder and entry.folder ~= "") and tostring(entry.folder):lower() or nil
        if editedByHand(entry) then
            return { sha = sha, pmd5 = pmd5, isbn = "", uuid = uuid, norm_t = "", base_t = "", norm_a = "",
                file_key = file_key, folder_key = folder_key }
        end
        return {
            sha = sha, pmd5 = pmd5, isbn = isbn, uuid = uuid,
            norm_t = norm_t, base_t = base_t, norm_a = norm_a,
            ta_key = ta_key, ba_key = ba_key, file_key = file_key,
            tsize_key = tsize_key, folder_key = folder_key,
        }
    end

    local function findMatch(k)
        local keep_id = (k.sha ~= "" and by_sha[k.sha])
            or (k.pmd5 ~= "" and by_pmd5[k.pmd5])
            or (k.isbn ~= "" and by_isbn[k.isbn])
            or (k.uuid ~= "" and by_uuid[k.uuid])
            or (k.ta_key and by_ta[k.ta_key])
            or (k.ba_key and by_ba[k.ba_key])
            or (k.file_key and by_file[k.file_key])
            or (k.tsize_key and by_tsize[k.tsize_key])
            or (k.folder_key and by_folder[k.folder_key])
        if not keep_id and k.norm_a == "" and k.base_t ~= "" and (#k.base_t >= 6 or k.base_t:find(" ", 1, true)) then
            keep_id = by_title_author_any[k.base_t]
        end
        return keep_id
    end

    local function indexEntry(entry, k)
        if k.sha ~= "" then by_sha[k.sha] = entry.id end
        if k.pmd5 ~= "" then by_pmd5[k.pmd5] = entry.id end
        if k.isbn ~= "" then by_isbn[k.isbn] = entry.id end
        if k.uuid ~= "" then by_uuid[k.uuid] = entry.id end
        if k.ta_key then by_ta[k.ta_key] = entry.id end
        if k.ba_key then by_ba[k.ba_key] = entry.id end
        if k.file_key then by_file[k.file_key] = entry.id end
        if k.tsize_key then by_tsize[k.tsize_key] = entry.id end
        if k.folder_key then by_folder[k.folder_key] = entry.id end
        if k.base_t ~= "" and not by_title_author_any[k.base_t] then
            by_title_author_any[k.base_t] = entry.id
        end
    end

    for _, entry in ipairs(active_entries) do
        local k = computeMatchKeys(entry)
        local keep_id = findMatch(k)
        if keep_id and keep_id ~= entry.id and catalog.books[keep_id] then
            local keep = catalog.books[keep_id]
            mergeEntryFields(keep, entry)
            entry.deleted = true
            entry.updated_at = now_iso
            id_remap[entry.id] = keep_id
            removed = removed + 1
            if entry.folder and entry.folder ~= "" and entry.folder ~= keep.folder then
                table.insert(dup_folders, entry.folder)
            end
        else
            indexEntry(entry, k)
        end
    end

    -- Restore a clean deleted entry if an active (number)/lower-quality duplicate exists
    table.sort(deleted_entries, entryQualityGreater)
    for _, del_entry in ipairs(deleted_entries) do
        local k = computeMatchKeys(del_entry)
        local active_id = findMatch(k)
        if active_id and active_id ~= del_entry.id and catalog.books[active_id] and not catalog.books[active_id].deleted then
            local cur_active = catalog.books[active_id]
            if isCleanFilename(del_entry.filename) and not isCleanFilename(cur_active.filename) then
                del_entry.deleted = false
                del_entry.updated_at = now_iso
                mergeEntryFields(del_entry, cur_active)
                cur_active.deleted = true
                cur_active.updated_at = now_iso
                id_remap[cur_active.id] = del_entry.id
                removed = removed + 1
                if cur_active.folder and cur_active.folder ~= "" and cur_active.folder ~= del_entry.folder then
                    table.insert(dup_folders, cur_active.folder)
                end
                indexEntry(del_entry, computeMatchKeys(del_entry))
            end
        end
    end

    -- Repair raw filename titles / missing authors on surviving active entries
    for _, entry in pairs(catalog.books) do
        if type(entry) == "table" and not entry.deleted and not editedByHand(entry) then
            local has_author = (type(entry.authors) == "table" and #entry.authors > 0 and Matcher.normalizeText(entry.authors[1]) ~= "")
                or (type(entry.authors) == "string" and Matcher.normalizeText(entry.authors) ~= "")
            if not has_author or not isCleanTitle(entry.title) then
                local parsed = getParsedEntryMeta(entry)
                if parsed and parsed.title ~= "" and parsed.authors ~= "" then
                    if not has_author then
                        entry.authors = { parsed.authors }
                        repaired = repaired + 1
                    end
                    if not isCleanTitle(entry.title) then
                        entry.title = parsed.title
                        repaired = repaired + 1
                    end
                    if not entry.series_index and parsed.series_index then
                        entry.series_index = parsed.series_index
                    end
                end
            end
        end
    end

    if removed > 0 then
        local ok_l, links = pcall(Settings.loadBookLinks)
        if ok_l and type(links) == "table" and type(links.by_path) == "table" then
            local batch = {}
            for path, lid in pairs(links.by_path) do
                if id_remap[lid] then
                    batch[path] = id_remap[lid]
                end
            end
            if next(batch) ~= nil then
                pcall(Settings.linkBooksBatch, batch)
            end
        end
    end

    return removed, dup_folders, repaired
end

--- Cleans up remote folders under Books/ belonging to deleted tombstones or orphaned concurrent duplicates.
function Sync.cleanupCloudBookFolders(catalog)
    if not Cloud.isConfigured() or not Cloud.listDir or not Cloud.deletePath then return 0 end
    if type(catalog) ~= "table" or type(catalog.books) ~= "table" then return 0 end

    local active_prefixes = {}
    for _, entry in pairs(catalog.books) do
        if type(entry) == "table" and not entry.deleted and entry.folder then
            local prefix = tostring(entry.folder):match("^Books/(.+) %[[^%]]+%]$")
            if prefix then
                active_prefixes[prefix:lower()] = entry.id
            end
        end
    end

    local cleaned = 0
    Cloud.listDir("Books", function(ok, items)
        if not ok or type(items) ~= "table" then return end
        for _, item in ipairs(items) do
            if item.is_dir and item.name then
                local folder_id = item.name:match("%[([%w_%-]+)%]$")
                local entry = folder_id and catalog.books[folder_id]
                local should_delete = false
                if entry and entry.deleted then
                    should_delete = true
                elseif not entry then
                    local prefix = item.name:match("^(.+) %[[^%]]+%]$")
                    if prefix and active_prefixes[prefix:lower()] then
                        should_delete = true
                    end
                end
                if should_delete then
                    local rel = "Books/" .. item.name
                    local ok_d = false
                    Cloud.deletePath(rel, function(d_ok) ok_d = d_ok end)
                    if ok_d then
                        cleaned = cleaned + 1
                        Logger.info("Removed duplicate/deleted cloud folder: " .. rel)
                    end
                end
            end
        end
    end)
    return cleaned
end

function Sync.loadCatalog(cb, opts)
    opts = opts or {}
    local cached_meta = Sync.loadCachedCatalogMeta()
    local known_etag = (opts.use_cache_if_unchanged ~= false) and cached_meta.catalog_etag or nil
    -- Always fetch over an empty cache: earlier versions could save one beside the real etag.
    local cached_books = type(cached_meta.catalog) == "table" and cached_meta.catalog.books
    if type(cached_books) ~= "table" or next(cached_books) == nil then known_etag = nil end

    local function onResult(ok, body_or_err, dl_meta)
        if not ok then
            if body_or_err == "not_found" then
                local empty_cat = {
                    version = Constants.SCHEMA_VERSION,
                    updated_at = os.date("!%Y-%m-%dT%H:%M:%SZ"),
                    updated_by = Settings.load().device_id,
                    books = {},
                }
                Sync.saveCachedCatalog(empty_cat, nil, { catalog_etag = false })
                return cb(true, empty_cat)
            end
            Logger.warn("Failed to download catalog.json: " .. tostring(body_or_err))
            return cb(false, body_or_err)
        end
        if type(dl_meta) == "table" and dl_meta.not_modified and type(cached_meta.catalog) == "table" then
            return cb(true, cached_meta.catalog, { not_modified = true })
        end
        local data = Http.jsonDecode(body_or_err)
        if not data or type(data.books) ~= "table" then
            Logger.err("Invalid catalog.json format")
            return cb(false, "Invalid catalog.json format")
        end
        local removed, dup_folders, repaired = Sync.deduplicateCatalog(data)
        if removed > 0 or (repaired and repaired > 0) then
            Logger.info(string.format("Deduplicated %d duplicate(s), repaired %d metadata entry(ies)", removed, repaired or 0))
            if not opts.skip_dedup_save and opts.allow_dedup_save ~= false then
                Sync.saveCatalog(data, function() end)
                if Cloud.deletePath then
                    for _, folder in ipairs(dup_folders) do
                        pcall(Cloud.deletePath, folder, function() end)
                    end
                end
            end
        end
        local new_etag = (type(dl_meta) == "table" and dl_meta.etag) or false
        Sync.saveCachedCatalog(data, cached_meta.merged_progress, { catalog_etag = new_etag })
        cb(true, data, { removed = removed })
    end

    if known_etag and known_etag ~= "" and Cloud.downloadStringIfChanged then
        Cloud.downloadStringIfChanged("_sync/catalog.json", known_etag, onResult)
    else
        Cloud.downloadString("_sync/catalog.json", onResult)
    end
end

function Sync.saveCatalog(catalog, cb)
    catalog.version = Constants.SCHEMA_VERSION
    catalog.updated_at = os.date("!%Y-%m-%dT%H:%M:%SZ")
    catalog.updated_by = Settings.load().device_id
    Cloud.uploadString("_sync/catalog.json", Http.jsonEncode(catalog), "application/json", cb)
end

--- Lists the device folders, once per background job.
function Sync.listDevices(cb)
    local cache, key = Http.sessionCache(), "devices:" .. Settings.getAccountDir()
    if cache and cache[key] then return cb(true, { unpack(cache[key]) }) end
    Cloud.listDir("_sync/devices", function(ok, entries)
        if not ok then return cb(false, entries) end
        local devices = {}
        for _, e in ipairs(entries or {}) do
            if e.is_dir and e.name and e.name ~= "" then
                table.insert(devices, e.name)
            end
        end
        if cache then cache[key] = { unpack(devices) } end
        cb(true, devices)
    end)
end

function Sync.fetchAllDeviceShards(shard_filename, cb)
    Sync.listDevices(function(ok, devices)
        if not ok then return cb(false, devices) end
        local cfg = Settings.load()
        local own_dev = cfg.device_id
        local cached_meta = Sync.loadCachedCatalogMeta()
        local etags = cached_meta.device_shard_etags or {}
        local shard_cache = cached_meta.shard_cache or {}
        local local_st = Sync.loadLocalState()
        local use_etags = (shard_filename == "progress.json")
        local shards = {}
        local etags_dirty = false

        for _, dev_id in ipairs(devices) do
            if shard_filename == "progress.json" and dev_id == own_dev and type(local_st.progress) == "table" and next(local_st.progress) ~= nil then
                table.insert(shards, {
                    device_id = own_dev,
                    books = local_st.progress,
                })
            else
                local known_etag = use_etags and etags[dev_id] or nil
                local rel = "_sync/devices/" .. dev_id .. "/" .. shard_filename
                local function handleShard(ok_dl, body, dl_meta)
                    if not ok_dl then return end
                    if type(dl_meta) == "table" and dl_meta.not_modified and type(shard_cache[dev_id]) == "table" then
                        table.insert(shards, shard_cache[dev_id])
                        return
                    end
                    if body then
                        local decoded = Http.jsonDecode(body)
                        if type(decoded) == "table" then
                            decoded.device_id = decoded.device_id or dev_id
                            table.insert(shards, decoded)
                            if use_etags and type(dl_meta) == "table" and dl_meta.etag then
                                etags[dev_id] = dl_meta.etag
                                shard_cache[dev_id] = decoded
                                etags_dirty = true
                            end
                        end
                    end
                end
                if known_etag and known_etag ~= "" and Cloud.downloadStringIfChanged then
                    Cloud.downloadStringIfChanged(rel, known_etag, handleShard)
                else
                    Cloud.downloadString(rel, handleShard)
                end
                Sync.yield()
            end
        end
        if etags_dirty then
            Sync.saveCachedCatalog(cached_meta.catalog, cached_meta.merged_progress, {
                device_shard_etags = etags,
                shard_cache = shard_cache,
            })
        end
        cb(true, shards)
    end)
end

function Sync.uploadDeviceProgress(progress_books, cb, opts)
    opts = opts or {}
    local cfg = Settings.load()
    local books_tbl = progress_books or {}
    local sig = Hash.sha256String(Http.jsonEncode(books_tbl))
    local cached_meta = Sync.loadCachedCatalogMeta()
    if not opts.force and sig and cached_meta.last_uploaded_progress_sig == sig then
        if cb then cb(true) end
        return
    end
    local payload = {
        version = Constants.SCHEMA_VERSION,
        device_id = cfg.device_id,
        updated_at = os.date("!%Y-%m-%dT%H:%M:%SZ"),
        books = books_tbl,
    }
    local encoded = Http.jsonEncode(payload)
    local rel = "_sync/devices/" .. cfg.device_id .. "/progress.json"
    Cloud.uploadString(rel, encoded, "application/json", function(ok, err)
        if ok and sig then
            Sync.saveCachedCatalog(cached_meta.catalog, cached_meta.merged_progress, {
                last_uploaded_progress_sig = sig,
            })
        elseif not ok then
            Sync.enqueue({ type = "upload_json", rel_path = rel, body = encoded })
        end
        if cb then cb(ok, err) end
    end)
end

--- Uploads this device's highlight records if they changed. A failure leaves the signature
-- unset, so the next sync or reconnect sends the then-current records instead of a queued copy.
function Sync.uploadDeviceAnnotations(cb)
    local function done(ok, err)
        if cb then cb(ok, err) end
    end
    local cfg = Settings.load()
    if not cfg.sync_highlights then return done(true) end
    local books = require("nimbus_annotations").ownBooks()
    if next(books) == nil then return done(true) end

    local ids = {}
    for book_id in pairs(books) do table.insert(ids, book_id) end
    table.sort(ids)
    local parts = { cfg.device_id }
    for _, book_id in ipairs(ids) do
        for _, rec in ipairs(books[book_id]) do
            table.insert(parts, string.format("%s:%s:%s:%s", book_id, rec.id, tostring(rec.updated_at), tostring(rec.deleted)))
        end
    end
    local sig = Hash.sha256String(table.concat(parts, "|"))
    if sig and Sync.loadCachedCatalogMeta().last_uploaded_annotations_sig == sig then return done(true) end

    local rel = "_sync/devices/" .. cfg.device_id .. "/annotations.json"
    Cloud.downloadString(rel, function(ok_dl, body)
        -- Keep what is already in the cloud, in case the local state file was lost.
        if not ok_dl and body ~= "not_found" then return done(false, body) end
        local remote = ok_dl and Http.jsonDecode(body) or nil
        if ok_dl and type(remote) ~= "table" then return done(false, "Invalid annotations.json") end
        local merged = Merge.mergeAnnotations({
            { device_id = cfg.device_id, books = (remote and remote.books) or {} },
            { device_id = cfg.device_id, books = books },
        })
        local out = {}
        for book_id, lists in pairs(merged) do
            if #lists.all > 0 then out[book_id] = lists.all end
        end
        local encoded = Http.jsonEncode({
            version = Constants.SCHEMA_VERSION,
            device_id = cfg.device_id,
            updated_at = os.date("!%Y-%m-%dT%H:%M:%SZ"),
            books = out,
        })
        Cloud.uploadString(rel, encoded, "application/json", function(ok, err)
            if ok and sig then
                local meta = Sync.loadCachedCatalogMeta()
                Sync.saveCachedCatalog(meta.catalog, meta.merged_progress, {
                    last_uploaded_annotations_sig = sig,
                })
            elseif not ok then
                Logger.warn("Highlight upload failed: " .. tostring(err))
            end
            done(ok, err)
        end)
    end)
end

--- Uploads this device's ratings, reviews, covers and book details if they changed. A failure
-- leaves the cloud file as it was, so a later sync sends everything again.
function Sync.uploadDeviceBookInfo(cb)
    local function done(ok, err)
        if cb then cb(ok, err) end
    end
    local cfg = Settings.load()
    if not cfg.sync_book_info then return done(true) end
    local BookInfo = require("nimbus_bookinfo")
    local books = BookInfo.ownBooks()
    if next(books) == nil then return done(true) end

    local parts = {}
    for book_id, fields in pairs(books) do
        for field, rec in pairs(fields) do
            table.insert(parts, book_id .. ":" .. field .. ":" .. tostring(rec.updated_at))
        end
    end
    table.sort(parts)
    local sig = Hash.sha256String(cfg.device_id .. "|" .. table.concat(parts, "|"))
    if sig and Sync.loadCachedCatalogMeta().last_uploaded_bookinfo_sig == sig then return done(true) end

    local dir = "_sync/devices/" .. cfg.device_id
    local rel = dir .. "/bookinfo.json"
    Cloud.downloadString(rel, function(ok_dl, body)
        -- Keep what is already in the cloud, in case the local state file was lost.
        if not ok_dl and body ~= "not_found" then return done(false, body) end
        local remote = ok_dl and Http.jsonDecode(body) or nil
        if ok_dl and type(remote) ~= "table" then return done(false, "Invalid bookinfo.json") end
        local remote_books = (remote and type(remote.books) == "table" and remote.books) or {}
        local merged = Merge.mergeBookInfo({
            { device_id = cfg.device_id, books = remote_books },
            { device_id = cfg.device_id, books = books },
        })

        for book_id, fields in pairs(merged) do
            for _, rec in pairs(fields) do rec.device_id = nil end
            local cover = fields.cover
            if cover and not cover.removed and type(cover.value) == "table" then
                local before = type(remote_books[book_id]) == "table" and remote_books[book_id].cover
                local sent = type(before) == "table" and type(before.value) == "table"
                    and before.value.sha256 == cover.value.sha256 and before.value.ext == cover.value.ext
                if not sent then
                    local path = BookInfo.outgoingCover(book_id, tostring(cover.value.ext))
                    if Hash.sha256File(path) ~= cover.value.sha256 then
                        fields.cover = nil -- the copy is gone; don't point other devices at nothing
                    else
                        local ok_up, up_err = false, nil
                        Cloud.uploadFile(dir .. "/covers/" .. book_id .. "." .. cover.value.ext, path, function(ok, err)
                            ok_up, up_err = ok, err
                        end)
                        if not ok_up then return done(false, up_err) end
                    end
                end
            end
        end

        local encoded = Http.jsonEncode({
            version = Constants.SCHEMA_VERSION,
            device_id = cfg.device_id,
            updated_at = os.date("!%Y-%m-%dT%H:%M:%SZ"),
            books = merged,
        })
        Cloud.uploadString(rel, encoded, "application/json", function(ok, err)
            if ok and sig then
                local meta = Sync.loadCachedCatalogMeta()
                Sync.saveCachedCatalog(meta.catalog, meta.merged_progress, {
                    last_uploaded_bookinfo_sig = sig,
                })
            elseif not ok then
                Logger.warn("Rating and cover upload failed: " .. tostring(err))
            end
            done(ok, err)
        end)
    end)
end

function Sync.flushQueue(cb)
    if not Cloud.isConfigured() then
        if cb then cb(true, 0) end
        return
    end
    local q = Sync.loadQueue()
    if #q == 0 then
        if cb then cb(true, 0) end
        return
    end
    local remaining = {}
    local flushed = 0
    for _, op in ipairs(q) do
        if op.type == "upload_json" and op.rel_path and op.body then
            local ok_up = false
            Cloud.uploadString(op.rel_path, op.body, "application/json", function(ok)
                ok_up = ok
            end)
            if ok_up then
                flushed = flushed + 1
            else
                table.insert(remaining, op)
            end
        end
    end
    Sync.saveQueue(remaining)
    if flushed > 0 or #remaining > 0 then
        Logger.info(string.format("Offline queue flush: %d sent, %d remaining", flushed, #remaining))
    end
    if cb then cb(#remaining == 0, flushed) end
end

local function sanitizeFolderPart(str, fallback)
    local s = tostring(str or fallback or "Unknown"):gsub('[\\/:*?"<>|]', "_"):gsub("%s+", " "):gsub("^%s+", ""):gsub("%s+$", "")
    if s == "" then s = fallback or "Unknown" end
    return s:sub(1, 60)
end

--- Maps a sidecar status and percent onto the cloud status vocabulary.
local function normalizeStatusForCloud(status, pct)
    if status == "complete" or status == "finished" or (pct or 0) >= 0.99 then
        return "finished"
    elseif status == "abandoned" then
        return "abandoned"
    elseif (pct or 0) > 0 or status == "reading" then
        return "reading"
    end
    return "unread"
end

--- Uploads a local book to Books/<Author> - <Title> [<id>]/ and updates catalog.json.
function Sync.uploadBook(filepath, doc_props, cover_path, cb, opts)
    if not Cloud.isConfigured() then
        return cb(false, "Cloud provider is not configured")
    end
    opts = opts or {}
    doc_props = doc_props or {}
    local title = doc_props.title or (filepath:match("([^/\\]+)%.[^%.]+$")) or "Untitled"
    local authors = doc_props.authors
    if type(authors) == "string" then
        authors = { authors }
    elseif type(authors) ~= "table" or #authors == 0 then
        authors = { "Unknown Author" }
    end

    local ext = (filepath:match("%.([^%.]+)$") or "epub"):lower()
    local filename = filepath:match("([^/\\]+)$") or ("book." .. ext)
    local partial_md5 = doc_props.partial_md5 or Hash.partialMD5(filepath)
    local sha256 = doc_props.sha256 or Hash.sha256File(filepath)
    local attr = lfs and lfs.attributes(filepath)
    local size_bytes = (attr and attr.size) or 0

    local function doUploadWithCatalog(catalog)
        catalog.books = catalog.books or {}

        -- Check if already in catalog (exact hash or strong ISBN/title+author candidate)
        local existing_id, _, candidates = Matcher.resolve(filepath, catalog, {
            partial_md5 = partial_md5,
            sha256 = sha256,
            title = title,
            authors = authors[1],
            isbn = doc_props.isbn,
        }, { allow_slow_sha256 = true })
        if not existing_id and candidates and #candidates > 0 then
            existing_id = candidates[1].id
        end
        if not existing_id then
            local fname_l = filename and filename:lower() or ""
            local norm_t, base_t = canonicalTitleKeys(title)
            local norm_a = canonicalAuthorKey({ authors = authors })
            for id, entry in pairs(catalog.books) do
                if type(entry) == "table" and not entry.deleted then
                    local ef = entry.filename and tostring(entry.filename):lower() or ""
                    local et, ebase = canonicalTitleKeys(entry.title, entry)
                    local ea = canonicalAuthorKey(entry)
                    if size_bytes > 0 and tonumber(entry.size_bytes) == size_bytes
                        and ((ef ~= "" and ef == fname_l) or (norm_t ~= "" and et == norm_t)) then
                        existing_id = id
                        break
                    elseif norm_a ~= "" and ea == norm_a
                        and ((norm_t ~= "" and et == norm_t) or (base_t ~= "" and #base_t >= 4 and ebase == base_t)) then
                        existing_id = id
                        break
                    end
                end
            end
        end
        local existing = existing_id and catalog.books[existing_id]
        if existing and not existing.deleted and not opts.force_reupload and existing.folder and existing.filename then
            Settings.linkBook(filepath, existing_id)
            Logger.info("uploadBook skipped duplicate (already in catalog): " .. tostring(title) .. " [" .. tostring(existing_id) .. "]")
            return cb(true, existing, true) -- third value: nothing was uploaded
        end
        local book_id = existing_id or Hash.generateBookId()
        local folder = (existing and existing.folder and existing.folder ~= "") and existing.folder or string.format("Books/%s - %s [%s]",
            sanitizeFolderPart(authors[1], "Unknown"),
            sanitizeFolderPart(title, "Untitled"),
            book_id)

        local ok_up, up_err = false, nil
        Cloud.uploadFile(folder .. "/" .. filename, filepath, function(ok, err)
            ok_up = ok
            up_err = err
        end, opts)
        if not ok_up then
            Logger.warn("uploadBook failed for " .. tostring(filename) .. ": " .. tostring(up_err))
            return cb(false, up_err)
        end

        local has_cover = false
        local resolved_cover = cover_path
        if not resolved_cover then
            local ok_cov, Covers = pcall(require, "nimbus_covers")
            if ok_cov and Covers and Covers.extractLocalCoverToFile then
                local cache_cov = Covers.getCoverFilePath({ id = book_id, local_path = filepath })
                if cache_cov and Covers.extractLocalCoverToFile(filepath, cache_cov, opts.open_doc) then
                    resolved_cover = cache_cov
                end
            end
        end
        if resolved_cover then
            local cf = io.open(resolved_cover, "rb")
            if cf then
                cf:close()
                Cloud.uploadFile(folder .. "/cover.jpg", resolved_cover, function(ok_c)
                    has_cover = ok_c
                end)
            end
        end

        local rel_dir = ""
        local ok_sc, Scanner = pcall(require, "nimbus_scanner")
        if ok_sc and Scanner and Scanner.getRelativeDir then
            rel_dir = Scanner.getRelativeDir(filepath)
        end

        local now_iso = os.date("!%Y-%m-%dT%H:%M:%SZ")
        local entry = {
            id = book_id,
            title = title,
            authors = authors,
            series = doc_props.series,
            series_index = doc_props.series_index,
            tags = doc_props.tags or {},
            language = doc_props.language,
            isbn = doc_props.isbn,
            calibre_uuid = nil,
            folder = folder,
            relative_dir = rel_dir,
            filename = filename,
            format = Constants.SUPPORTED_FORMATS[ext] and ext or "epub",
            size_bytes = size_bytes,
            has_cover = has_cover,
            cover_etag = has_cover and ("v2_" .. tostring(os.time())) or nil,
            hashes = {
                partial_md5 = partial_md5 or "",
                sha256 = sha256 or "",
            },
            added_at = (catalog.books[book_id] and catalog.books[book_id].added_at) or now_iso,
            updated_at = now_iso,
            deleted = false,
        }

        if not opts.skip_metadata_file then
            Cloud.uploadString(folder .. "/metadata.json", Http.jsonEncode(entry), "application/json", function() end)
        end
        if ok_sc and Scanner and Scanner.readSidecarMeta then
            local sdr = Scanner.readSidecarMeta(filepath)
            local pct = tonumber(sdr and sdr.percent) or 0
            local st_status = normalizeStatusForCloud(sdr and sdr.status, pct)
            if pct > 0 or st_status == "finished" or st_status == "abandoned" then
                local st = Sync.loadLocalState()
                st.progress[book_id] = {
                    book_id = book_id,
                    partial_md5 = partial_md5,
                    percent = (st_status == "finished" and pct < 0.99) and 1 or pct,
                    status = st_status,
                    updated_at = (sdr and sdr.sidecar_mtime and sdr.sidecar_mtime > 0) and sdr.sidecar_mtime or os.time(),
                    device_id = Settings.load().device_id,
                }
                Sync.saveLocalState(st)
                Sync.uploadDeviceProgress(st.progress)
            end
        end
        catalog.books[book_id] = entry
        if opts.defer_catalog_save then
            Settings.linkBook(filepath, book_id)
            Logger.info("uploadBook complete (deferred catalog save): " .. tostring(title) .. " [" .. tostring(book_id) .. "]")
            return cb(true, entry)
        end
        Sync.saveCatalog(catalog, function(ok_save, save_err)
            if not ok_save then
                Logger.err("uploadBook failed to save catalog for " .. tostring(book_id) .. ": " .. tostring(save_err))
                return cb(false, save_err)
            end
            Settings.linkBook(filepath, book_id)
            Logger.info("uploadBook complete: " .. tostring(title) .. " [" .. tostring(book_id) .. "]")
            cb(true, entry)
        end)
    end

    if type(opts.catalog) == "table" then
        return doUploadWithCatalog(opts.catalog)
    end

    Sync.loadCatalog(function(ok_cat, catalog_or_err)
        if not ok_cat then return cb(false, catalog_or_err) end
        doUploadWithCatalog(catalog_or_err)
    end)
end

--- Backfills `relative_dir` onto existing catalog entries matched to local books.
function Sync.backfillRelativeDirs(catalog, device_books)
    if type(catalog) ~= "table" or type(catalog.books) ~= "table" then return false end
    local ok_sc, Scanner = pcall(require, "nimbus_scanner")
    if not ok_sc or not Scanner or not Scanner.getRelativeDir then return false end
    local changed = false
    for _, b in ipairs(device_books or {}) do
        if b.cloud_id and b.local_path and catalog.books[b.cloud_id] then
            local entry = catalog.books[b.cloud_id]
            -- A folder chosen on purpose stays, even when it is the top level.
            if not entry.relative_dir_set_at and (not entry.relative_dir or entry.relative_dir == "") then
                local rel = Scanner.getRelativeDir(b.local_path)
                if rel and rel ~= "" then
                    entry.relative_dir = rel
                    changed = true
                end
            end
        end
    end
    return changed
end

--- Marks a book deleted in the cloud catalog, removes its cloud folder, and unlinks any local copy.
function Sync.deleteCloudBook(book_id, item, cb)
    if not Cloud.isConfigured() then
        if cb then cb(false, "Not configured") end
        return
    end
    local target_id = book_id or (item and (item.cloud_id or item.id))
    if not target_id or target_id == "" then
        if cb then cb(false, "Missing book ID") end
        return
    end
    Sync.loadCatalog(function(ok_cat, cat_or_err)
        if not ok_cat or type(cat_or_err) ~= "table" then
            if cb then cb(false, cat_or_err or "Failed to load catalog") end
            return
        end
        cat_or_err.books = cat_or_err.books or {}
        local entry = cat_or_err.books[target_id]
        local folder = (entry and entry.folder) or (item and item.folder)
        if entry then
            entry.deleted = true
            entry.updated_at = os.date("!%Y-%m-%dT%H:%M:%SZ")
        end
        Sync.saveCatalog(cat_or_err, function(ok_save, save_err)
            if not ok_save then
                Logger.err("deleteCloudBook failed to save catalog for " .. tostring(target_id) .. ": " .. tostring(save_err))
                if cb then cb(false, save_err) end
                return
            end
            if folder and folder ~= "" then
                Cloud.deletePath(folder, function() end)
            end
            Settings.unlinkBook(target_id, item and item.local_path)
            Logger.action("Deleted cloud book: " .. tostring(target_id))
            if cb then cb(true, cat_or_err) end
        end)
    end)
end

--- Maps the partial md5 KOReader files its statistics under to cloud book ids. A device file can be
-- linked to a cloud book without being byte-identical to it, so linked files count as well.
function Sync.statsBookMap(catalog)
    local books = (catalog and catalog.books) or {}
    local map = {}
    for id, entry in pairs(books) do
        if not entry.deleted and entry.hashes and entry.hashes.partial_md5 then
            map[entry.hashes.partial_md5] = id
        end
    end
    for path, id in pairs(Settings.loadBookLinks().by_path or {}) do
        if books[id] and not books[id].deleted then
            local md5 = Hash.partialMD5(path)
            if md5 and not map[md5] then
                map[md5] = id
            end
            Sync.yield()
        end
    end
    return map
end

local function uploadSessionMonth(device_id, month, sessions)
    local payload = {
        version = Constants.SCHEMA_VERSION,
        device_id = device_id,
        month = month,
        sessions = sessions,
    }
    local rel = "_sync/devices/" .. device_id .. "/sessions/" .. month .. ".json"
    local ok, err = false, nil
    Cloud.uploadString(rel, Http.jsonEncode(payload), "application/json", function(ok_up, up_err)
        ok, err = ok_up, up_err
    end)
    return ok, err
end

--- Uploads the months before current_month, which the regular sync never sends. The first run
-- sends everything. After that only months that have ended since are sent, to catch reading done
-- after their last sync, unless another catalog book turns out to have older reading. Any failure
-- leaves it unmarked so the next sync retries.
function Sync.uploadStatsHistory(device_id, md5_to_id, current_month)
    local function signature(month)
        local history = Stats.getHistoryBooks(md5_to_id, month)
        local key = device_id .. "|" .. Stats.SHARD_FORMAT .. "|" .. table.concat(history, ",")
        return Hash.sha256String(key), #history
    end
    local meta = Sync.loadCachedCatalogMeta()
    local from_month = "0000-00"
    if meta.last_history_month and signature(meta.last_history_month) == meta.last_history_sig then
        if meta.last_history_month == current_month then return true end
        from_month = meta.last_history_month
    end
    local sig, book_count = signature(current_month)
    if book_count == 0 then return true end

    local dir = "_sync/devices/" .. device_id .. "/sessions"
    local existing
    Cloud.listDir(dir, function(ok_list, entries)
        if ok_list and type(entries) == "table" then
            existing = {}
            for _, entry in ipairs(entries) do
                existing[entry.name] = true
            end
        end
    end)
    -- Without the listing an earlier upload could be overwritten, so wait for a better connection.
    if not existing then return false end

    local by_month = Stats.exportMonthlySessions(md5_to_id)
    if not by_month then return false end

    local complete = true
    for month, sessions in pairs(by_month) do
        if month >= from_month and month < current_month then
            local changed = true
            if existing[month .. ".json"] then
                local shard
                Cloud.downloadString(dir .. "/" .. month .. ".json", function(ok_dl, body)
                    if ok_dl and body then shard = Http.jsonDecode(body) end
                end)
                if type(shard) == "table" then
                    sessions, changed = Stats.mergeSessionLists(shard.sessions, sessions)
                else
                    changed, complete = false, false
                end
            end
            if changed and not uploadSessionMonth(device_id, month, sessions) then
                complete = false
            end
            Sync.yield()
        end
    end

    if complete then
        local latest = Sync.loadCachedCatalogMeta()
        Sync.saveCachedCatalog(latest.catalog, latest.merged_progress, {
            last_history_sig = sig,
            last_history_month = current_month,
        })
    end
    return complete
end

--- Changes when a book is matched to the catalog, or matched differently.
local function bookMapSignature(md5_to_id)
    local list = {}
    for md5, id in pairs(md5_to_id) do
        table.insert(list, md5 .. "=" .. id)
    end
    table.sort(list)
    return Hash.sha256String(table.concat(list, ","))
end

--- Adds other devices' reading to KOReader's statistics. Checks every month on the first run, once a
-- day and when a device appears, otherwise the last two months. Months that have not changed since
-- they were read are skipped, unless a book was opened or matched here that they may contain.
function Sync.importStats(device_id, md5_to_id, current_month)
    local devices
    Sync.listDevices(function(ok, list)
        if ok then devices = list end
    end)
    if not devices then return false end
    table.sort(devices)

    local meta = Sync.loadCachedCatalogMeta()
    local full_sig = os.date("!%Y-%m-%d") .. "|" .. table.concat(devices, ",")
    local full = meta.last_import_full_sig ~= full_sig
    local previous_month = os.date("!%Y-%m", Stats.getMonthStartTs(current_month) - 1)

    local function list(path)
        local found
        Cloud.listDir(path, function(ok, entries)
            if ok and type(entries) == "table" then found = entries end
        end)
        return found
    end

    local opened = Stats.getOpenedBooks()
    local books_sig = opened and Hash.sha256String(table.concat(opened, ",") .. "|" .. bookMapSignature(md5_to_id))
    local seen = meta.stats_seen
    if type(seen) ~= "table" or type(seen.files) ~= "table" or seen.books ~= books_sig then
        seen = { books = books_sig, files = {} }
    end
    local seen_changed = false

    local complete, added = true, 0
    for _, dev in ipairs(devices) do
        if dev ~= device_id then
            local dir = "_sync/devices/" .. dev .. "/sessions"
            local files = list(dir) -- empty when the device has shared none
            if not files then complete = false end
            for _, entry in ipairs(files or {}) do
                local month = entry.name:match("^(%d%d%d%d%-%d%d)%.json$")
                local seen_key = dev .. "/" .. entry.name
                local version = books_sig and entry.mtime and (tostring(entry.mtime) .. ":" .. tostring(entry.size))
                local unchanged = version and seen.files[seen_key] == version
                if month and not unchanged and (full or month >= previous_month) then
                    local shard
                    Cloud.downloadString(dir .. "/" .. entry.name, function(ok, body)
                        if ok and body then shard = Http.jsonDecode(body) end
                    end)
                    local seconds
                    if type(shard) == "table" and type(shard.sessions) == "table" then
                        for _, s in ipairs(shard.sessions) do
                            s.device_id = dev
                        end
                        -- One month at a time, so an interrupted sync keeps what it has done.
                        seconds = Stats.importSessions(shard.sessions, md5_to_id)
                    end
                    if seconds then
                        added = added + seconds
                        if version then seen.files[seen_key], seen_changed = version, true end
                    else
                        complete = false
                    end
                    Sync.yield()
                end
            end
        end
    end

    local latest = Sync.loadCachedCatalogMeta()
    local updates = {}
    if complete and full then updates.last_import_full_sig = full_sig end
    if seen_changed then updates.stats_seen = seen end
    if added > 0 and not latest.stats_import_announced then
        updates.stats_import_notice = added
        updates.stats_import_announced = true
    end
    if next(updates) ~= nil then Sync.saveCachedCatalog(latest.catalog, latest.merged_progress, updates) end
    return complete, added
end

--- Returns the message about the first import, once, or nil.
function Sync.consumeStatsNotice()
    local meta = Sync.loadCachedCatalogMeta()
    local seconds = tonumber(meta.stats_import_notice)
    if not seconds or seconds <= 0 then return nil end
    Sync.saveCachedCatalog(meta.catalog, meta.merged_progress, { stats_import_notice = 0 })
    if seconds >= 3600 then
        return string.format(_("Added %d h of reading from other devices"), math.floor(seconds / 3600 + 0.5))
    end
    return string.format(_("Added %d min of reading from other devices"), math.max(1, math.floor(seconds / 60 + 0.5)))
end

--- Syncs reading statistics: imports other devices' reading, then uploads this device's.
function Sync.syncStats(cb, preloaded_catalog)
    if not Cloud.isConfigured() then
        if cb then cb(false, "Not configured") end
        return
    end
    local cfg = Settings.load()
    if not cfg.sync_stats then
        if cb then cb(true, 0) end
        return
    end
    local function doSync(catalog)
        local month = os.date("!%Y-%m")
        local md5_to_id = Sync.statsBookMap(catalog)
        -- Imported first, so rows another sync copied here are known before the upload.
        if cfg.import_remote_stats then
            local ok_imp, err = pcall(Sync.importStats, cfg.device_id, md5_to_id, month)
            if not ok_imp then
                Logger.warn("Stats import failed: " .. tostring(err))
            end
        end
        local function uploadHistory()
            local ok_hist, err = pcall(Sync.uploadStatsHistory, cfg.device_id, md5_to_id, month)
            if not ok_hist then
                Logger.warn("Stats history upload failed: " .. tostring(err))
            end
        end
        local fp = Stats.getMonthFingerprint and Stats.getMonthFingerprint(month) or nil
        if fp then
            -- A book matched since the last sync changes what gets uploaded, even with no new reading.
            fp = fp .. ":" .. bookMapSignature(md5_to_id) .. ":" .. Stats.SHARD_FORMAT
        end
        local cached_meta = Sync.loadCachedCatalogMeta()
        if fp and cached_meta.last_stats_sig == fp then
            uploadHistory()
            if cb then cb(true, 0) end
            return
        end
        local exported = Stats.exportMonthlySessions(md5_to_id, month)
        if not exported then
            if cb then cb(false, "Could not read the imported stats record") end
            return
        end
        local sessions = exported[month] or {}
        local ok_up, err = uploadSessionMonth(cfg.device_id, month, sessions)
        if ok_up and fp then
            Sync.saveCachedCatalog(cached_meta.catalog, cached_meta.merged_progress, {
                last_stats_sig = fp,
            })
        end
        if ok_up then uploadHistory() end
        if cb then cb(ok_up, ok_up and #sessions or err) end
    end
    if type(preloaded_catalog) == "table" then
        doSync(preloaded_catalog)
        return
    end
    Sync.loadCatalog(function(ok_cat, catalog)
        if not ok_cat then
            if cb then cb(false, catalog) end
            return
        end
        doSync(catalog)
    end)
end

--- Returns false on Android where fork() inside a multi-threaded JVM process causes Bionic FORTIFY crashes.
function Sync.canUseSubProcess()
    local ok_d, Device = pcall(require, "device")
    if ok_d and Device and Device.isAndroid and Device:isAndroid() then
        return false
    end
    local ok_fu, ffiUtil = pcall(require, "ffi/util")
    return ok_fu and ffiUtil ~= nil and ffiUtil.runInSubProcess ~= nil
end

--- Collects local .sdr progress from device_books for cloud-linked books, updates local_state.lua,
-- uploads progress.json if any entry changed (or device shard is missing), and returns updated merged_progress.
function Sync.collectAndUploadLocalProgress(catalog, device_books, existing_merged)
    local merged = {}
    for k, v in pairs(existing_merged or {}) do
        merged[k] = v
    end
    if type(catalog) ~= "table" or type(catalog.books) ~= "table" then
        return merged, false
    end

    local st = Sync.loadLocalState()
    st.progress = st.progress or {}
    local changed = false
    local cfg = Settings.load()

    for _, b in ipairs(device_books or {}) do
        local cid = b.cloud_id
        if cid and catalog.books[cid] and not catalog.books[cid].deleted then
            local pct = tonumber(b.percent) or 0
            local status = normalizeStatusForCloud(b.status, pct)
            if pct > 0 or status == "finished" or status == "abandoned" then
                local ts = tonumber(b.last_read_ts) or 0
                if ts <= 0 then ts = os.time() end
                local cur = st.progress[cid]
                local cur_pct = cur and (tonumber(cur.percent) or 0) or -1
                local cur_status = cur and cur.status or nil
                local cur_ts = cur and (tonumber(cur.updated_at) or 0) or 0
                if not cur or pct > cur_pct or status ~= cur_status or ts > cur_ts then
                    local rec = {
                        book_id = cid,
                        partial_md5 = b.partial_md5,
                        percent = (status == "finished" and pct < 0.99) and 1 or pct,
                        status = status,
                        updated_at = ts,
                        device_id = cfg.device_id,
                    }
                    st.progress[cid] = rec
                    changed = true
                end
            end
        end
    end

    if changed then
        Sync.saveLocalState(st)
    end

    if changed or (next(st.progress) ~= nil and not existing_merged) then
        Sync.uploadDeviceProgress(st.progress)
    end

    for cid, rec in pairs(st.progress) do
        if type(rec) == "table" then
            local cur = merged[cid]
            local r_ts = tonumber(rec.updated_at) or 0
            local c_ts = cur and (tonumber(cur.updated_at) or 0) or 0
            local r_pct = tonumber(rec.percent) or 0
            local c_pct = cur and (tonumber(cur.percent) or 0) or 0
            if not cur or r_ts > c_ts or (r_ts == c_ts and r_pct > c_pct) then
                local copy = {}
                for k, v in pairs(rec) do copy[k] = v end
                copy.device_id = copy.device_id or cfg.device_id
                merged[cid] = copy
            end
        end
    end

    return merged, changed
end

--- Re-uploads clean v2 cover.jpg files to Cloud for local books lacking a v2_ cover_etag.
function Sync.reuploadFixedCovers(catalog, device_books, on_progress, is_canceled)
    if not Cloud.isConfigured() or type(catalog) ~= "table" or type(catalog.books) ~= "table" then
        return 0, false
    end
    local ok_cov, Covers = pcall(require, "nimbus_covers")
    if not ok_cov or not Covers or not Covers.extractLocalCoverToFile or not Covers.getCoverFilePath then
        return 0, false
    end

    local st = Sync.loadLocalState()
    st.cover_reupload_checked = st.cover_reupload_checked or {}
    local targets = {}
    for _, b in ipairs(device_books or {}) do
        if b.cloud_id and b.local_path and catalog.books[b.cloud_id] and not catalog.books[b.cloud_id].deleted then
            local entry = catalog.books[b.cloud_id]
            local is_v2 = type(entry.cover_etag) == "string" and entry.cover_etag:sub(1, 3) == "v2_"
            if entry.folder and entry.folder ~= "" and not is_v2 and not st.cover_reupload_checked[b.cloud_id] then
                table.insert(targets, { book = b, entry = entry })
            end
        end
    end

    if #targets == 0 then
        if Covers.clearPendingCloudCoverReupload then
            Covers.clearPendingCloudCoverReupload()
        end
        return 0, false
    end

    local uploaded = 0
    local catalog_changed = false
    for idx, t in ipairs(targets) do
        if is_canceled and is_canceled() then break end
        if on_progress then pcall(on_progress, idx, #targets, t.entry.title) end
        t.entry.cover_etag = "v2_" .. tostring(os.time())
        local dest = Covers.getCoverFilePath(t.entry)
        if dest and Covers.extractLocalCoverToFile(t.book.local_path, dest, nil, true) then
            local ok_up = false
            Cloud.uploadFile(t.entry.folder .. "/cover.jpg", dest, function(ok)
                ok_up = ok
            end)
            if ok_up then
                t.entry.has_cover = true
                if Covers.writeEtag then
                    Covers.writeEtag(dest, t.entry.cover_etag)
                end
                uploaded = uploaded + 1
                catalog_changed = true
                if uploaded % 15 == 0 then
                    Sync.saveCatalog(catalog, function() end)
                end
            else
                t.entry.cover_etag = nil
            end
        else
            t.entry.cover_etag = nil
            st.cover_reupload_checked[t.book.cloud_id] = true
        end
    end
    Sync.saveLocalState(st)
    if catalog_changed then
        Sync.saveCatalog(catalog, function() end)
    end
    if Covers.clearPendingCloudCoverReupload and not (is_canceled and is_canceled()) then
        Covers.clearPendingCloudCoverReupload()
    end
    Logger.info(string.format("Re-uploaded %d clean v2 cover(s) to Nimbus Cloud", uploaded))
    return uploaded, catalog_changed
end

function Sync.findNewCloudBooks(prev_cat, new_cat)
    local prev_books = (type(prev_cat) == "table" and type(prev_cat.books) == "table") and prev_cat.books or {}
    local new_books = (type(new_cat) == "table" and type(new_cat.books) == "table") and new_cat.books or {}
    local added = {}
    for id, entry in pairs(new_books) do
        if type(entry) == "table" and not entry.deleted and not prev_books[id] then
            table.insert(added, entry)
        end
    end
    return added
end

local _coro_last_resume_ts = {}

local function getWallTime()
    local ok_s, sock = pcall(require, "socket")
    if ok_s and sock and sock.gettime then
        return sock.gettime()
    end
    return os.time()
end

--- Explicitly yields back to UIManager when running inside a Sync background coroutine.
function Sync.yield()
    if Http.isCooperative() then
        coroutine.yield("cpu_slice")
    end
end

--- Yields back to UIManager when running inside a Sync background coroutine and slice budget is exceeded.
function Sync.yieldIfNeeded(budget_sec)
    local co = coroutine.running()
    if not co then return end
    local last = _coro_last_resume_ts[co]
    if not last then return end
    local now = getWallTime()
    if (now - last) >= (budget_sec or 0.016) then
        _coro_last_resume_ts[co] = now
        coroutine.yield("cpu_slice")
    end
end

--- Pumps a worker function inside a cooperative Lua coroutine via UIManager:scheduleIn.
function Sync._runCoroutineTask(UIManager, worker_fn, is_canceled, on_done, task_name)
    local session
    local co = coroutine.create(function()
        session = Http.beginSession(task_name)
        local ok_w, r1, r2 = xpcall(worker_fn, debug.traceback)
        Http.endSession(session)
        return ok_w, r1, r2
    end)
    Http.markCooperative(co)
    local started = false
    local function release(abandoned)
        _coro_last_resume_ts[co] = nil
        Http.releaseCooperative(co, abandoned)
    end
    local function step()
        if is_canceled and is_canceled() then
            -- The coroutine is never resumed again: close files, remove partial downloads.
            if started and coroutine.status(co) == "suspended" then Http.endSession(session) end
            release(true)
            return
        end
        started = true
        _coro_last_resume_ts[co] = getWallTime()
        local ok_res, v1, v2, v3 = coroutine.resume(co)
        if not ok_res then
            release(true)
            on_done(false, tostring(v1))
            return
        end
        if coroutine.status(co) == "dead" then
            release(v1 ~= true)
            on_done(v1 == true, v2, v3)
            return
        end
        local delay = (v1 == "cpu_slice") and 0.005 or 0.015
        UIManager:scheduleIn(delay, step)
    end
    UIManager:scheduleIn(0.01, step)
end

--- Non-blocking background cloud catalog + progress sync.
-- Uses ffi/util.runInSubProcess on desktop/e-ink, or UIManager:scheduleIn on Android (fork-unsafe).
function Sync.startBackgroundCatalogSync(on_complete, force)
    if not Cloud.isConfigured() or Sync._bg_pid or Sync._bg_running or Sync._bg_slot_pending then
        return false
    end
    local now = os.time()
    if not force and Sync._last_bg_sync_ts and (now - Sync._last_bg_sync_ts) < 120 then
        return false
    end

    local ok_ui, UIManager = pcall(require, "ui/uimanager")
    if not ok_ui or not UIManager then
        return false
    end

    local account_id = Accounts.currentId()
    local runCatalogSyncBody = Accounts.bind(function()
        local prev_cat, _, prev_saved_at = Sync.loadCachedCatalog()
        Sync.yield()
        local ok_cat, cat_or_err = false, nil
        Sync.loadCatalog(function(ok, res)
            ok_cat = ok
            cat_or_err = res
        end)
        if not ok_cat then
            return false, tostring(cat_or_err)
        end
        Sync.yield()
        local ok_cov, Covers = pcall(require, "nimbus_covers")
        if ok_cov and Covers and Covers.pruneStaleCovers and type(cat_or_err) == "table" then
            pcall(Covers.pruneStaleCovers, cat_or_err.books)
        end
        Sync.yield()
        local merged = {}
        Sync.fetchAllDeviceShards("progress.json", function(ok_p, shards)
            if ok_p then
                merged = Merge.mergeProgress(shards)
            end
        end)
        Sync.yield()

        local ok_sc, Scanner = pcall(require, "nimbus_scanner")
        local local_books = (ok_sc and Scanner and Scanner.getCachedLocalBooks)
            and Scanner.getCachedLocalBooks(cat_or_err) or {}
        Sync.yield()
        merged = Sync.collectAndUploadLocalProgress(cat_or_err, local_books, merged)
        Sync.yield()

        -- Books new to the catalog that are already on this device are linked, not downloaded again.
        if prev_saved_at and prev_saved_at > 0 then
            local added = Sync.findNewCloudBooks(prev_cat, cat_or_err)
            if #added > 0 then
                local dirs = (ok_sc and Scanner and Scanner.getEffectiveBooksDirs) and Scanner.getEffectiveBooksDirs() or {}
                local base_dir = (dirs[1] and dirs[1] ~= "") and dirs[1] or Settings.load().download_dir
                local links = Settings.loadBookLinks()
                local local_by_ta = {}
                for _, lb in ipairs(local_books) do
                    local _, lbase = canonicalTitleKeys(lb.title, lb)
                    local la = canonicalAuthorKey(lb)
                    if lbase ~= "" and la ~= "" and lb.local_path then
                        local_by_ta[lbase .. " " .. la] = lb.local_path
                    end
                end
                local pending_links = {}
                for _, entry in ipairs(added) do
                    if entry.folder and entry.filename and not links.by_id[entry.id] then
                        local _, ebase = canonicalTitleKeys(entry.title, entry)
                        local ea = canonicalAuthorKey(entry)
                        local matched_local = (ebase ~= "" and ea ~= "") and local_by_ta[ebase .. " " .. ea] or nil
                        if matched_local then
                            pending_links[matched_local] = entry.id
                        else
                            local rel = tostring(entry.relative_dir or ""):gsub("\\", "/"):gsub("^/+", ""):gsub("/+$", "")
                            local target_dir = (rel ~= "") and (base_dir .. "/" .. rel) or base_dir
                            local dest = target_dir .. "/" .. entry.filename
                            local existing = io.open(dest, "rb")
                            if existing then
                                existing:close()
                                pending_links[dest] = entry.id
                            end
                        end
                    end
                end
                if next(pending_links) ~= nil then
                    Settings.linkBooksBatch(pending_links)
                end
            end
        end

        Sync.saveCachedCatalog(cat_or_err, merged)
        return true, 0
    end)

    Sync._last_bg_sync_ts = now
    Sync._bg_slot_pending = true

    local use_subprocess = Sync.canUseSubProcess()
    local ffiUtil = use_subprocess and require("ffi/util") or nil
    local canceled = false
    local completed = false
    local slot_done_fn = nil
    local active_pid = nil
    local active_read_fd = nil

    local function finishSlot()
        Sync._bg_slot_pending = false
        Sync._bg_running = false
        Sync._bg_pid = nil
        Sync._bg_cancel = nil
        if slot_done_fn then
            local d = slot_done_fn
            slot_done_fn = nil
            d()
        end
    end

    local finishComplete = Accounts.bind(function(ok_res, val)
        if completed then return end
        completed = true
        finishSlot()
        Settings.clearBookLinksCache()
        Sync.forgetCatalogMemo()
        if ok_res then
            require("nimbus_organizer").runAfterSync((Sync.loadCachedCatalog()), function(_moved, notice)
                if notice then
                    pcall(function() require("nimbus_ui_widgets").showToast(notice, 4) end)
                end
            end)
            -- In this process, not the sync's subprocess: it is the only writer of the highlight records.
            local ok_pub, err = pcall(function()
                local Scanner = require("nimbus_scanner")
                local local_books = Scanner.getCachedLocalBooks((Sync.loadCachedCatalog()))
                require("nimbus_annotations").publishExisting(local_books)
                require("nimbus_bookinfo").publishExisting(local_books)
            end)
            if not ok_pub then Logger.warn("Could not collect existing highlights: " .. tostring(err)) end
        end
        if on_complete then on_complete(ok_res, val) end
    end)

    local function cancel()
        if canceled or completed then return end
        canceled = true
        if active_pid and ffiUtil then
            if ffiUtil.terminateSubProcess then pcall(ffiUtil.terminateSubProcess, active_pid) end
            -- Waiting for the process here would hold the screen still, so it is collected later.
            Sync._reapSubProcessAsync(ffiUtil, UIManager, active_pid, active_read_fd, {})
        end
        finishComplete(false, "canceled")
    end

    Sync._bg_cancel = cancel

    Conductor.requestSlot({
        plugin = "nimbus",
        task = "catalog_sync",
        priority = force and "interactive_bg" or "idle_bg",
        dedupe_key = "nimbus:catalog_sync" .. (account_id and (":" .. account_id) or ""),
        subprocess = use_subprocess,
        cancel = cancel,
        on_rejected = function(reason)
            Logger.info("Background catalog sync deferred: " .. tostring(reason))
            -- Retry on the next trigger, except after low memory: then wait about a
            -- minute (the throttle is 120s) so a stopped sync doesn't restart at once.
            Sync._last_bg_sync_ts = reason == "low_memory" and (os.time() - 60) or 0
            finishComplete(false, reason)
        end,
        run = function(done)
            slot_done_fn = done
            Sync._bg_slot_pending = false
            if canceled or completed then
                finishSlot()
                return
            end

            if not use_subprocess then
                Sync._bg_running = true
                Sync._runCoroutineTask(UIManager, runCatalogSyncBody, function()
                    return canceled or completed
                end, function(ok_run, ok_res, dl_or_err)
                    if not ok_run then
                        Logger.err("Background catalog sync error: " .. tostring(ok_res))
                        finishComplete(false, tostring(ok_res))
                    else
                        finishComplete(ok_res, dl_or_err)
                    end
                end, "catalog_sync")
                return
            end

            local pid, parent_read_fd = ffiUtil.runInSubProcess(function(_, child_write_fd)
                local session = Http.beginSession("catalog_sync")
                local ok_run, ok_res, dl_or_err = xpcall(runCatalogSyncBody, debug.traceback)
                Http.endSession(session)
                if not ok_run then
                    Logger.err("Background catalog sync error: " .. tostring(ok_res))
                    if child_write_fd then ffiUtil.writeToFD(child_write_fd, "ERR:" .. tostring(ok_res), true) end
                elseif ok_res then
                    if child_write_fd then ffiUtil.writeToFD(child_write_fd, "OK:0", true) end
                else
                    if child_write_fd then ffiUtil.writeToFD(child_write_fd, "ERR:" .. tostring(dl_or_err), true) end
                end
            end, true)

            if not pid then
                Logger.err("Background catalog sync fork failed")
                finishComplete(false, "fork_failed")
                return
            end
            active_pid = pid
            active_read_fd = parent_read_fd
            Sync._bg_pid = pid

            local attempts = 0
            local function poll()
                if canceled or completed or Sync._bg_pid ~= pid then
                    finishSlot()
                    return
                end
                attempts = attempts + 1
                if attempts > 150 then
                    Logger.warn("Background catalog sync timed out")
                    if ffiUtil.terminateSubProcess then pcall(ffiUtil.terminateSubProcess, pid) end
                    if ffiUtil.isSubProcessDone then pcall(ffiUtil.isSubProcessDone, pid, false) end
                    if parent_read_fd and ffiUtil.readAllFromFD then pcall(ffiUtil.readAllFromFD, parent_read_fd) end
                    finishComplete(false, "timeout")
                    return
                end
                if ffiUtil.isSubProcessDone(pid) then
                    local msg = ""
                    if parent_read_fd and ffiUtil.readAllFromFD then
                        local ok_r, raw = pcall(ffiUtil.readAllFromFD, parent_read_fd)
                        if ok_r and type(raw) == "string" then msg = raw end
                    end
                    local ok_res = msg:sub(1, 3) == "OK:"
                    local payload_str = ok_res and msg:sub(4) or msg
                    local val = payload_str
                    if ok_res then val = tonumber(payload_str) or 0 end
                    finishComplete(ok_res, val)
                    return
                end
                UIManager:scheduleIn(0.4, poll)
            end
            UIManager:scheduleIn(0.4, poll)
        end,
    })
    return true
end

--- Moves cloud books to new virtual folders (id -> relative_dir) in the background.
function Sync.setCloudRelativeDirs(id_to_dir, on_complete)
    if type(id_to_dir) ~= "table" or next(id_to_dir) == nil or not Cloud.isConfigured() then
        if on_complete then on_complete(false, "Cloud provider is not configured") end
        return false
    end
    return Sync.runInBackground(function()
        -- Always edit a freshly loaded catalog so other devices' changes are kept.
        local ok_cat, cat_or_err = false, nil
        Sync.loadCatalog(function(ok, res)
            ok_cat = ok
            cat_or_err = res
        end, { use_cache_if_unchanged = false, skip_dedup_save = true })
        if not ok_cat or type(cat_or_err) ~= "table" then
            return { ok = false, err = tostring(cat_or_err or "Failed to load catalog") }
        end
        cat_or_err.books = cat_or_err.books or {}
        local now_iso = os.date("!%Y-%m-%dT%H:%M:%SZ")
        local count = 0
        for id, dir in pairs(id_to_dir) do
            local entry = cat_or_err.books[id]
            if entry and not entry.deleted then
                entry.relative_dir = dir
                entry.updated_at = now_iso
                count = count + 1
            end
        end
        if count == 0 then
            return { ok = false, err = "No matching books in the cloud catalog" }
        end
        local ok_save, save_err = false, nil
        Sync.saveCatalog(cat_or_err, function(ok_s, err_s)
            ok_save = ok_s
            save_err = err_s
        end)
        if not ok_save then
            return { ok = false, err = tostring(save_err or "Failed to save catalog") }
        end
        local _, prev_prog = Sync.loadCachedCatalog()
        Sync.saveCachedCatalog(cat_or_err, prev_prog, { catalog_etag = false })
        return { ok = true, count = count, catalog = cat_or_err }
    end, on_complete, {
        user_initiated = true,
        priority = "foreground",
        task = "rename_cloud_folder",
        lease_s = 120,
    })
end

function Sync.deleteCloudBooksBatch(items, on_complete)
    if type(items) ~= "table" or #items == 0 or not Cloud.isConfigured() then
        if on_complete then on_complete(true, 0) end
        return false
    end
    return Sync.runInBackground(function()
        local ok_cat, cat_or_err = false, nil
        Sync.loadCatalog(function(ok, res)
            ok_cat = ok
            cat_or_err = res
        end, { use_cache_if_unchanged = false, skip_dedup_save = true })
        if not ok_cat or type(cat_or_err) ~= "table" then
            return { ok = false, err = tostring(cat_or_err or "Failed to load catalog") }
        end
        cat_or_err.books = cat_or_err.books or {}
        local now_iso = os.date("!%Y-%m-%dT%H:%M:%SZ")
        local folders_to_del = {}
        local deleted_ids = {}
        for _, item in ipairs(items) do
            local target_id = item.cloud_id or item.id
            if target_id and target_id ~= "" then
                local entry = cat_or_err.books[target_id]
                local folder = (entry and entry.folder) or item.folder
                if entry then
                    entry.deleted = true
                    entry.updated_at = now_iso
                end
                if folder and folder ~= "" then
                    table.insert(folders_to_del, folder)
                end
                table.insert(deleted_ids, { id = target_id, path = item.local_path })
            end
        end
        local ok_save, save_err = false, nil
        Sync.saveCatalog(cat_or_err, function(ok_s, err_s)
            ok_save = ok_s
            save_err = err_s
        end)
        if not ok_save then
            return { ok = false, err = tostring(save_err or "Failed to save catalog") }
        end
        for _, folder in ipairs(folders_to_del) do
            pcall(Cloud.deletePath, folder, function() end)
            Sync.yieldIfNeeded()
        end
        for _, d in ipairs(deleted_ids) do
            Settings.unlinkBook(d.id, d.path)
        end
        local _, prev_prog = Sync.loadCachedCatalog()
        Sync.saveCachedCatalog(cat_or_err, prev_prog, { catalog_etag = false })
        return { ok = true, count = #deleted_ids, catalog = cat_or_err }
    end, on_complete, {
        user_initiated = true,
        priority = "foreground",
        task = "delete_cloud_books",
        lease_s = 120,
    })
end

local _bg_seq = 0
Sync._active_bg_jobs = Sync._active_bg_jobs or {}

function Sync.cancelBackgroundTasks()
    if Sync._bg_cancel then
        local c = Sync._bg_cancel
        Sync._bg_cancel = nil
        pcall(c)
    end
    local to_cancel = {}
    for _, cancel_fn in pairs(Sync._active_bg_jobs) do
        table.insert(to_cancel, cancel_fn)
    end
    for _, cancel_fn in ipairs(to_cancel) do
        pcall(cancel_fn)
    end
end

local function writeAtomicFile(path, content)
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

local function readAndRemoveFile(path)
    if not path then return nil end
    local f = io.open(path, "rb")
    if not f then return nil end
    local content = f:read("*a")
    f:close()
    pcall(os.remove, path)
    return content
end

local function reapSubProcessAsync(ffiUtil, UIManager, pid, read_fd, extra_paths)
    local function cleanup()
        if read_fd and ffiUtil and ffiUtil.readAllFromFD then
            pcall(ffiUtil.readAllFromFD, read_fd)
        end
        for _, p in ipairs(extra_paths or {}) do
            if p then
                pcall(os.remove, p)
                pcall(os.remove, p .. ".tmp")
            end
        end
    end
    if not ffiUtil then
        cleanup()
        return
    end
    local ok_d, done = pcall(function()
        return ffiUtil.isSubProcessDone and ffiUtil.isSubProcessDone(pid, false)
    end)
    if ok_d and done then
        cleanup()
        return
    end
    if UIManager and UIManager.scheduleIn then
        local attempts = 0
        local function reap()
            attempts = attempts + 1
            local ok_r, is_done = pcall(function()
                return ffiUtil.isSubProcessDone and ffiUtil.isSubProcessDone(pid, false)
            end)
            if (ok_r and is_done) or attempts >= 40 then
                cleanup()
                return
            end
            UIManager:scheduleIn(0.25, reap)
        end
        UIManager:scheduleIn(0.25, reap)
    else
        cleanup()
    end
end

Sync._reapSubProcessAsync = reapSubProcessAsync

--- Runs a blocking sync function in a background subprocess and delivers its JSON result on the UI thread.
-- Uses file-backed IPC to avoid OS pipe buffer deadlocks on large payloads (e.g. catalog.json).
function Sync.runInBackground(worker_fn, on_complete, opts)
    if type(worker_fn) ~= "function" then return false end
    local given = opts or {}
    opts = {}
    for k, v in pairs(given) do opts[k] = v end
    -- The job stays with the account it was queued for, even if another is selected meanwhile.
    local account_id = Accounts.currentId()
    worker_fn = Accounts.bind(worker_fn)
    on_complete = Accounts.bind(on_complete)
    opts.on_progress = Accounts.bind(opts.on_progress)
    opts.on_rejected = Accounts.bind(opts.on_rejected)
    if opts.dedupe_key and account_id then opts.dedupe_key = opts.dedupe_key .. ":" .. account_id end
    local ok_ui, UIManager = pcall(require, "ui/uimanager")
    if not ok_ui or not UIManager then
        local function direct_progress(pct, sub, det)
            if opts.on_progress then pcall(opts.on_progress, pct, sub, det) end
        end
        local ok_w, res = xpcall(function() return worker_fn(direct_progress) end, debug.traceback)
        if on_complete then on_complete(ok_w, res) end
        return true, function() end
    end

    local use_subprocess = Sync.canUseSubProcess()
    local ffiUtil = use_subprocess and require("ffi/util") or nil
    local is_user = (opts.user_initiated == true)
    local priority = opts.priority or (is_user and "foreground" or "idle_bg")
    local task_name = opts.task or "bg_sync"

    _bg_seq = _bg_seq + 1
    local job_id = _bg_seq

    local canceled = false
    local completed = false
    local active_cancel = nil
    local slot_done_fn = nil

    local function finish_slot()
        Sync._active_bg_jobs[job_id] = nil
        if slot_done_fn then
            local d = slot_done_fn
            slot_done_fn = nil
            d()
        end
    end

    local function deliver_complete(ok_res, res)
        if completed then return end
        completed = true
        finish_slot()
        -- The job may have linked books in its own process.
        Settings.clearBookLinksCache()
        Sync.forgetCatalogMemo()
        if on_complete then on_complete(ok_res, res) end
    end

    local function cancel()
        if canceled or completed then return end
        canceled = true
        if active_cancel then active_cancel() end
        deliver_complete(false, "canceled")
    end

    if not is_user then
        Sync._active_bg_jobs[job_id] = cancel
    end

    Conductor.requestSlot({
        plugin = "nimbus",
        task = task_name,
        priority = priority,
        min_free_kb = opts.min_free_kb,
        lease_s = opts.lease_s,
        dedupe_key = opts.dedupe_key,
        subprocess = use_subprocess,
        cancel = cancel,
        on_rejected = function(reason)
            Logger.info(string.format("Sync.runInBackground deferred (%s): %s", tostring(task_name), tostring(reason)))
            if opts.on_rejected then
                pcall(opts.on_rejected, reason)
            end
            deliver_complete(false, reason)
        end,
        run = function(done)
            slot_done_fn = done
            if canceled or completed then
                finish_slot()
                return
            end

            if not use_subprocess then
                -- Called from inside transfer sinks/sources (C-call boundary): must not yield.
                local last_paint_ts = 0
                local function direct_progress(pct, sub, det)
                    if not canceled and opts.on_progress then
                        pcall(opts.on_progress, pct, sub, det)
                        -- The event loop cannot run mid-transfer, so paint progress directly (max 1/s).
                        local now_t = os.time()
                        if UIManager.forceRePaint and now_t - last_paint_ts >= 1 then
                            last_paint_ts = now_t
                            pcall(function() UIManager:forceRePaint() end)
                        end
                    end
                end
                Sync._runCoroutineTask(UIManager, function()
                    return worker_fn(direct_progress)
                end, function()
                    return canceled or completed
                end, function(ok_run, res)
                    if not ok_run then
                        Logger.err("Background worker exception: " .. tostring(res))
                    end
                    deliver_complete(ok_run, res)
                end, task_name)
                return
            end

            local nimbus_dir = Settings.getNimbusDir()
            local res_path = nimbus_dir .. "/.bg_res_" .. tostring(job_id) .. ".json"
            local prog_path = nimbus_dir .. "/.bg_prog_" .. tostring(job_id) .. ".json"

            local pid, parent_read_fd = ffiUtil.runInSubProcess(function(_pid, child_write_fd)
                local last_prog_ts = 0
                local function report_progress(pct, sub, det)
                    if not opts.on_progress then return end
                    local now_t = os.time()
                    if (now_t - last_prog_ts) < 1 and (tonumber(pct) or 0) < 100 and last_prog_ts ~= 0 then
                        return
                    end
                    last_prog_ts = now_t
                    writeAtomicFile(prog_path, Http.jsonEncode({
                        pct = pct,
                        subtitle = sub,
                        detail = det,
                    }))
                end

                local session = Http.beginSession(task_name)
                local ok_run, res = xpcall(function() return worker_fn(report_progress) end, debug.traceback)
                Http.endSession(session)
                if not ok_run then
                    Logger.err("Background worker exception: " .. tostring(res))
                end
                local payload = Http.jsonEncode({
                    ok = ok_run,
                    res = ok_run and res or tostring(res),
                })
                local wrote = writeAtomicFile(res_path, payload)
                if child_write_fd then
                    ffiUtil.writeToFD(child_write_fd, wrote and "DONE" or "ERR", true)
                end
            end, true)

            if not pid then
                Logger.err("Sync.runInBackground fork failed")
                pcall(os.remove, res_path)
                pcall(os.remove, prog_path)
                deliver_complete(false, "fork_failed")
                return
            end

            active_cancel = function()
                if ffiUtil.terminateSubProcess then pcall(ffiUtil.terminateSubProcess, pid) end
                reapSubProcessAsync(ffiUtil, UIManager, pid, parent_read_fd, { res_path, prog_path })
                finish_slot()
            end

            -- The limit is on silence, not total duration: any progress resets the counter.
            local attempts = 0
            local max_attempts = tonumber(opts.max_poll_attempts) or 1200 -- 6 minutes at 0.3s
            local function flushProgressFile()
                if not opts.on_progress then return end
                local raw_p = readAndRemoveFile(prog_path)
                if raw_p and raw_p ~= "" then
                    attempts = 0
                    local ok_p, dec_p = pcall(Http.jsonDecode, raw_p)
                    if ok_p and type(dec_p) == "table" then
                        pcall(opts.on_progress, dec_p.pct, dec_p.subtitle, dec_p.detail)
                    end
                end
            end

            local function poll()
                if canceled or completed then
                    finish_slot()
                    return
                end
                attempts = attempts + 1
                flushProgressFile()
                if attempts > max_attempts then
                    Logger.warn("Sync.runInBackground timed out")
                    if ffiUtil.terminateSubProcess then pcall(ffiUtil.terminateSubProcess, pid) end
                    reapSubProcessAsync(ffiUtil, UIManager, pid, parent_read_fd, { res_path, prog_path })
                    deliver_complete(false, "timeout")
                    return
                end
                if ffiUtil.isSubProcessDone(pid) then
                    flushProgressFile()
                    if parent_read_fd and ffiUtil.readAllFromFD then
                        pcall(ffiUtil.readAllFromFD, parent_read_fd)
                    end
                    local msg = readAndRemoveFile(res_path) or ""
                    pcall(os.remove, prog_path)
                    local ok_dec, decoded = pcall(Http.jsonDecode, msg)
                    if ok_dec and type(decoded) == "table" then
                        deliver_complete(decoded.ok == true, decoded.res)
                    else
                        deliver_complete(false, msg ~= "" and msg or "empty_response")
                    end
                    return
                end
                UIManager:scheduleIn(0.3, poll)
            end
            UIManager:scheduleIn(0.3, poll)
        end,
    })

    return true, cancel
end

return Sync
