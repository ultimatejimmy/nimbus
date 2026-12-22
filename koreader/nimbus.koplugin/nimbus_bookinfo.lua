--[[--
nimbus_bookinfo.lua
Rating, review, custom cover and custom book details between this device and bookinfo.json.
Only these travel: the rest of a sidecar is about this device's screen, and a sidecar is code.

Each of the four is its own record, { updated_at, value } or { updated_at, removed }, and the
newest wins. As with highlights, the book's sidecar remembers what was synced into it, so
something only counts as removed when that same sidecar once had it.

Everything here that writes bookinfo_state.lua runs in the main process.
--]]

local ok_lfs, lfs = pcall(require, "libs/libkoreader-lfs")
if not ok_lfs or not lfs then
    ok_lfs, lfs = pcall(require, "lfs")
end

local Settings = require("nimbus_settings")
local Hash = require("nimbus_hash")
local Merge = require("nimbus_merge")
local Logger = require("nimbus_logger")

local BookInfo = {}

local SYNCED_KEY = "nimbus_bookinfo"
local FIELDS = { "rating", "note", "details", "cover" }
local DETAIL_KEYS = { "title", "authors", "series", "series_index", "language", "keywords", "description" }
local COVER_EXTENSIONS = { jpg = true, jpeg = true, png = true, gif = true, webp = true, bmp = true, tif = true, tiff = true, svg = true }
local MAX_COVER_BYTES = 5 * 1024 * 1024
local BOOKS_PER_TICK = 5

function BookInfo.statePath()
    return Settings.getAccountDir() .. "/bookinfo_state.lua"
end

--- This device's own records: { books = { [book_id] = { [field] = record } } }
function BookInfo.loadState()
    local st = Settings.readLuaTable(BookInfo.statePath()) or {}
    st.books = st.books or {}
    return st
end

function BookInfo.ownBooks()
    return BookInfo.loadState().books
end

-- Book ids become file names here and in the cloud.
local function safeId(book_id)
    return type(book_id) == "string" and book_id:match("^[%w_%-]+$") ~= nil
end

local function coverDir()
    return Settings.getAccountDir() .. "/bookinfo_covers"
end

--- The copy of a cover this device publishes, kept so it can be uploaded after the book moves.
function BookInfo.outgoingCover(book_id, ext)
    return coverDir() .. "/" .. book_id .. "." .. ext
end

local function incomingCover(book_id, ext)
    return coverDir() .. "/incoming/" .. book_id .. "." .. ext
end

local function copyFile(from, to)
    local input = io.open(from, "rb")
    if not input then return false end
    local body = input:read("*a")
    input:close()
    return Settings.writeAtomicFile(to, body)
end

local function cleanDetails(props)
    if type(props) ~= "table" then return nil end
    local out = {}
    for _, key in ipairs(DETAIL_KEYS) do
        local v = props[key]
        if (type(v) == "string" and v ~= "") or type(v) == "number" then out[key] = v end
    end
    return next(out) and out or nil
end

--- What identifies a value, or nil when it isn't one we accept.
local function signatureOf(field, value)
    if value == nil then return nil end
    if field == "rating" then
        local n = tonumber(value)
        return (n and n >= 1 and n <= 5 and n == math.floor(n)) and tostring(n) or nil
    elseif field == "note" then
        return (type(value) == "string" and value ~= "") and Hash.sha256String(value) or nil
    elseif field == "details" then
        local clean = cleanDetails(value)
        if not clean then return nil end
        local parts = {}
        for _, key in ipairs(DETAIL_KEYS) do
            if clean[key] ~= nil then table.insert(parts, key .. "=" .. tostring(clean[key])) end
        end
        return Hash.sha256String(table.concat(parts, "\31"))
    end
    if type(value) ~= "table" or not COVER_EXTENSIONS[value.ext or ""] then return nil end
    return (type(value.sha256) == "string" and value.sha256:match("^%x+$")) and value.sha256 or nil
end

-- A date such as summary.modified ("2026-12-05") as a time, or nil.
local function dateEpoch(date)
    local y, m, d = tostring(date or ""):match("^(%d+)-(%d+)-(%d+)")
    if not y then return nil end
    return os.time({ year = tonumber(y), month = tonumber(m), day = tonumber(d), hour = 12 })
end

