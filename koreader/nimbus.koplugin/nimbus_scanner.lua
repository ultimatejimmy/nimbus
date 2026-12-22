--[[--
nimbus_scanner.lua
Local book discovery, .sdr sidecar metadata parsing, and cloud catalog matching.
--]]

local ok_ds, DataStorage = pcall(require, "datastorage")
local ok_lfs, lfs = pcall(require, "libs/libkoreader-lfs")
if not ok_lfs or not lfs then
    ok_lfs, lfs = pcall(require, "lfs")
end

local Constants = require("nimbus_constants")
local Settings = require("nimbus_settings")
local Hash = require("nimbus_hash")
local Matcher = require("nimbus_matcher")

local Scanner = {}

local EXCLUDED_DIRS = {
    [".git"] = true,
    [".koreader"] = true,
    [".kobo"] = true,
    [".system"] = true,
    [".thumbnails"] = true,
    ["cache"] = true,
    ["backups"] = true,
    ["backup_staging"] = true,
    ["$RECYCLE.BIN"] = true,
    ["System Volume Information"] = true,
}

local function getDataDir()
    return (ok_ds and DataStorage and DataStorage.getDataDir and DataStorage:getDataDir()) or "."
end

function Scanner.isBookFile(filename)
    local ext = tostring(filename or ""):match("%.([^%.]+)$")
    return ext ~= nil and Constants.SUPPORTED_FORMATS[ext:lower()] == true
end

-- Android's whole internal storage, under the names it goes by.
local WHOLE_STORAGE_DIRS = {
    ["/sdcard"] = true,
    ["/mnt/sdcard"] = true,
    ["/storage/emulated/0"] = true,
    ["/storage/self/primary"] = true,
}

local function normalizeRoot(path)
    return (tostring(path):gsub("\\", "/"):gsub("/+$", ""))
end

local function isDirectory(path)
    return path ~= "" and lfs and lfs.attributes and lfs.attributes(path, "mode") == "directory"
end

