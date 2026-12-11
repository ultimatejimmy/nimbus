--[[--
nimbus_annotations.lua
Highlights, notes and bookmarks between the open KOReader document and annotations.json.

This device publishes only what was made, changed or deleted here, kept in
annotations_state.lua. The book's sidecar remembers what was synced into it, so a
highlight is only treated as deleted when that same sidecar once had it. A wiped or
fresh sidecar therefore deletes nothing anywhere.

Everything here runs in the main process, which is the only writer of the state file.
--]]

local Settings = require("nimbus_settings")
local Hash = require("nimbus_hash")
local Merge = require("nimbus_merge")
local Logger = require("nimbus_logger")

local Annotations = {}

local SYNCED_KEY = "nimbus_annotations"
local MATCHER_VERSION = 2

function Annotations.statePath()
    return Settings.getAccountDir() .. "/annotations_state.lua"
end

--- This device's own records: { books = { [book_id] = { [id] = record } } }
function Annotations.loadState()
    local st = Settings.readLuaTable(Annotations.statePath()) or {}
    st.books = st.books or {}
    return st
end

--- This device's records in the annotations.json layout: { [book_id] = record[] }
function Annotations.ownBooks()
    local books = {}
    for book_id, by_id in pairs(Annotations.loadState().books) do
        local list = {}
        for _, rec in pairs(by_id) do
            table.insert(list, rec)
        end
        table.sort(list, function(a, b) return a.id < b.id end)
        if #list > 0 then books[book_id] = list end
    end
    return books
end

local function str(v)
    if type(v) == "string" and v ~= "" then return v end
    return nil
end

-- KOReader stores local time as "YYYY-MM-DD HH:MM:SS".
local function toEpoch(datetime)
    local y, mo, d, h, mi, s = tostring(datetime or ""):match("^(%d+)-(%d+)-(%d+) (%d+):(%d+):(%d+)")
    if not y then return 0 end
    return os.time({ year = tonumber(y), month = tonumber(mo), day = tonumber(d),
        hour = tonumber(h), min = tonumber(mi), sec = tonumber(s) })
end

local function toDatetime(epoch)
    return os.date("%Y-%m-%d %H:%M:%S", tonumber(epoch) or os.time())
end

-- A position as text: the xpointer, or the PDF page and point.
local function posKey(pos, page)
    if type(pos) == "string" then return pos end
    if type(pos) == "table" then
        return string.format("%s:%.1f:%.1f", tostring(pos.page or page), tonumber(pos.x) or 0, tonumber(pos.y) or 0)
    end
    return tostring(pos or page or "")
end

local function signature(start_key, end_key, text, note, color, drawer)
    return Hash.sha256String(table.concat({
        start_key or "", end_key or "", text or "", note or "", color or "", drawer or "",
    }, "\31"))
end

local function itemSignature(item)
    return signature(posKey(item.pos0 or item.page, item.page), item.pos1 and posKey(item.pos1, item.page) or "",
        -- A bookmark's text is generated from the chapter, in this device's language.
        item.drawer and str(item.text) or "", str(item.note), str(item.color), str(item.drawer))
end

local function recordSignature(rec)
    local pdf = type(rec.pdf) == "table" and rec.pdf or nil
    local start_key, end_key
    if pdf then
        start_key = posKey(pdf.pos0 or pdf.page, pdf.page)
        end_key = pdf.pos1 and posKey(pdf.pos1, pdf.page) or ""
    else
        start_key, end_key = str(rec.pos0) or "", str(rec.pos1) or ""
    end
    local is_bookmark = rec.type == "bookmark"
    return signature(start_key, end_key, not is_bookmark and str(rec.text) or "",
        str(rec.note), str(rec.color), str(rec.drawer))
end