--- What a book has now: { [field] = { value, sig, since, path } }. `since` is when it was set, as
-- far as the files can tell, and 1 (older than any real change) when they can't.
local function read(filepath, doc_settings)
    local DocSettings = require("docsettings")
    local found = {}
    local function add(field, value, since, path)
        local sig = signatureOf(field, value)
        if sig then found[field] = { value = value, sig = sig, since = since or 1, path = path } end
    end

    local summary = doc_settings and doc_settings:readSetting("summary")
    if type(summary) == "table" then
        add("rating", tonumber(summary.rating), dateEpoch(summary.modified))
        add("note", summary.note, dateEpoch(summary.modified))
    end

    local metadata_file = DocSettings:findCustomMetadataFile(filepath)
    if metadata_file then
        local custom = DocSettings.openSettingsFile(metadata_file):readSetting("custom_props")
        add("details", cleanDetails(custom), lfs.attributes(metadata_file, "modification"))
    end

    local cover = DocSettings:findCustomCoverFile(filepath)
    local attr = cover and lfs.attributes(cover)
    if attr and attr.size <= MAX_COVER_BYTES then
        local ext = (cover:match("%.([^%.]+)$") or ""):lower()
        local sha = COVER_EXTENSIONS[ext] and Hash.sha256File(cover)
        if sha then add("cover", { ext = ext, sha256 = sha }, attr.modification, cover) end
    end
    return found
end

-- Makes this device's record of a value, keeping the cover itself for the upload.
local function publish(own, book_id, field, item, updated_at)
    if item and field == "cover" then
        if not copyFile(item.path, BookInfo.outgoingCover(book_id, item.value.ext)) then return false end
    end
    own[field] = item and { updated_at = updated_at, value = item.value }
        or { updated_at = updated_at, removed = true }
    return true
end

-- A book can be in several clouds, each knowing it under its own id. What has been synced for
-- the first is kept where older versions kept it; the others go in `also`, by book id.
local function markerOf(doc_settings, book_id)
    local root = doc_settings:readSetting(SYNCED_KEY)
    if type(root) ~= "table" then return nil end
    local marker = root.book_id == book_id and root or (root.also and root.also[book_id])
    if type(marker) ~= "table" then return nil end
    marker.fields = marker.fields or {}
    return marker
end

local function saveMarker(doc_settings, marker)
    local root = doc_settings:readSetting(SYNCED_KEY)
    if type(root) ~= "table" or root.book_id == marker.book_id then
        if type(root) == "table" and root ~= marker then marker.also = root.also end
        return doc_settings:saveSetting(SYNCED_KEY, marker)
    end
    root.also = root.also or {}
    root.also[marker.book_id] = marker
    return doc_settings:saveSetting(SYNCED_KEY, root)
end

--- The signature of the cover already synced into an open book, for the download to skip it.
function BookInfo.syncedCover(ui, book_id)
    local marker = ui and ui.doc_settings and markerOf(ui.doc_settings, book_id)
    return marker and marker.fields.cover and marker.fields.cover.sig or nil
end

-- Records what was set, changed or removed on this device since the last sync.
local function collect(ui, book_id, own, marker, first_time)
    local changed = false
    local found = read(ui.document.file, ui.doc_settings)
    for _, field in ipairs(FIELDS) do
        local item, last, mine = found[field], marker.fields[field], own[field]
        if item and (not last or last.sig ~= item.sig) then
            local ts
            if mine and not mine.removed and signatureOf(field, mine.value) == item.sig then
                ts = mine.updated_at -- already published while the book was closed
            else
                -- What was there before the first sync keeps its own age, so it can't override
                -- a later choice made elsewhere.
                ts = first_time and item.since or os.time()
                if last and ts <= last.ts then ts = last.ts + 1 end
                if publish(own, book_id, field, item, ts) then changed = true else ts = nil end
            end
            if ts then marker.fields[field] = { sig = item.sig, ts = ts } end
        elseif not item and last and last.sig then
            local ts = math.max(os.time(), last.ts + 1)
            publish(own, book_id, field, nil, ts)
            marker.fields[field] = { ts = ts }
            changed = true
        end
    end
    return changed, found
end

local function applyReview(ui, field, value)
    local summary = ui.doc_settings:readSetting("summary")
    if type(summary) ~= "table" then
        summary = {}
        ui.doc_settings:saveSetting("summary", summary)
    end
    -- Changed in place: KOReader's status screen holds the same table.
    summary[field] = value
    summary.modified = os.date("%Y-%m-%d")
    return true
end