--- The folders to scan for books. The chosen book folder (else KOReader's home folder)
-- comes first; another folder never widens it to its parents or to the whole storage.
function Scanner.getEffectiveBooksDirs()
    local cfg = Settings.load()
    local raw = {}

    if type(cfg.custom_books_dirs) == "table" and #cfg.custom_books_dirs > 0 then
        for _, d in ipairs(cfg.custom_books_dirs) do
            if type(d) == "string" and d ~= "" then table.insert(raw, d) end
        end
    end

    if #raw == 0 then
        local backup_cfg = Settings.readLuaTable(getDataDir() .. "/settings/backup.lua") or {}
        if type(backup_cfg.custom_books_dirs) == "table" and #backup_cfg.custom_books_dirs > 0 then
            for _, d in ipairs(backup_cfg.custom_books_dirs) do
                if type(d) == "string" and d ~= "" then table.insert(raw, d) end
            end
        elseif type(backup_cfg.custom_books_dir) == "string" and backup_cfg.custom_books_dir ~= "" then
            table.insert(raw, backup_cfg.custom_books_dir)
        end
    end

    local chosen_count = #raw

    if _G.G_reader_settings and type(_G.G_reader_settings.readSetting) == "function" then
        local home_dir = _G.G_reader_settings:readSetting("home_dir")
        if type(home_dir) == "string" and home_dir ~= "" then
            table.insert(raw, home_dir)
        end
    end
    -- Without a chosen folder, KOReader's home folder takes its place.
    if chosen_count == 0 then chosen_count = #raw end

    if cfg.download_dir and cfg.download_dir ~= "" then
        table.insert(raw, cfg.download_dir)
    end

    local valid, seen, chosen = {}, {}, {}
    local function widensChosen(dir)
        if #chosen == 0 then return false end
        if WHOLE_STORAGE_DIRS[dir] then return true end
        for _, c in ipairs(chosen) do
            if c:sub(1, #dir + 1) == dir .. "/" then return true end
        end
        return false
    end
    for i, p in ipairs(raw) do
        local norm = normalizeRoot(p)
        local is_chosen = i <= chosen_count
        if not seen[norm] and isDirectory(norm) and (is_chosen or not widensChosen(norm)) then
            seen[norm] = true
            table.insert(valid, norm)
            if is_chosen then table.insert(chosen, norm) end
        end
    end
    return valid
end

local function isLiveEntry(catalog, id)
    local entry = id and catalog and catalog.books and catalog.books[id]
    return entry ~= nil and not entry.deleted
end

--- Where an entry's details come from: "web" when they were edited in the web app.
-- @param own this device's bookinfo records
local function detailsSource(entry, own)
    if entry.metadata_source ~= "calibre" and type(entry.details_original) == "table" then
        local rec = own[entry.id] and own[entry.id].details
        -- Details changed on this device after that are newer.
        if not (rec and (tonumber(rec.updated_at) or 0) > (tonumber(entry.details_updated_at) or 0)) then
            return "web"
        end
    end
    return entry.metadata_source
end

--- Whether details were chosen on purpose, and so beat the ones in the book file.
local function isChosen(source)
    return source == "calibre" or source == "web"
end

local function getLocalBooksCachePaths()
    local dir = Settings.getAccountDir()
    return dir .. "/local_books_cache.json", dir .. "/local_books_cache.lua"
end

local function loadLocalBooksCacheDisk()
    local json_p, lua_p = getLocalBooksCachePaths()
    return Settings.readJsonCache(json_p, lua_p)
end

-- Raise this to have every device read its books again once. 2: earlier lists could
-- keep a removed cloud entry's title, and its merged copies, for good.
local CACHE_VERSION = 2
-- True while the list in memory comes from an older version and has not been rescanned.
local _outdated = false

local function isCurrentCache(disk)
    return type(disk) == "table" and type(disk.books) == "table" and disk.version == CACHE_VERSION
end

local function saveLocalBooksCacheDisk(books)
    local json_p = getLocalBooksCachePaths()
    return Settings.writeJsonCache(json_p, {
        -- Changes to an old list must not make it look rescanned.
        version = (not _outdated) and CACHE_VERSION or nil,
        saved_at = os.time(),
        books = books,
    })
end

function Scanner.hasCachedLocalBooks()
    if Scanner._mem_cache and #Scanner._mem_cache > 0 and not _outdated then
        return true
    end
    local disk = loadLocalBooksCacheDisk()
    if isCurrentCache(disk) and #disk.books > 0 then
        Scanner._mem_cache = disk.books
        _outdated = false
        return true
    end
    return false
end

local function getSidecarPathAndMtime(book_path)
    local base = book_path:gsub("%.[^%.]+$", "")
    local ext = (book_path:match("%.([^%.]+)$") or ""):lower()
    local sdr = base .. ".sdr"
    local p1 = sdr .. "/metadata." .. ext .. ".lua"
    local m1 = lfs and lfs.attributes and lfs.attributes(p1, "modification")
    if m1 then return p1, m1 end
    local p2 = sdr .. "/metadata.lua"
    local m2 = lfs and lfs.attributes and lfs.attributes(p2, "modification")
    if m2 then return p2, m2 end
    return nil, 0
end

function Scanner.readSidecarMeta(book_path)
    local base = book_path:gsub("%.[^%.]+$", "")
    local ext = (book_path:match("%.([^%.]+)$") or ""):lower()
    local sdr = base .. ".sdr"
    local candidates = {
        sdr .. "/metadata." .. ext .. ".lua",
        sdr .. "/metadata.lua",
    }
    for _, p in ipairs(candidates) do
        local data = Settings.readLuaTable(p)
        if type(data) == "table" then
            local dp = data.doc_props or {}
            local summary = data.summary or {}
            local sidecar_mtime = (lfs and lfs.attributes and lfs.attributes(p, "modification")) or 0
            return {
                title = dp.title,
                authors = dp.authors,
                series = dp.series,
                series_index = dp.series_index,
                language = dp.language,
                isbn = dp.isbn,
                percent = tonumber(data.percent_finished) or 0,
                status = summary.status or ((tonumber(data.percent_finished) or 0) >= 0.99 and "finished" or "reading"),
                partial_md5 = data.partial_md5_checksum,
                sidecar_mtime = sidecar_mtime,
            }
        end
    end
    return {}
end

local _scan_count = 0

function Scanner.scanDirectory(dir_path, seen, out)
    if not lfs or not lfs.dir or not dir_path then return end
    if lfs.attributes(dir_path, "mode") ~= "directory" then return end
    local ok_sync, SyncMod = pcall(require, "nimbus_sync")
    -- Some folders can't be opened (Android/data); skip them instead of failing the scan.
    local opened, iter, state = pcall(lfs.dir, dir_path)
    if not opened then return end
    for item in iter, state do
        if item ~= "." and item ~= ".." and not item:match("^%.") then
            local full = dir_path .. "/" .. item
            local mode = lfs.attributes(full, "mode")
            if mode == "directory" then
                if not item:match("%.sdr$") and not EXCLUDED_DIRS[item] then
                    Scanner.scanDirectory(full, seen, out)
                end
            elseif mode == "file" and Scanner.isBookFile(item) and not seen[full] then
                seen[full] = true
                table.insert(out, full)
                _scan_count = _scan_count + 1
                if _scan_count % 20 == 0 and ok_sync and SyncMod and SyncMod.yieldIfNeeded then
                    SyncMod.yieldIfNeeded()
                end
            end
        end
    end
end

local _pmd5_cache = {}

local function getCachedPartialMD5(filepath, sdr_pmd5)
    if sdr_pmd5 and sdr_pmd5 ~= "" then
        _pmd5_cache[filepath] = sdr_pmd5
        return sdr_pmd5
    end
    if _pmd5_cache[filepath] then
        return _pmd5_cache[filepath]
    end
    local computed = Hash.partialMD5(filepath)
    if computed then
        _pmd5_cache[filepath] = computed
    end
    return computed
end

local function isDuplicateCopyFilename(filename)
    local stem = tostring(filename or ""):gsub("%.[^%.]+$", "")
    return stem:match("%(%d+%)$") ~= nil or stem:match(" %- copy$") ~= nil
end

local function restoreLeadingArticle(t)
    local stem, art = t:match("^(.-),%s+(The)$")
    if not stem then stem, art = t:match("^(.-),%s+(the)$") end
    if not stem then stem, art = t:match("^(.-),%s+(An)$") end
    if not stem then stem, art = t:match("^(.-),%s+(an)$") end
    if not stem then stem, art = t:match("^(.-),%s+(A)$") end
    if not stem then stem, art = t:match("^(.-),%s+(a)$") end
    if stem and art then
        local cap_art = art:sub(1, 1):upper() .. art:sub(2):lower()
        return cap_art .. " " .. stem
    end
    return t
end

--- Parses Calibre-style filenames such as:
--   "1 - Cuckoo's Calling, The - Robert Galbraith.epub"
--   "Frankenstein - Mary Shelley (145).epub"
--   "0.5 - Sunrise on the Reaping - Suzanne Collins.epub"
-- @return table { title = string, authors = string, series_index = number|nil }
function Scanner.parseFilenameMetadata(filename)
    local stem = tostring(filename or ""):gsub("%.[^%.]+$", "")
    stem = stem:gsub("^%s+", ""):gsub("%s+$", "")
    stem = stem:gsub("%s*%(%d+%)$", ""):gsub("%s*%-%s*[Cc][Oo][Pp][Yy]$", "")
    stem = stem:gsub("^%s+", ""):gsub("%s+$", "")

    local series_index = nil
    local num_str, after_num = stem:match("^(%d+%.?%d*)%s+%-%s*(.+)$")
    if num_str and after_num then
        local n = tonumber(num_str)
        if n and n <= 50 then
            series_index = n
            stem = after_num
        end
    else
        local int_str, after_int = stem:match("^(%d+)%s+([A-Z].+%s+%-%s+[^%-]+)$")
        if int_str and after_int then
            local n = tonumber(int_str)
            if n and n <= 30 then
                series_index = n
                stem = after_int
            end
        end
    end

    local title_part, author_part = stem:match("^(.+)%s+%-%s+([^%-]+)$")
    if not title_part then
        title_part = stem
        author_part = ""
    end

    title_part = title_part:gsub("_%s+", ": "):gsub("^%s+", ""):gsub("%s+$", "")
    title_part = restoreLeadingArticle(title_part)
    author_part = author_part:gsub("^%s+", ""):gsub("%s+$", "")
    if author_part:lower() == "unknown" or author_part:lower() == "unknown author" then
        author_part = ""
    end

    return {
        title = title_part,
        authors = author_part,
        series_index = series_index,
    }
end

function Scanner.scanLocalBooks(catalog, open_doc_info)
    local seen = {}
    local paths = {}

    if open_doc_info and open_doc_info.filepath and not seen[open_doc_info.filepath] then
        local f = io.open(open_doc_info.filepath, "rb")
        if f then
            f:close()
            seen[open_doc_info.filepath] = true
            table.insert(paths, open_doc_info.filepath)
        end
    end

    for _, dir in ipairs(Scanner.getEffectiveBooksDirs()) do
        Scanner.scanDirectory(dir, seen, paths)
    end

    local ok_rh, ReadHistory = pcall(require, "readhistory")
    if ok_rh and ReadHistory and type(ReadHistory.hist) == "table" then
        for _, h in ipairs(ReadHistory.hist) do
            if h.file and not seen[h.file] and Scanner.isBookFile(h.file) then
                local f = io.open(h.file, "rb")
                if f then
                    f:close()
                    seen[h.file] = true
                    table.insert(paths, h.file)
                end
            end
        end
    end

    -- An empty catalog still counts: it means none of these books are in this cloud.
    local has_catalog = (type(catalog) == "table" and type(catalog.books) == "table")
    local own_info = has_catalog and require("nimbus_bookinfo").ownBooks() or {}
    local links = Settings.loadBookLinks()
    local pending_links = {}
    local prev_by_path = {}
    local prev_list = (not _outdated) and Scanner._mem_cache or nil
    if not prev_list then
        local disk = loadLocalBooksCacheDisk()
        if isCurrentCache(disk) then
            prev_list = disk.books
        end
    end
    for _, pb in ipairs(prev_list or {}) do
        if type(pb) == "table" and pb.local_path then
            prev_by_path[pb.local_path] = pb
        end
    end

    local ok_sync, SyncMod = pcall(require, "nimbus_sync")
    local books = {}
    local by_dedup_key = {}

    for idx_fp, filepath in ipairs(paths) do
        if idx_fp % 10 == 0 and ok_sync and SyncMod and SyncMod.yieldIfNeeded then
            SyncMod.yieldIfNeeded()
        end
        local f_size = (lfs and lfs.attributes and lfs.attributes(filepath, "size")) or 0
        local f_mtime = (lfs and lfs.attributes and lfs.attributes(filepath, "modification")) or 0
        local f_access = (lfs and lfs.attributes and lfs.attributes(filepath, "access")) or 0
        local _, sdr_mtime = getSidecarPathAndMtime(filepath)

        local cached_prev = prev_by_path[filepath]
        local is_open_doc = (open_doc_info and open_doc_info.filepath == filepath)
        -- A title taken from a cloud entry is only good while that entry exists.
        local borrowed_title = has_catalog and cached_prev ~= nil
            and (cached_prev.stale or (isChosen(cached_prev.metadata_source)
                and not isLiveEntry(catalog, cached_prev.cloud_id)))
        local can_reuse = (not is_open_doc)
            and cached_prev ~= nil
            and not borrowed_title
            and (tonumber(cached_prev.size_bytes) or -1) == f_size
            and (tonumber(cached_prev.mtime) or -1) == f_mtime
            and (tonumber(cached_prev.sidecar_mtime) or -1) == sdr_mtime
            and cached_prev.title and cached_prev.title ~= ""
            and cached_prev.partial_md5 and cached_prev.partial_md5 ~= ""

        local filename = filepath:match("([^/\\]+)$") or filepath
        local ext = (filename:match("%.([^%.]+)$") or "epub"):lower()
        local fallback_title = filename:gsub("%.[^%.]+$", "")

        local title, authors, series, series_index, language, isbn, pmd5, percent, status, sidecar_ts
        if can_reuse then
            title = cached_prev.title
            authors = cached_prev.authors
            series = cached_prev.series
            series_index = cached_prev.series_index
            language = cached_prev.language
            isbn = cached_prev.isbn
            pmd5 = cached_prev.partial_md5
            percent = cached_prev.percent or 0
            status = cached_prev.status
            sidecar_ts = sdr_mtime
        else
            local sdr = Scanner.readSidecarMeta(filepath)
            title = sdr.title
            authors = sdr.authors
            series = sdr.series
            series_index = sdr.series_index
            language = sdr.language
            isbn = sdr.isbn
            percent = sdr.percent or 0
            status = sdr.status
            sidecar_ts = sdr.sidecar_mtime or 0
            if is_open_doc and open_doc_info.props then
                title = open_doc_info.props.title or title
                authors = open_doc_info.props.authors or authors
                series = open_doc_info.props.series or series
                series_index = open_doc_info.props.series_index or series_index
                language = open_doc_info.props.language or language
            end
            if (not title or title == "") or (not authors or authors == "") then
                local ok_bim, BookInfoManager = pcall(require, "bookinfomanager")
                if ok_bim and BookInfoManager and BookInfoManager.getBookInfo then
                    local ok_bi, info = pcall(function() return BookInfoManager:getBookInfo(filepath, false) end)
                    if ok_bi and type(info) == "table" then
                        if not title or title == "" then title = info.title end
                        if not authors or authors == "" then authors = info.authors end
                        if not series or series == "" then series = info.series end
                        if not series_index then series_index = info.series_index end
                        if not language or language == "" then language = info.language end
                    end
                end
            end
            local parsed_meta = Scanner.parseFilenameMetadata(filename)
            if not title or title == "" then
                title = (parsed_meta.title ~= "" and parsed_meta.title) or fallback_title
            end
            if not authors or authors == "" then
                authors = parsed_meta.authors
            end
            if not series_index then
                series_index = parsed_meta.series_index
            end
            pmd5 = getCachedPartialMD5(filepath, sdr.partial_md5)
        end

        local cloud_id = links.by_path[filepath]
        if has_catalog then
            if cloud_id and (not catalog.books[cloud_id] or catalog.books[cloud_id].deleted) then
                cloud_id = nil
            end
            if not cloud_id then
                cloud_id = Matcher.resolve(filepath, catalog, {
                    partial_md5 = pmd5,
                    title = title or fallback_title,
                    authors = authors,
                    isbn = isbn,
                }, { defer_link = true })
                    or Matcher.autoMatchFile(catalog, filepath, { title = title, authors = authors, isbn = isbn })
                if cloud_id then
                    pending_links[filepath] = cloud_id
                end
            end
        end

        local cat_entry = (cloud_id and catalog and catalog.books and catalog.books[cloud_id]) or nil
        local details_source = cat_entry and detailsSource(cat_entry, own_info) or nil
        if cat_entry then
            local cat_authors = type(cat_entry.authors) == "table" and table.concat(cat_entry.authors, ", ") or cat_entry.authors
            if isChosen(details_source) then
                if cat_entry.title and cat_entry.title ~= "" then title = cat_entry.title end
                if cat_authors and cat_authors ~= "" then authors = cat_authors end
                if cat_entry.series ~= nil then series = cat_entry.series end
                if cat_entry.series_index ~= nil then series_index = cat_entry.series_index end
                if cat_entry.language ~= nil then language = cat_entry.language end
            else
                if not title or title == "" then
                    title = cat_entry.title
                end
                if not authors or authors == "" then
                    authors = cat_authors
                end
            end
        end

        local last_read_ts = math.max(sidecar_ts or 0, f_access)

        local item = {
            id = cloud_id or filepath,
            cloud_id = cloud_id,
            is_in_cloud = (cloud_id ~= nil),
            folder = cat_entry and cat_entry.folder or nil,
            has_cover = cat_entry and cat_entry.has_cover or nil,
            cover_etag = cat_entry and cat_entry.cover_etag or nil,
            metadata_source = details_source,
            local_path = filepath,
            all_local_paths = { filepath },
            filename = filename,
            format = ext,
            size_bytes = f_size,
            mtime = f_mtime,
            sidecar_mtime = sdr_mtime,
            last_read_ts = last_read_ts,
            title = (title and title ~= "") and title or fallback_title,
            authors = authors or "",
            series = series or (cat_entry and cat_entry.series),
            series_index = series_index or (cat_entry and cat_entry.series_index),
            language = language or (cat_entry and cat_entry.language),
            isbn = (cat_entry and isChosen(details_source) and cat_entry.isbn) or isbn or (cat_entry and cat_entry.isbn),
            percent = percent or 0,
            status = status,
            partial_md5 = pmd5,
        }

        local dedup_key = cloud_id or (pmd5 and ("md5:" .. pmd5)) or filepath
        local existing_idx = by_dedup_key[dedup_key]
        if not existing_idx then
            table.insert(books, item)
            by_dedup_key[dedup_key] = #books
        else
            local existing = books[existing_idx]
            table.insert(existing.all_local_paths, filepath)
            local replace = false
            if isDuplicateCopyFilename(existing.filename) and not isDuplicateCopyFilename(item.filename) then
                replace = true
            elseif (item.percent or 0) > (existing.percent or 0) then
                replace = true
            end
            if replace then
                item.all_local_paths = existing.all_local_paths
                books[existing_idx] = item
                if cloud_id then
                    pending_links[item.local_path] = cloud_id
                end
            end
        end
    end

    if next(pending_links) ~= nil then
        Settings.linkBooksBatch(pending_links)
    end

    table.sort(books, function(a, b)
        return tostring(a.title or ""):lower() < tostring(b.title or ""):lower()
    end)

    Scanner._mem_cache = books
    _outdated = false
    saveLocalBooksCacheDisk(books)
    return books
end

-- The cached list holds the previous account's cloud matches.
require("nimbus_accounts").onSwitch("scanner", function()
    Scanner._mem_cache = nil
end)

function Scanner.invalidateCache()
    Scanner._mem_cache = nil
    _outdated = false
    local json_p, lua_p = getLocalBooksCachePaths()
    os.remove(json_p)
    os.remove(lua_p)
end

local function normalizePath(p)
    return (tostring(p or ""):gsub("\\", "/"):gsub("/+$", ""))
end

--- Turns a series name into a single safe folder name ("" when nothing usable remains).
function Scanner.folderNameFromSeries(series)
    if type(series) ~= "string" then return "" end
    local name = series:gsub('[\\/:*?"<>|]', "_"):gsub("%s+", " ")
    name = name:gsub("^[%s%.]+", ""):gsub("%s+$", "")
    return name
end

--- Normalizes a catalog relative directory, dropping empty, "." and ".." segments.
function Scanner.safeRelativeDir(rel)
    local parts = {}
    for segment in tostring(rel or ""):gmatch("[^/\\]+") do
        if segment ~= "." and segment ~= ".." then table.insert(parts, segment) end
    end
    return table.concat(parts, "/")
end

--- Every on-device path of a book (primary first, then duplicate copies).
-- With `within_dir`, only paths inside that directory; an empty directory matches nothing.
function Scanner.localPathsOf(book, within_dir)
    local out, seen = {}, {}
    local prefix = nil
    if within_dir ~= nil then
        local dir = normalizePath(within_dir)
        if dir == "" then return out end
        prefix = dir .. "/"
    end
    local function add(p)
        if type(p) == "string" and p ~= "" and not seen[p] then
            seen[p] = true
            if not prefix or normalizePath(p):sub(1, #prefix) == prefix then
                table.insert(out, p)
            end
        end
    end
    if type(book) == "table" then
        add(book.local_path)
        for _, p in ipairs(book.all_local_paths or {}) do add(p) end
    end
    return out
end

--- The books with a copy inside `dir`, each pointing at that copy. Identical files share one
-- entry whose primary path may be elsewhere, and uploads take the folder from the path.
function Scanner.booksInDir(books, dir)
    local out = {}
    for _, b in ipairs(books or {}) do
        local path = Scanner.localPathsOf(b, dir or "")[1]
        if path and path ~= b.local_path then
            local copy = {}
            for k, v in pairs(b) do copy[k] = v end
            copy.local_path = path
            copy.filename = path:match("([^/]+)$")
            b = copy
        end
        if path then table.insert(out, b) end
    end
    return out
end

local function loadMemCache()
    if not Scanner._mem_cache then
        local disk = loadLocalBooksCacheDisk()
        if type(disk) == "table" and type(disk.books) == "table" then
            Scanner._mem_cache = disk.books
            _outdated = not isCurrentCache(disk)
        else
            Scanner._mem_cache = {}
            _outdated = false
        end
    end
    return Scanner._mem_cache
end

local function buildLocalItem(filepath, cat_entry)
    if not filepath or filepath == "" then return nil end
    local f_size = (lfs and lfs.attributes and lfs.attributes(filepath, "size")) or 0
    local f_mtime = (lfs and lfs.attributes and lfs.attributes(filepath, "modification")) or os.time()
    local filename = filepath:match("([^/\\]+)$") or filepath
    local ext = (filename:match("%.([^%.]+)$") or "epub"):lower()
    local fallback_title = filename:gsub("%.[^%.]+$", "")

    local cloud_id = cat_entry and (cat_entry.cloud_id or cat_entry.id)
    local pmd5 = (cat_entry and cat_entry.hashes and cat_entry.hashes.partial_md5)
        or getCachedPartialMD5(filepath)
    local authors = cat_entry and cat_entry.authors
    if type(authors) == "table" then authors = table.concat(authors, ", ") end

    return {
        id = cloud_id or filepath,
        cloud_id = cloud_id,
        is_in_cloud = (cloud_id ~= nil),
        folder = cat_entry and cat_entry.folder or nil,
        has_cover = cat_entry and cat_entry.has_cover or nil,
        cover_etag = cat_entry and cat_entry.cover_etag or nil,
        metadata_source = cat_entry and cat_entry.metadata_source or nil,
        local_path = filepath,
        all_local_paths = { filepath },
        filename = filename,
        format = ext,
        size_bytes = f_size,
        mtime = f_mtime,
        sidecar_mtime = 0,
        last_read_ts = f_mtime,
        title = (cat_entry and cat_entry.title) or fallback_title,
        authors = authors or "",
        series = cat_entry and cat_entry.series,
        series_index = cat_entry and cat_entry.series_index,
        language = cat_entry and cat_entry.language,
        isbn = cat_entry and cat_entry.isbn,
        percent = (cat_entry and cat_entry.percent) or 0,
        status = (cat_entry and cat_entry.status) or "unread",
        partial_md5 = pmd5,
    }
end

--- Registers downloaded books into the in-memory and disk caches without a re-scan.
-- One cache write and one book-links write for the whole list.
-- @param list table Array of { path = string, entry = catalog entry }
-- @return table The new or updated device book items
function Scanner.registerDownloadedBooks(list)
    local cache = loadMemCache()
    local by_path, by_cid = {}, {}
    for idx, b in ipairs(cache) do
        if b.local_path then by_path[b.local_path] = idx end
        if b.cloud_id then by_cid[b.cloud_id] = idx end
    end

    local out, links = {}, {}
    for _, rec in ipairs(list or {}) do
        local item = buildLocalItem(rec.path, rec.entry)
        if item then
            local idx = by_path[rec.path] or (item.cloud_id and by_cid[item.cloud_id])
            if idx then
                -- Keep any other copies of this book that are already known.
                for _, p in ipairs(Scanner.localPathsOf(cache[idx])) do
                    if p ~= rec.path then table.insert(item.all_local_paths, p) end
                end
                cache[idx] = item
            else
                table.insert(cache, item)
                idx = #cache
            end
            by_path[rec.path] = idx
            if item.cloud_id then
                by_cid[item.cloud_id] = idx
                links[rec.path] = item.cloud_id
            end
            table.insert(out, item)
        end
    end
    if #out == 0 then return out end

    table.sort(cache, function(a, b)
        return tostring(a.title or ""):lower() < tostring(b.title or ""):lower()
    end)
    saveLocalBooksCacheDisk(cache)
    Settings.linkBooksBatch(links)
    return out
end

--- Single-book form of registerDownloadedBooks.
function Scanner.registerDownloadedBook(filepath, cat_entry)
    return Scanner.registerDownloadedBooks({ { path = filepath, entry = cat_entry } })[1]
end

--- Forgets local files that no longer exist. A book keeps its entry while another copy remains.
-- One cache write and one book-links write for the whole list.
function Scanner.removeLocalPaths(paths)
    local gone = {}
    for _, p in ipairs(paths or {}) do gone[p] = true end
    if next(gone) == nil then return end

    local cache = loadMemCache()
    local survivors = {}
    local changed = false
    for i = #cache, 1, -1 do
        local item = cache[i]
        local keep, touched = {}, false
        for _, p in ipairs(Scanner.localPathsOf(item)) do
            if gone[p] then touched = true else table.insert(keep, p) end
        end
        if touched then
            changed = true
            if #keep == 0 then
                table.remove(cache, i)
            else
                if gone[item.local_path] then
                    item.local_path = keep[1]
                    item.filename = keep[1]:match("([^/\\]+)$")
                    if not item.cloud_id then item.id = keep[1] end
                end
                item.all_local_paths = keep
                if item.cloud_id then survivors[item.cloud_id] = item.local_path end
            end
        end
    end
    if changed then saveLocalBooksCacheDisk(cache) end
    Settings.unlinkPaths(gone, survivors)
end

--- Unregisters an offloaded/deleted book by path and/or cloud id (all of its copies).
function Scanner.unregisterLocalBook(filepath, cloud_id)
    local paths = { filepath }
    for _, b in ipairs(loadMemCache()) do
        if b.local_path == filepath or (cloud_id and b.cloud_id == cloud_id) then
            for _, p in ipairs(Scanner.localPathsOf(b)) do table.insert(paths, p) end
        end
    end
    Scanner.removeLocalPaths(paths)
end

--- Updates the cache and book links after a paste, without a re-scan.
-- @param ops table Array of { from, to, is_dir, replaced }
-- @param mode string "cut" or "copy"
function Scanner.applyPaste(ops, mode)
    local replaced = {}
    for _, op in ipairs(ops or {}) do
        if op.replaced then table.insert(replaced, op.to) end
    end
    if #replaced > 0 then Scanner.removeLocalPaths(replaced) end

    local cache = loadMemCache()
    local changed = false
    for _, op in ipairs(ops or {}) do
        for _, item in ipairs(cache) do
            local paths, touched = {}, false
            for _, p in ipairs(Scanner.localPathsOf(item)) do
                local new_path = Settings.remapPath(p, op)
                if new_path then
                    touched = true
                    if mode == "copy" then table.insert(paths, p) end
                    table.insert(paths, new_path)
                else
                    table.insert(paths, p)
                end
            end
            if touched then
                changed = true
                local primary = mode ~= "copy" and Settings.remapPath(item.local_path or "", op)
                if primary then
                    item.local_path = primary
                    item.filename = primary:match("([^/]+)$")
                    if not item.cloud_id then item.id = primary end
                end
                item.all_local_paths = paths
            end
        end
    end
    if changed then saveLocalBooksCacheDisk(cache) end
    Settings.relocateLinks(ops, mode)
end

--- Deletes files from the device, then updates the cache and links for those really gone.
-- @return table removed paths, table failed paths
function Scanner.deleteLocalFiles(paths)
    local removed, failed = {}, {}
    for _, p in ipairs(paths or {}) do
        local ok = os.remove(p)
        if ok or not (lfs and lfs.attributes and lfs.attributes(p, "mode")) then
            table.insert(removed, p)
        else
            table.insert(failed, p)
        end
    end
    Scanner.removeLocalPaths(removed)
    return removed, failed
end

-- A symlink is an entry of its own: never walk or delete through one.
local function linkSafeMode(path)
    local stat = lfs.symlinkattributes or lfs.attributes
    return stat(path, "mode")
end

local function listEntries(dir)
    local out = {}
    for name in lfs.dir(dir) do
        if name ~= "." and name ~= ".." then table.insert(out, { name = name, path = dir .. "/" .. name }) end
    end
    return out
end

--- How many things inside `dir` are not among `known_paths`: reading data, hidden and other files.
-- A `.sdr` or hidden folder counts once.
function Scanner.countFolderExtras(dir, known_paths)
    local known = {}
    for _, p in ipairs(known_paths or {}) do known[normalizePath(p)] = true end
    local function count(path)
        if not (lfs and lfs.dir) or linkSafeMode(path) ~= "directory" then return 0 end
        local n = 0
        for _, e in ipairs(listEntries(path)) do
            local hidden = e.name:sub(1, 1) == "." or e.name:match("%.sdr$")
            if not hidden and linkSafeMode(e.path) == "directory" then
                n = n + count(e.path)
            elseif not known[e.path] then
                n = n + 1
            end
        end
        return n
    end
    return count(normalizePath(dir))
end

-- The shelf's own root, anything above it, and KOReader's home folder are never deleted.
local function isProtectedDir(dir)
    if dir == "" or not dir:match("[^/]/[^/]") then return true end
    local roots = { Scanner.getEffectiveBooksDirs()[1] }
    local home = _G.G_reader_settings and _G.G_reader_settings.readSetting
        and _G.G_reader_settings:readSetting("home_dir")
    if home then table.insert(roots, home) end
    for _, root in ipairs(roots) do
        root = normalizePath(root)
        if root == dir or root:sub(1, #dir + 1) == dir .. "/" then return true end
    end
    return false
end

Scanner.isProtectedDir = isProtectedDir

--- Deletes a folder with everything in it, then forgets the books that were there.
--- @return boolean true when the folder is gone
function Scanner.deleteFolderTree(dir)
    dir = normalizePath(dir)
    if isProtectedDir(dir) or not (lfs and lfs.dir) or linkSafeMode(dir) ~= "directory" then return false end

    local function purge(path)
        for _, e in ipairs(listEntries(path)) do
            if linkSafeMode(e.path) == "directory" then
                purge(e.path)
            else
                os.remove(e.path)
            end
        end
        if lfs.rmdir then lfs.rmdir(path) else os.remove(path) end
    end
    purge(dir)

    local gone = {}
    for _, book in ipairs(loadMemCache()) do
        for _, p in ipairs(Scanner.localPathsOf(book, dir)) do
            if not lfs.attributes(p, "mode") then table.insert(gone, p) end
        end
    end
    Scanner.removeLocalPaths(gone)
    return lfs.attributes(dir, "mode") == nil
end

--- Fast cached local books lookup (<5ms): avoids filesystem walk & hashes on Home Screen open.
function Scanner.getCachedLocalBooks(catalog, open_doc_info)
    local cached = (not _outdated) and Scanner._mem_cache or nil
    if not cached then
        local disk = loadLocalBooksCacheDisk()
        if isCurrentCache(disk) and #disk.books > 0 then
            cached = disk.books
            Scanner._mem_cache = cached
            _outdated = false
        end
    end
    if not cached then
        return Scanner.scanLocalBooks(catalog, open_doc_info)
    end

    local has_catalog = (type(catalog) == "table" and type(catalog.books) == "table")
    local links = Settings.loadBookLinks()
    local own_info = has_catalog and require("nimbus_bookinfo").ownBooks() or {}
    local rescan = false
    local matched = {}
    for _, item in ipairs(cached) do
        local cid = links.by_path[item.local_path] or item.cloud_id
        if has_catalog then
            -- The entry gave this record its title, or joined several files into it.
            if item.cloud_id and not isLiveEntry(catalog, item.cloud_id)
                    and (isChosen(item.metadata_source) or #(item.all_local_paths or {}) > 1) then
                item.stale = true
                rescan = true
            end
            if cid and (not catalog.books[cid] or catalog.books[cid].deleted) then
                cid = nil
            end
            if not cid and item.partial_md5 then
                cid = Matcher.idByPartialMd5(catalog, item.partial_md5)
            end
            if not cid and item.local_path then
                cid = Matcher.autoMatchFile(catalog, item.local_path, item)
                if cid then matched[item.local_path] = cid end
            end
            item.cloud_id = cid
            item.is_in_cloud = (cid ~= nil)
            item.id = cid or item.local_path
            local cat_entry = cid and catalog.books[cid] or nil
            if cat_entry then
                item.folder = cat_entry.folder
                item.has_cover = cat_entry.has_cover
                item.cover_etag = cat_entry.cover_etag
                local source = detailsSource(cat_entry, own_info)
                if item.metadata_source == "web" and not isChosen(source) then
                    -- The edits were undone, so the book's own details have to be read again.
                    item.stale = true
                    rescan = true
                end
                item.metadata_source = source
                if isChosen(source) then
                    if cat_entry.title and cat_entry.title ~= "" then item.title = cat_entry.title end
                    local cat_authors = type(cat_entry.authors) == "table" and table.concat(cat_entry.authors, ", ") or cat_entry.authors
                    if cat_authors and cat_authors ~= "" then item.authors = cat_authors end
                    if cat_entry.series ~= nil then item.series = cat_entry.series end
                    if cat_entry.series_index ~= nil then item.series_index = cat_entry.series_index end
                    if cat_entry.language ~= nil then item.language = cat_entry.language end
                    if cat_entry.isbn ~= nil then item.isbn = cat_entry.isbn end
                end
            else
                item.folder = nil
                item.has_cover = nil
                item.cover_etag = nil
                item.metadata_source = nil
            end
        end
        if open_doc_info and open_doc_info.filepath == item.local_path then
            local sdr = Scanner.readSidecarMeta(item.local_path)
            if sdr.percent then item.percent = sdr.percent end
            if sdr.status then item.status = sdr.status end
        end
    end
    if next(matched) ~= nil then
        Settings.linkBooksBatch(matched)
    end
    if rescan then
        return Scanner.scanLocalBooks(catalog, open_doc_info)
    end
    return cached
end

--- Returns the relative subdirectory of `filepath` under `root_dirs` (e.g. "Beeline" or "").
function Scanner.getRelativeDir(filepath, root_dirs)
    if not filepath or filepath == "" then return "" end
    local norm_fp = tostring(filepath):gsub("\\", "/")
    local dir_part = norm_fp:match("^(.*)/[^/]+$") or ""
    root_dirs = root_dirs or Scanner.getEffectiveBooksDirs()
    for _, r in ipairs(root_dirs) do
        local nr = tostring(r):gsub("\\", "/"):gsub("/+$", "")
        if nr ~= "" then
            if dir_part == nr then
                return ""
            elseif dir_part:sub(1, #nr + 1) == (nr .. "/") then
                return dir_part:sub(#nr + 2)
            end
        end
    end
    return ""
end

function Scanner.getKOReaderSortSettings()
    local collate = "strcoll"
    local reverse_collate = false
    local collate_mixed = false
    if _G.G_reader_settings then
        if _G.G_reader_settings.readSetting then
            collate = _G.G_reader_settings:readSetting("collate") or "strcoll"
        end
        if _G.G_reader_settings.isTrue then
            reverse_collate = _G.G_reader_settings:isTrue("reverse_collate")
            collate_mixed = _G.G_reader_settings:isTrue("collate_mixed")
        end
    end
    return {
        collate = collate,
        reverse = reverse_collate,
        mixed = collate_mixed,
    }
end

local function parseIsoTimestamp(iso)
    if type(iso) ~= "string" then return 0 end
    local y, m, d, hh, mm, ss = iso:match("^(%d%d%d%d)%-(%d%d)%-(%d%d)T(%d%d):(%d%d):(%d%d)")
    if not y then return 0 end
    return os.time({
        year = tonumber(y),
        month = tonumber(m),
        day = tonumber(d),
        hour = tonumber(hh),
        min = tonumber(mm),
        sec = tonumber(ss),
    }) or 0
end

local function getItemLastRead(item, merged_progress)
    local mp = merged_progress and merged_progress[item.cloud_id or item.id]
    local mp_ts = (mp and tonumber(mp.updated_at)) or 0
    return math.max(tonumber(item.last_read_ts) or 0, mp_ts)
end

local function getItemModTime(item)
    return math.max(tonumber(item.mtime) or 0, parseIsoTimestamp(item.updated_at or item.added_at))
end

local function getItemPercent(item, merged_progress)
    local mp = merged_progress and merged_progress[item.cloud_id or item.id]
    return (mp and tonumber(mp.percent)) or tonumber(item.percent) or 0
end

local function getItemAuthors(item)
    if type(item.authors) == "table" then
        return table.concat(item.authors, ", "):lower()
    end
    return tostring(item.authors or ""):lower()
end

function Scanner.compareItems(a, b, merged_progress, sort_opts)
    sort_opts = sort_opts or Scanner.getKOReaderSortSettings()
    local collate = sort_opts.collate or "strcoll"
    local reverse = sort_opts.reverse == true

    local ta = tostring(a.title or a.name or ""):lower()
    local tb = tostring(b.title or b.name or ""):lower()

    local cmp_res = nil
    if collate == "access" then
        local va = getItemLastRead(a, merged_progress)
        local vb = getItemLastRead(b, merged_progress)
        if va ~= vb then cmp_res = va > vb end
    elseif collate == "date" then
        local va = getItemModTime(a)
        local vb = getItemModTime(b)
        if va ~= vb then cmp_res = va > vb end
    elseif collate == "size" then
        local va = tonumber(a.size_bytes) or 0
        local vb = tonumber(b.size_bytes) or 0
        if va ~= vb then cmp_res = va > vb end
    elseif collate == "type" then
        local fa = tostring(a.format or ""):lower()
        local fb = tostring(b.format or ""):lower()
        if fa ~= fb then cmp_res = fa < fb end
    elseif collate == "percent_unopened_first" then
        local pa = getItemPercent(a, merged_progress)
        local pb = getItemPercent(b, merged_progress)
        local ua = (pa <= 0) and 1 or 0
        local ub = (pb <= 0) and 1 or 0
        if ua ~= ub then
            cmp_res = ua > ub
        elseif pa ~= pb then
            cmp_res = pa > pb
        end
    elseif collate == "percent_unopened_last" or collate == "percent_natural" then
        local pa = getItemPercent(a, merged_progress)
        local pb = getItemPercent(b, merged_progress)
        if pa ~= pb then cmp_res = pa > pb end
    elseif collate == "authors" then
        local aa = getItemAuthors(a)
        local ab = getItemAuthors(b)
        if aa ~= ab then cmp_res = aa < ab end
    elseif collate == "series" then
        local sa = tostring(a.series or ""):lower()
        local sb = tostring(b.series or ""):lower()
        if sa ~= sb then
            if sa == "" then cmp_res = false
            elseif sb == "" then cmp_res = true
            else cmp_res = sa < sb end
        else
            local ia = tonumber(a.series_index) or 0
            local ib = tonumber(b.series_index) or 0
            if ia ~= ib then cmp_res = ia < ib end
        end
    end

    if cmp_res == nil then
        if ta ~= tb then
            cmp_res = ta < tb
        else
            return false
        end
    end

    if reverse then return not cmp_res end
    return cmp_res
end

function Scanner.sortItems(items, merged_progress, sort_opts)
    sort_opts = sort_opts or Scanner.getKOReaderSortSettings()
    table.sort(items, function(a, b)
        return Scanner.compareItems(a, b, merged_progress, sort_opts)
    end)
    return items
end

local function buildFolderItems(folder_buckets, books, merged_progress)
    local sort_opts = Scanner.getKOReaderSortSettings()
    local folders = {}
    for sub_path, list in pairs(folder_buckets) do
        local name = sub_path:match("([^/]+)$") or sub_path
        Scanner.sortItems(list, merged_progress, sort_opts)
        local sample_books = {}
        for i = 1, math.min(4, #list) do
            table.insert(sample_books, list[i])
        end
        local max_last_read, max_mtime, sum_size = 0, 0, 0
        for _, child in ipairs(list) do
            local lr = getItemLastRead(child, merged_progress)
            if lr > max_last_read then max_last_read = lr end
            local mt = getItemModTime(child)
            if mt > max_mtime then max_mtime = mt end
            sum_size = sum_size + (tonumber(child.size_bytes) or 0)
        end
        table.insert(folders, {
            is_folder = true,
            name = name,
            title = name,
            path = sub_path,
            book_count = #list,
            sample_books = sample_books,
            last_read_ts = max_last_read,
            mtime = max_mtime,
            size_bytes = sum_size,
        })
    end

    Scanner.sortItems(folders, merged_progress, sort_opts)
    Scanner.sortItems(books, merged_progress, sort_opts)

    local items = {}
    for _, f in ipairs(folders) do table.insert(items, f) end
    for _, b in ipairs(books) do table.insert(items, b) end
    if sort_opts.mixed then
        Scanner.sortItems(items, merged_progress, sort_opts)
    end
    return folders, books, items
end

local function isListableFolderName(name)
    return not name:match("^%.") and not name:match("%.sdr$") and not EXCLUDED_DIRS[name]
end

--- True when a folder tree (to `depth` levels) contains no files, ignoring hidden and .sdr entries.
local function holdsNoFiles(dir, depth)
    local ok, empty = pcall(function()
        for name in lfs.dir(dir) do
            if isListableFolderName(name) then
                local path = dir .. "/" .. name
                if lfs.attributes(path, "mode") ~= "directory" or depth <= 0
                        or not holdsNoFiles(path, depth - 1) then
                    return false
                end
            end
        end
        return true
    end)
    return ok and empty == true
end

--- Lists folders (containing supported books) and books directly inside `dir_path` (or root_dirs).
function Scanner.listFolderContents(dir_path, device_books, root_dirs, merged_progress)
    root_dirs = root_dirs or Scanner.getEffectiveBooksDirs()
    if not dir_path or dir_path == "" then
        dir_path = root_dirs[1]
    end
    if not dir_path then
        return { folders = {}, books = {}, items = {}, can_go_up = false, parent_dir = nil, current_dir = nil, current_label = "" }
    end

    local norm_cur = tostring(dir_path):gsub("\\", "/"):gsub("/+$", "")
    local books = {}
    local prefix = norm_cur .. "/"
    local folder_buckets = {}

    for _, b in ipairs(device_books or {}) do
        -- A book with copies is listed in every folder that holds one of them.
        for _, lp in ipairs(Scanner.localPathsOf(b)) do
            if lp:sub(1, #prefix) == prefix then
                local item = b
                if lp ~= b.local_path then
                    item = {}
                    for k, v in pairs(b) do item[k] = v end
                    item.local_path = lp
                    item.filename = lp:match("([^/]+)$")
                end
                local rel = lp:sub(#prefix + 1)
                local sub = rel:match("^([^/]+)/")
                if sub then
                    local sub_path = norm_cur .. "/" .. sub
                    folder_buckets[sub_path] = folder_buckets[sub_path] or {}
                    table.insert(folder_buckets[sub_path], item)
                else
                    table.insert(books, item)
                end
            end
        end
    end

    -- Folders without any files (just made, or emptied) hold no books but must still be shown.
    if lfs and lfs.dir and lfs.attributes then
        pcall(function()
            for name in lfs.dir(norm_cur) do
                if isListableFolderName(name) and not Scanner.isBookFile(name) then
                    local sub_path = norm_cur .. "/" .. name
                    if not folder_buckets[sub_path] and lfs.attributes(sub_path, "mode") == "directory"
                            and holdsNoFiles(sub_path, 3) then
                        folder_buckets[sub_path] = {}
                    end
                end
            end
        end)
    end

    local folders, sorted_books, items = buildFolderItems(folder_buckets, books, merged_progress)

    local is_root = false
    for _, r in ipairs(root_dirs) do
        local nr = tostring(r):gsub("\\", "/"):gsub("/+$", "")
        if nr == norm_cur then is_root = true; break end
    end
    local parent_dir = nil
    if not is_root then
        parent_dir = norm_cur:match("^(.*)/[^/]+$")
    end

    return {
        folders = folders,
        books = sorted_books,
        items = items,
        can_go_up = (not is_root and parent_dir ~= nil),
        parent_dir = parent_dir,
        current_dir = norm_cur,
        current_label = norm_cur:match("([^/]+)$") or norm_cur,
    }
end

--- The virtual cloud folder of a catalog book. A book never moved by hand takes
--- the folder of its local copy, or one named after its series.
function Scanner.cloudRelativeDir(book, local_path, root_dirs)
    if not book.relative_dir_set_at and (not book.relative_dir or book.relative_dir == "") then
        if local_path then
            return Scanner.getRelativeDir(local_path, root_dirs)
        elseif type(book.series) == "string" and book.series ~= "" then
            return Scanner.folderNameFromSeries(book.series)
        end
    end
    return book.relative_dir
end

--- Lists virtual cloud folders (from `entry.relative_dir`) and books inside `rel_dir` ("" = root).
function Scanner.listCloudFolderContents(rel_dir, cloud_books, merged_progress)
    local norm_cur = tostring(rel_dir or ""):gsub("\\", "/"):gsub("^/+", ""):gsub("/+$", "")
    local books = {}
    local folder_buckets = {}
    local prefix = (norm_cur == "") and "" or (norm_cur .. "/")

    for _, b in ipairs(cloud_books or {}) do
        local b_rel = tostring(b.relative_dir or ""):gsub("\\", "/"):gsub("^/+", ""):gsub("/+$", "")
        if b_rel == norm_cur then
            table.insert(books, b)
        elseif prefix == "" or b_rel:sub(1, #prefix) == prefix then
            local rest = (prefix == "") and b_rel or b_rel:sub(#prefix + 1)
            local sub = rest:match("^([^/]+)")
            if sub and sub ~= "" then
                local sub_path = (norm_cur == "") and sub or (norm_cur .. "/" .. sub)
                folder_buckets[sub_path] = folder_buckets[sub_path] or {}
                table.insert(folder_buckets[sub_path], b)
            end
        end
    end

    local folders, sorted_books, items = buildFolderItems(folder_buckets, books, merged_progress)
    local can_go_up = (norm_cur ~= "")
    local parent_dir = can_go_up and (norm_cur:match("^(.*)/[^/]+$") or "") or nil

    return {
        folders = folders,
        books = sorted_books,
        items = items,
        can_go_up = can_go_up,
        parent_dir = parent_dir,
        current_dir = norm_cur,
        current_label = norm_cur:match("([^/]+)$") or norm_cur,
    }
end

return Scanner