-- A multi-page PDF highlight keeps per-page boxes keyed by page number, which JSON can't hold,
-- so they travel as a list.
local function packExt(ext)
    local list = {}
    for page, part in pairs(ext) do
        table.insert(list, { page = page, pos0 = part.pos0, pos1 = part.pos1, pboxes = part.pboxes })
    end
    table.sort(list, function(a, b) return a.page < b.page end)
    return list
end

local function unpackExt(list, page_count)
    local ext = {}
    for _, part in ipairs(list) do
        if type(part) ~= "table" or type(part.page) ~= "number" or part.page > page_count then return nil end
        ext[part.page] = { pos0 = part.pos0, pos1 = part.pos1, pboxes = part.pboxes }
    end
    return ext
end

local function buildRecord(ui, item, book_id, id)
    local total = ui.document.getPageCount and ui.document:getPageCount()
    local pageno = tonumber(item.pageno)
    local rec = {
        id = id,
        book_id = book_id,
        type = (not item.drawer and "bookmark") or (str(item.note) and "note") or "highlight",
        chapter = str(item.chapter),
        page = pageno,
        percent = (pageno and total and total > 0) and math.min(1, pageno / total) or nil,
        text = str(item.text) or "",
        note = str(item.note),
        color = str(item.color),
        drawer = str(item.drawer),
        text_edited = item.text_edited and true or nil,
        created_at = toEpoch(item.datetime),
        deleted = false,
    }
    if ui.paging then
        rec.pdf = { page = item.page, pos0 = item.pos0, pos1 = item.pos1, pboxes = item.pboxes,
            ext = item.ext and packExt(item.ext) }
    else
        rec.pos0 = str(item.pos0) or str(item.page)
        rec.pos1 = str(item.pos1)
    end
    return rec
end

-- A book can be in several clouds, each knowing it under its own id. An item keeps one id for
-- each: nimbus_ids = { [book_id] = id }. The id older versions kept in nimbus_id belongs to the
-- book the sidecar was synced for.
local function idOf(item, book_id, legacy_book_id)
    local ids = item.nimbus_ids
    if ids and ids[book_id] then return ids[book_id] end
    if item.nimbus_id and legacy_book_id == book_id then return item.nimbus_id end
    return nil
end

local function setId(item, book_id, id)
    item.nimbus_ids = item.nimbus_ids or {}
    item.nimbus_ids[book_id] = id
end

-- What has been synced for one cloud book. The first one is kept where older versions kept it;
-- others go in `also`, by book id.
local function readSaved(ds, book_id)
    local root = ds:readSetting(SYNCED_KEY)
    if type(root) ~= "table" then return nil, nil end
    if root.book_id == book_id then return root, root end
    return root.also and root.also[book_id] or nil, root
end

local function writeSaved(ds, saved, root)
    if type(root) ~= "table" or root.book_id == saved.book_id then
        if type(root) == "table" and root ~= saved then saved.also = root.also end
        return ds:saveSetting(SYNCED_KEY, saved)
    end
    root.also = root.also or {}
    root.also[saved.book_id] = saved
    return ds:saveSetting(SYNCED_KEY, root)
end

-- Records what was added, edited or removed in this document since the last sync.
local function collect(ui, book_id, own, synced, legacy_book_id)
    local changed = false
    local seen = {}
    for _, item in ipairs(ui.annotation.annotations) do
        local id = idOf(item, book_id, legacy_book_id)
        if not id or seen[id] then
            local anchor = posKey(item.pos0 or item.page, item.page)
            id = Hash.annotationId(book_id, item.drawer and item.text or "", anchor)
            if seen[id] then
                id = Hash.annotationId(book_id, item.text, anchor .. "|" .. posKey(item.pos1, item.page))
            end
            setId(item, book_id, id)
        end
        seen[id] = true
        local sig = itemSignature(item)
        local last = synced[id]
        if not last or last.sig ~= sig then
            local rec = buildRecord(ui, item, book_id, id)
            local ts = toEpoch(item.datetime_updated or item.datetime)
            if last and ts <= last.ts then ts = math.max(os.time(), last.ts + 1) end
            rec.updated_at = ts
            own[id] = rec
            synced[id] = { sig = sig, ts = ts, created = rec.created_at, type = rec.type, text = rec.text }
            changed = true
        end
    end
    for id, last in pairs(synced) do
        if not seen[id] then
            own[id] = {
                id = id,
                book_id = book_id,
                type = last.type or "highlight",
                text = last.text or "",
                created_at = last.created or 0,
                updated_at = math.max(os.time(), last.ts + 1),
                deleted = true,
            }
            synced[id] = nil
            changed = true
        end
    end
    return changed