local function applyDetails(ui, filepath, value)
    local DocSettings = require("docsettings")
    local metadata_file = DocSettings:findCustomMetadataFile(filepath)
    local custom = DocSettings.openSettingsFile(metadata_file)
    local original = custom:readSetting("doc_props")
    if not original then
        original = {}
        for k, v in pairs(ui.doc_props or {}) do
            if k ~= "display_title" then original[k] = v end
        end
        custom:saveSetting("doc_props", original)
    end
    local before = custom:readSetting("custom_props") or {}
    if value then
        custom:saveSetting("custom_props", value)
        if not custom:flushCustomMetadata(filepath) then return false end
    elseif metadata_file then
        os.remove(metadata_file)
    end
    if ui.doc_props then
        for _, key in ipairs(DETAIL_KEYS) do
            if before[key] ~= nil or (value and value[key] ~= nil) then
                ui.doc_props[key] = (value and value[key]) or original[key]
            end
        end
        ui.doc_props.display_title = ui.doc_props.title or filepath:match("([^/]+)%.[^%.]+$")
    end
    return true
end

local function applyCover(filepath, book_id, value)
    local DocSettings = require("docsettings")
    local current = DocSettings:findCustomCoverFile(filepath)
    if not value then
        if current then os.remove(current) end
        return true
    end
    local incoming = incomingCover(book_id, value.ext)
    -- Not downloaded, or not what the record describes: try again next time.
    if Hash.sha256File(incoming) ~= value.sha256 then return false end
    if current then os.remove(current) end
    local ok = DocSettings:flushCustomCover(filepath, incoming)
    if ok then os.remove(incoming) end
    return ok == true
end

--- The newest records for one book from this device and the others.
local function newest(book_id, own, shards)
    local all = { { device_id = Settings.load().device_id, books = { [book_id] = own } } }
    for _, shard in ipairs(shards or {}) do table.insert(all, shard) end
    return Merge.mergeBookInfo(all)[book_id] or {}
end

--- Downloads another device's newer cover, ready for sync() to apply. Safe in a background task.
-- @param have signature of the cover the book already has
function BookInfo.fetchCover(book_id, shards, have)
    if not safeId(book_id) then return end
    local rec = newest(book_id, BookInfo.ownBooks()[book_id] or {}, shards).cover
    local sig = rec and not rec.removed and signatureOf("cover", rec.value)
    local device = rec and tostring(rec.device_id or "")
    if not sig or sig == have or not device:match("^[%w_%-%.]+$") or device:match("^%.") then return end
    local dest = incomingCover(book_id, rec.value.ext)
    if Hash.sha256File(dest) == sig then return end
    require("util").makePath(coverDir() .. "/incoming")
    local rel = "_sync/devices/" .. device .. "/covers/" .. book_id .. "." .. rec.value.ext
    require("nimbus_cloud").downloadFile(rel, dest, function(ok, err)
        if not ok then Logger.warn("Could not download a custom cover: " .. tostring(err)) end
    end)
end

--- Syncs the open book's rating, review, cover and details.
-- @param shards other devices' bookinfo.json, or nil to only record local changes
-- @return table { changed, applied }, where changed means there is something to upload
function BookInfo.sync(ui, book_id, shards)
    local result = { changed = false, applied = 0 }
    if not (safeId(book_id) and ui and ui.document and ui.document.file and ui.doc_settings) then
        return result
    end
    local filepath = ui.document.file
    local marker = markerOf(ui.doc_settings, book_id)
    local first_time = marker == nil
    marker = marker or { book_id = book_id, fields = {} }
    local cover_before = marker.fields.cover and marker.fields.cover.sig

    local state = BookInfo.loadState()
    local own = state.books[book_id] or {}
    local found
    result.changed, found = collect(ui, book_id, own, marker, first_time)
    if next(own) ~= nil then state.books[book_id] = own end
    -- The records must be on disk before the sidecar counts them as synced.
    if result.changed and not Settings.writeLuaTable(BookInfo.statePath(), state) then
        Logger.warn("Could not save " .. BookInfo.statePath())
        return result
    end

    if shards then
        local merged = newest(book_id, own, shards)
        local files_changed = false
        for _, field in ipairs(FIELDS) do
            local rec, last = merged[field], marker.fields[field]
            if rec and (not last or rec.updated_at > last.ts) then
                local sig = not rec.removed and signatureOf(field, rec.value) or nil
                local have = found[field] and found[field].sig
                local valid = rec.removed or sig ~= nil
                local done = valid and sig == have
                if valid and not done then
                    local value = nil
                    if sig then value = rec.value end
                    if field == "rating" then
                        done = applyReview(ui, field, value and tonumber(value))
                    elseif field == "note" then
                        done = applyReview(ui, field, value)
                    elseif field == "details" then
                        done = applyDetails(ui, filepath, cleanDetails(value))
                        files_changed = files_changed or done
                    else
                        done = applyCover(filepath, book_id, value)
                        files_changed = files_changed or done
                    end
                    if done then result.applied = result.applied + 1 end
                end
                if done then marker.fields[field] = { sig = sig, ts = rec.updated_at } end
            end
        end
        if result.applied > 0 then
            local Event = require("ui/event")
            local UIManager = require("ui/uimanager")
            if files_changed then
                if ui.doc_settings.getCustomCoverFile then
                    ui.doc_settings:getCustomCoverFile(true)
                    ui.doc_settings:getCustomMetadataFile(true)
                end
                UIManager:broadcastEvent(Event:new("InvalidateMetadataCache", filepath))
                UIManager:broadcastEvent(Event:new("BookMetadataChanged"))
            end
            Logger.info("Applied " .. result.applied .. " rating, review, cover or detail change(s) from other devices")
        end
    end

    if (marker.fields.cover and marker.fields.cover.sig) ~= cover_before then
        require("nimbus_covers").forgetDeviceCover(
            ui.doc_settings:readSetting("partial_md5_checksum") or Hash.partialMD5(filepath))
    end
    saveMarker(ui.doc_settings, marker)
    return result
end

--- Records what a closed book has set, without writing to its sidecar. Removals are left to the
-- next time the book is opened.
-- @return boolean whether there is something new to upload
function BookInfo.publishClosed(filepath, book_id)
    if not safeId(book_id) then return false end
    local DocSettings = require("docsettings")
    local doc_settings = DocSettings:findSidecarFile(filepath) and DocSettings:open(filepath) or nil
    local found = read(filepath, doc_settings)
    if next(found) == nil then return false end

    local marker = doc_settings and markerOf(doc_settings, book_id)
    local state = BookInfo.loadState()
    local own = state.books[book_id] or {}
    local changed = false
    for field, item in pairs(found) do
        local last = marker and marker.fields[field]
        local mine = own[field]
        local published = mine and not mine.removed and signatureOf(field, mine.value) == item.sig
        if not published and (not last or last.sig ~= item.sig) then
            local ts = marker and os.time() or item.since
            if publish(own, book_id, field, item, ts) then changed = true end
        end
    end
    if not changed then return false end
    state.books[book_id] = own
    return Settings.writeLuaTable(BookInfo.statePath(), state) == true
end

--- Goes through the local copies of cloud books a few at a time, then uploads what it found.
function BookInfo.publishExisting(local_books)
    if BookInfo._publishing or not Settings.load().sync_book_info then return end
    local UIManager = require("ui/uimanager")
    local queue = {}
    for _, book in ipairs(local_books or {}) do
        if book.cloud_id and book.local_path then table.insert(queue, book) end
    end
    local index, changed = 1, false
    local function step()
        local reader = package.loaded["apps/reader/readerui"]
        local open_file = reader and reader.instance and reader.instance.document and reader.instance.document.file
        for _ = 1, BOOKS_PER_TICK do
            local book = queue[index]
            if not book then break end
            index = index + 1
            -- The open book's own sync covers it.
            if book.local_path ~= open_file and lfs.attributes(book.local_path, "mode") == "file" then
                local ok, res = pcall(BookInfo.publishClosed, book.local_path, book.cloud_id)
                if not ok then
                    Logger.warn("Could not read details of " .. book.local_path .. ": " .. tostring(res))
                elseif res then
                    changed = true
                end
            end
        end
        if queue[index] then return UIManager:scheduleIn(0.1, step) end
        BookInfo._publishing = false
        -- Also retries an upload that failed earlier.
        if changed or next(BookInfo.ownBooks()) ~= nil then
            local Sync = require("nimbus_sync")
            Sync.runInBackground(function()
                Sync.uploadDeviceBookInfo()
            end, nil, { priority = "idle_bg", task = "upload_bookinfo", dedupe_key = "nimbus:upload_bookinfo" })
        end
    end
    BookInfo._publishing = true
    UIManager:nextTick(step)
end

return BookInfo