end

-- Without whitespace, non-breaking spaces and soft hyphens, which readers disagree about.
local function squash(text)
    return (tostring(text or ""):gsub("\194\173", ""):gsub("\194\160", ""):gsub("%s+", ""))
end

-- Shorter passages must appear exactly once; shorter than the minimum are never searched for.
local MIN_SEARCH_LENGTH = 3
local SHORT_LENGTH = 8
local MAX_MATCHES = 50
local MAX_ANCHORS = 5
local MAX_ANCHOR_MATCHES = 200
local MAX_SEARCHES_PER_SYNC = 20

-- Moves `pos` one character at a time until the text it bounds is as long as `length`, giving up
-- as soon as that text stops agreeing with what is expected.
local function grow(doc, pos, step, read, length, agrees)
    local text = read(pos)
    local limit = length * 2 + 50
    while #text < length and limit > 0 do
        local moved = step(doc, pos)
        if not moved or moved == pos then return end
        pos, text, limit = moved, read(moved), limit - 1
        if not agrees(text) then return end
    end
    if agrees(text) then return pos end
end

-- KOReader's search stops at italics, drop caps and paragraph breaks. So find one word of the
-- passage and widen each hit a character at a time until it covers the whole passage.
local function matchAround(doc, text, wanted)
    if not (doc.getPrevVisibleChar and doc.getNextVisibleChar) then return {} end
    local words, before = {}, 0
    for word in text:gsub("\194\160", " "):gmatch("%S+") do
        local length = #squash(word)
        if length >= 4 then
            table.insert(words, { word = word, before = before, length = length })
        end
        before = before + #squash(word)
    end
    table.sort(words, function(x, y)
        if x.length ~= y.length then return x.length > y.length end
        return x.before < y.before
    end)

    for n = 1, math.min(MAX_ANCHORS, #words) do
        local anchor = words[n]
        local hits = doc:findAllText(anchor.word, false, 0, MAX_ANCHOR_MATCHES, false)
        local found = {}
        if type(hits) == "table" and #hits < MAX_ANCHOR_MATCHES then
            -- The passage up to and including this word.
            local head = wanted:sub(1, anchor.before + anchor.length)
            for _, hit in ipairs(hits) do
                local finish = hit["end"]
                local pos0 = grow(doc, hit.start, doc.getPrevVisibleChar,
                    function(p) return squash(doc:getTextFromXPointers(p, finish)) end, #head,
                    function(t) return head:sub(-#t) == t end)
                local pos1 = pos0 and grow(doc, finish, doc.getNextVisibleChar,
                    function(p) return squash(doc:getTextFromXPointers(pos0, p)) end, #wanted,
                    function(t) return wanted:sub(1, #t) == t end)
                if pos1 then table.insert(found, { start = pos0, ["end"] = pos1 }) end
            end
        end
        -- A word split by formatting is not found, so try the next one.
        if #found > 0 then return found end
    end
    return {}
end

-- Finds a highlight's words in an EPUB when its position is missing (web app) or doesn't fit this
-- copy. Returns nothing unless one match is clearly the right one.
local function locate(ui, rec)
    local doc = ui.document
    local text = str(rec.text)
    if not text or not doc.findAllText then return end
    local wanted = squash(text)
    if #wanted < MIN_SEARCH_LENGTH then return end
    local matches = doc:findAllText(text, false, 0, MAX_MATCHES, false)
    if type(matches) ~= "table" or #matches == 0 then
        matches = matchAround(doc, text, wanted)
    end
    if #matches == 0 or #matches >= MAX_MATCHES then return end
    local best = matches[1]
    if #matches > 1 then
        local percent, total = tonumber(rec.percent), doc:getPageCount()
        if #wanted < SHORT_LENGTH or not percent or not total or total <= 0 then return end
        local best_distance, next_distance = math.huge, math.huge
        for _, match in ipairs(matches) do
            local distance = math.abs(doc:getPageFromXPointer(match.start) / total - percent)
            if distance < best_distance then
                best, best_distance, next_distance = match, distance, best_distance
            elseif distance < next_distance then
                next_distance = distance
            end
        end
        if best_distance > 0.1 or next_distance - best_distance < 0.02 then return end
    end
    local pos0, pos1 = best.start, best["end"]
    if pos0 and pos1 and squash(doc:getTextFromXPointers(pos0, pos1)) == wanted then
        return pos0, pos1
    end
end

-- Whether the record's own xpointers point at its words in this copy of the book.
local function fits(doc, pos0, pos1, item)
    if not pos0 or pos0:sub(1, 1) ~= "/" or not pos1 then return false end
    if not doc:isXPointerInDocument(pos0) or not doc:isXPointerInDocument(pos1) then return false end
    -- Another edition can accept the xpointer but hold different words there.
    return item.text_edited or not doc.getTextFromXPointers
        or squash(doc:getTextFromXPointers(pos0, pos1)) == squash(item.text)
end

-- Turns another device's record into a KOReader annotation, if it fits this document.
local function toItem(ui, rec, book_id)
    local doc = ui.document
    local item = {
        datetime = toDatetime(rec.created_at),
        datetime_updated = (tonumber(rec.updated_at) or 0) > (tonumber(rec.created_at) or 0)
            and toDatetime(rec.updated_at) or nil,
        chapter = str(rec.chapter),
        text = str(rec.text),
        note = str(rec.note),
        color = str(rec.color),
        drawer = str(rec.drawer),
        text_edited = rec.text_edited == true or nil,
        nimbus_ids = { [book_id] = rec.id },
    }
    local is_bookmark = rec.type == "bookmark"
    if not is_bookmark then item.drawer = item.drawer or "lighten" end
    if ui.paging then
        local pdf = type(rec.pdf) == "table" and rec.pdf
        if not pdf or type(pdf.page) ~= "number" or pdf.page > doc:getPageCount() then return nil end
        if type(pdf.ext) == "table" then
            item.ext = unpackExt(pdf.ext, doc:getPageCount())
            if not item.ext then return nil end
        end
        item.page = pdf.page
        if not is_bookmark then
            -- A multi-page highlight has its boxes in `ext` only.
            if type(pdf.pos0) ~= "table" or type(pdf.pos1) ~= "table"
                or (not item.ext and type(pdf.pboxes) ~= "table") then
                return nil
            end
            item.pos0, item.pos1, item.pboxes = pdf.pos0, pdf.pos1, pdf.pboxes
        end
    else
        local pos0, pos1 = str(rec.pos0), str(rec.pos1)
        if is_bookmark then
            if not pos0 or pos0:sub(1, 1) ~= "/" or not doc:isXPointerInDocument(pos0) then return nil end
        elseif not fits(doc, pos0, pos1, item) then
            pos0, pos1 = locate(ui, rec)
            if not pos0 then return nil end
        end
        item.page = pos0
        if not is_bookmark then
            item.pos0, item.pos1 = pos0, pos1
        end
    end
    return item
end

-- The same passage highlighted here under another id, e.g. found by its text.
local function alreadyThere(ui, new)
    for _, item in ipairs(ui.annotation.annotations) do
        if new.drawer and item.drawer and not ui.paging and item.pos0 == new.pos0 and item.pos1 == new.pos1 then
            return true
        end
    end
    return false
end

local function findItem(ui, id, book_id, legacy_book_id)
    for index, item in ipairs(ui.annotation.annotations) do
        if idOf(item, book_id, legacy_book_id) == id then return index, item end
    end
end

local function notify(ui, item, index, highlights, notes)
    local Event = require("ui/event")
    ui:handleEvent(Event:new("AnnotationsModified",
        { item, index_modified = index, nb_highlights_added = highlights, nb_notes_added = notes }))
end

local function counts(item, sign)
    if not item.drawer then return nil, nil end
    if str(item.note) then return nil, sign end
    return sign, nil
end

-- Brings the open document in line with the merged records.
local function apply(ui, merged, saved, result, legacy_book_id)
    local book_id = saved.book_id
    local synced = saved.items
    -- Records that couldn't be placed, so the book isn't searched for them on every open.
    -- A change to how they are matched starts the list again.
    if saved.matcher ~= MATCHER_VERSION then
        saved.matcher, saved.unplaced = MATCHER_VERSION, {}
    end
    local searches = 0
    for _, rec in ipairs(merged) do
        local index, item = findItem(ui, rec.id, book_id, legacy_book_id)
        local ts = tonumber(rec.updated_at) or 0
        local last = synced[rec.id]
        if rec.deleted then
            if item and (not last or ts >= last.ts) then
                table.remove(ui.annotation.annotations, index)
                synced[rec.id] = nil
                notify(ui, item, -index, counts(item, -1))
                result.removed = result.removed + 1
            end
        elseif item then
            if last and ts > last.ts and recordSignature(rec) ~= last.sig then
                local new = toItem(ui, rec, book_id)
                if new then
                    for _, key in ipairs({ "text", "note", "color", "drawer", "text_edited", "datetime_updated",
                        "page", "pos0", "pos1", "pboxes" }) do
                        if key ~= "text" or new.drawer then item[key] = new[key] end
                    end
                    if not ui.paging then
                        item.pageno = ui.document:getPageFromXPointer(item.page)
                    end
                    synced[rec.id] = { sig = itemSignature(item), ts = ts, created = last.created,
                        type = rec.type, text = item.text or "" }
                    notify(ui, item, index)
                    result.updated = result.updated + 1
                end
            end
        elseif saved.unplaced[rec.id] ~= ts and searches < MAX_SEARCHES_PER_SYNC then
            if not ui.paging and rec.type ~= "bookmark" and not str(rec.pos0) then searches = searches + 1 end
            local new = toItem(ui, rec, book_id)
            if new and alreadyThere(ui, new) then new = nil end
            if not new then
                saved.unplaced[rec.id] = ts
            else
                local new_index = ui.annotation:addItem(new)
                synced[rec.id] = { sig = itemSignature(new), ts = ts, created = tonumber(rec.created_at) or 0,
                    type = rec.type, text = new.text or "" }
                notify(ui, new, new_index, counts(new, 1))
                result.added = result.added + 1
            end
        end
    end
end

--- Syncs the open document's annotations.
-- @param shards other devices' annotations.json, or nil to only record local changes
-- @return table { changed, added, updated, removed }, where changed means there is something to upload
function Annotations.sync(ui, book_id, shards)
    local result = { changed = false, added = 0, updated = 0, removed = 0 }
    if not (book_id and ui and ui.document and ui.doc_settings and ui.annotation and ui.annotation.annotations) then
        return result
    end
    local saved, root = readSaved(ui.doc_settings, book_id)
    local legacy_book_id = type(root) == "table" and root.book_id or nil
    -- Not synced to this cloud book before: ids from another one don't carry over.
    saved = saved or { book_id = book_id, items = {} }

    local state = Annotations.loadState()
    local own = state.books[book_id] or {}
    result.changed = collect(ui, book_id, own, saved.items, legacy_book_id)
    if next(own) ~= nil then state.books[book_id] = own end
    -- The records must be on disk before the sidecar counts them as synced.
    if result.changed and not Settings.writeLuaTable(Annotations.statePath(), state) then
        Logger.warn("Could not save " .. Annotations.statePath())
        return result
    end

    if shards then
        local mine = {}
        for _, rec in pairs(own) do table.insert(mine, rec) end
        local all = { { device_id = Settings.load().device_id, books = { [book_id] = mine } } }
        for _, shard in ipairs(shards) do table.insert(all, shard) end
        local merged = Merge.mergeAnnotations(all)[book_id]
        if merged then
            apply(ui, merged.all, saved, result, legacy_book_id)
        end
        if result.added + result.updated + result.removed > 0 then
            if ui.view and ui.view.resetHighlightBoxesCache then ui.view:resetHighlightBoxesCache() end
            require("ui/uimanager"):setDirty(ui.dialog, "ui")
            Logger.info(string.format("Highlights from other devices: %d added, %d updated, %d removed",
                result.added, result.updated, result.removed))
        end
    end

    writeSaved(ui.doc_settings, saved, root)
    return result
end

local BOOKS_PER_TICK = 5

--- Records the highlights of one closed book from its sidecar. Nothing is written to the sidecar:
-- rewriting it would change its time, which stands in for when the book was last read. A book whose
-- sidecar has already been synced is left to the open and close sync.
-- @return boolean whether there is something new to upload
function Annotations.publishSidecar(filepath, book_id)
    local DocSettings = require("docsettings")
    local lfs = require("libs/libkoreader-lfs")
    local sidecar = DocSettings:findSidecarFile(filepath)
    if not sidecar then return false end
    local mtime = lfs.attributes(sidecar, "modification")
    local state = Annotations.loadState()
    state.scanned = state.scanned or {}
    local key = book_id .. "|" .. tostring(mtime)
    if state.scanned[filepath] == key then return false end

    local ds = DocSettings:open(filepath)
    local items = ds:readSetting("annotations")
    local changed = false
    if type(items) == "table" and #items > 0 and not ds:readSetting(SYNCED_KEY) then
        local pages = tonumber(ds:readSetting("doc_pages"))
        local copies = {}
        for _, item in ipairs(items) do
            local copy = {}
            for k, v in pairs(item) do copy[k] = v end
            table.insert(copies, copy)
        end
        local ui = {
            paging = type(items[1].page) == "number" or nil,
            annotation = { annotations = copies },
            document = { getPageCount = function() return pages end },
        }
        local records = {}
        collect(ui, book_id, records, {})
        local own = state.books[book_id] or {}
        for id, rec in pairs(records) do
            if not own[id] or rec.updated_at > own[id].updated_at then
                own[id] = rec
                changed = true
            end
        end
        if changed then state.books[book_id] = own end
    end
    state.scanned[filepath] = key
    if not Settings.writeLuaTable(Annotations.statePath(), state) then return false end
    return changed
end

--- Goes through the local copies of cloud books a few at a time, then uploads what it found.
function Annotations.publishExisting(local_books)
    if Annotations._publishing or not Settings.load().sync_highlights then return end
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
            -- The open book's sidecar is out of date; its own sync covers it.
            if book.local_path ~= open_file then
                local ok, res = pcall(Annotations.publishSidecar, book.local_path, book.cloud_id)
                if not ok then
                    Logger.warn("Could not read highlights of " .. book.local_path .. ": " .. tostring(res))
                elseif res then
                    changed = true
                end
            end
        end
        if queue[index] then return UIManager:scheduleIn(0.1, step) end
        Annotations._publishing = false
        if changed then
            local Sync = require("nimbus_sync")
            Sync.runInBackground(function()
                Sync.uploadDeviceAnnotations()
            end, nil, { priority = "idle_bg", task = "upload_highlights", dedupe_key = "nimbus:upload_highlights" })
        end
    end
    Annotations._publishing = true
    UIManager:nextTick(step)
end

return Annotations
