-- Highlight sync between two readers sharing a fake cloud.

local Settings = require("nimbus_settings")
local Annotations = require("nimbus_annotations")
local Sync = require("nimbus_sync")
local Cloud = require("nimbus_cloud")
local Http = require("nimbus_http")

local BOOK = "abcd1234"

describe("highlight sync", function()
    local saved_ui, saved_event
    local patched = {
        { Annotations, "statePath" }, { Cloud, "downloadString" }, { Cloud, "uploadString" },
        { Sync, "loadCachedCatalogMeta" }, { Sync, "saveCachedCatalog" }, { Settings, "load" },
    }
    local orig = {}
    local cloud, device, metas
    -- Where findAllText finds each phrase: a list of page numbers.
    local found

    local function statePath(name) return "tests/tmp/annotations_state_" .. name .. ".lua" end

    before_each(function()
        saved_ui, saved_event = package.loaded["ui/uimanager"], package.loaded["ui/event"]
        package.loaded["ui/uimanager"] = { setDirty = function() end }
        package.loaded["ui/event"] = { new = function(_, name, arg) return { name = name, arg = arg } end }
        for i, p in ipairs(patched) do orig[i] = p[1][p[2]] end
        cloud, device, metas = {}, "A", {}
        found = { searches = 0 }
        os.remove(statePath("A"))
        os.remove(statePath("B"))
        Annotations.statePath = function() return statePath(device) end
        Settings.load = function() return { device_id = device, sync_highlights = true } end
        Sync.loadCachedCatalogMeta = function() return metas[device] or {} end
        Sync.saveCachedCatalog = function(_, _, updates) metas[device] = updates end
        Cloud.downloadString = function(path, cb)
            if cloud[path] then return cb(true, cloud[path]) end
            cb(false, "not_found")
        end
        Cloud.uploadString = function(path, body, _, cb)
            cloud[path] = body
            cb(true)
        end
    end)

    after_each(function()
        for i, p in ipairs(patched) do p[1][p[2]] = orig[i] end
        package.loaded["ui/uimanager"], package.loaded["ui/event"] = saved_ui, saved_event
        os.remove(statePath("A"))
        os.remove(statePath("B"))
    end)

    local TEXTS = { ["/p1.0-/p1.9"] = "first words", ["/p2.0-/p2.9"] = "other words" }

    -- A reader with the book open; `sidecar` survives reopening.
    local function reader(name, sidecar)
        sidecar = sidecar or {}
        sidecar.annotations = sidecar.annotations or {}
        local items = sidecar.annotations
        local ui = {
            rolling = {},
            annotation = {
                annotations = items,
                addItem = function(_, item)
                    table.insert(items, item)
                    return #items
                end,
            },
            doc_settings = {
                readSetting = function(_, k) return sidecar[k] end,
                saveSetting = function(_, k, v) sidecar[k] = v end,
            },
            document = {
                getPageCount = function() return 100 end,
                getPageFromXPointer = function(_, xp) return tonumber(xp:match("^/found(%d+)")) or 10 end,
                isXPointerInDocument = function(_, xp) return xp:match("^/p") ~= nil end,
                getTextFromXPointers = function(_, a, b)
                    return TEXTS[a .. "-" .. b] or (a:match("^/found") and found.text) or nil
                end,
                findAllText = function(_, text)
                    found.searches = found.searches + 1
                    found.text = text
                    local matches = {}
                    for _, page in ipairs(found[text] or {}) do
                        table.insert(matches, { start = "/found" .. page .. ".0", ["end"] = "/found" .. page .. ".9" })
                    end
                    return matches
                end,
            },
            handleEvent = function() end,
        }
        return { name = name, ui = ui, items = items, sidecar = sidecar }
    end

    local function highlight(r, n, text)
        local item = {
            datetime = "2026-01-01 10:00:0" .. n, drawer = "lighten", color = "purple",
            text = text, page = "/p" .. n .. ".0", pos0 = "/p" .. n .. ".0", pos1 = "/p" .. n .. ".9", pageno = n,
        }
        table.insert(r.items, item)
        return item
    end

    -- What opening a book does: record, pull, apply, upload.
    local function sync(r)
        device = r.name
        local shards = {}
        for _, body in pairs(cloud) do table.insert(shards, Http.jsonDecode(body)) end
        local res = Annotations.sync(r.ui, BOOK, shards)
        Sync.uploadDeviceAnnotations()
        return res
    end

    local function uploaded(name)
        local body = cloud["_sync/devices/" .. name .. "/annotations.json"]
        return body and Http.jsonDecode(body).books[BOOK] or {}
    end

    it("uploads highlights and notes with their custom color", function()
        local a = reader("A")
        highlight(a, 1, "first words").note = "a thought"
        sync(a)
        local rec = uploaded("A")[1]
        assert.are.equal("first words", rec.text)
        assert.are.equal("a thought", rec.note)
        assert.are.equal("note", rec.type)
        assert.are.equal("purple", rec.color)
        assert.are.equal("/p1.0", rec.pos0)
        assert.are.equal(0.01, rec.percent)
        assert.is_false(rec.deleted)
    end)

    it("keeps what is synced for each cloud the same book is in", function()
        local OTHER = "efgh5678"
        local a = reader("A")
        highlight(a, 1, "first words")
        device = "A"
        Annotations.sync(a.ui, BOOK, {})
        Annotations.sync(a.ui, OTHER, {})
        local state = Annotations.loadState()
        local function only(book)
            local id, rec = next(state.books[book])
            assert.is_nil(next(state.books[book], id))
            return id, rec
        end
        local first_id = only(BOOK)
        local other_id = only(OTHER)
        assert.is_true(first_id ~= other_id, "each cloud book has its own id for the highlight")

        -- Syncing either again finds nothing new, so the two don't undo each other.
        assert.is_false(Annotations.sync(a.ui, BOOK, {}).changed)
        assert.is_false(Annotations.sync(a.ui, OTHER, {}).changed)

        -- Removing the highlight is recorded in both clouds.
        table.remove(a.items, 1)
        assert.is_true(Annotations.sync(a.ui, BOOK, {}).changed)
        assert.is_true(Annotations.sync(a.ui, OTHER, {}).changed)
        state = Annotations.loadState()
        assert.is_true(state.books[BOOK][first_id].deleted)
        assert.is_true(state.books[OTHER][other_id].deleted)
    end)

    it("copies, edits and deletes across devices", function()
        local a, b = reader("A"), reader("B")
        local item = highlight(a, 1, "first words")
        sync(a)
        assert.are.equal(1, sync(b).added)
        assert.are.equal("first words", b.items[1].text)
        assert.are.equal("purple", b.items[1].color)

        b.items[1].note = "from B"
        b.items[1].datetime_updated = "2026-02-01 10:00:00"
        sync(b)
        assert.are.equal(1, sync(a).updated)
        assert.are.equal("from B", item.note)

        table.remove(a.items, 1)
        sync(a)
        assert.is_true(uploaded("A")[1].deleted)
        assert.are.equal(1, sync(b).removed)
        assert.are.equal(0, #b.items)
        assert.are.equal(0, sync(a).added)
    end)

    it("settles once both devices agree", function()
        local a, b = reader("A"), reader("B")
        highlight(a, 1, "first words")
        sync(a)
        sync(b)
        for _, r in ipairs({ a, b, a }) do
            local res = sync(r)
            assert.is_false(res.changed)
            assert.are.equal(0, res.added + res.updated + res.removed)
        end
        assert.are.equal(0, #uploaded("B"))
    end)

    it("deletes nothing when a book's sidecar is lost", function()
        local a = reader("A")
        highlight(a, 1, "first words")
        sync(a)
        local fresh = reader("A")
        sync(fresh)
        assert.is_false(uploaded("A")[1].deleted)
        assert.are.equal(1, #fresh.items)
    end)

    it("keeps cloud records when the local state file is lost", function()
        local a = reader("A")
        highlight(a, 1, "first words")
        sync(a)
        os.remove(statePath("A"))
        metas = {}
        local fresh = reader("A")
        highlight(fresh, 2, "other words")
        sync(fresh)
        assert.are.equal(2, #uploaded("A"))
    end)

    it("skips highlights that don't match the words in this copy", function()
        local a, b = reader("A"), reader("B")
        highlight(a, 1, "words from another edition")
        sync(a)
        assert.are.equal(0, sync(b).added)
        assert.are.equal(0, #b.items)
        sync(b)
        assert.are.equal(0, #uploaded("B"))
    end)

    it("syncs page bookmarks", function()
        local a, b = reader("A"), reader("B")
        table.insert(a.items, { datetime = "2026-01-01 10:00:00", page = "/p3.0", text = "in Chapter 1", pageno = 3 })
        sync(a)
        assert.are.equal("bookmark", uploaded("A")[1].type)
        assert.are.equal(1, sync(b).added)
        assert.is_nil(b.items[1].drawer)
        assert.is_false(sync(b).changed)
    end)

    it("does not upload when there is nothing of this device's own", function()
        sync(reader("A"))
        assert.is_nil(next(cloud))
    end)

    local function webHighlight(text, percent)
        cloud["_sync/devices/Web/annotations.json"] = Http.jsonEncode({ version = 1, device_id = "Web", books = {
            [BOOK] = { { id = "ann_web", book_id = BOOK, type = "highlight", text = text, percent = percent,
                color = "yellow", created_at = 1000, updated_at = 1000, deleted = false } },
        } })
    end

    -- Web is listed as a device but never syncs here.
    it("places a web app highlight by its words", function()
        local a = reader("A")
        found["a web app passage"] = { 40 }
        webHighlight("a web app passage", 0.4)
        assert.are.equal(1, sync(a).added)
        assert.are.equal("/found40.0", a.items[1].pos0)
        assert.are.equal("lighten", a.items[1].drawer)
        assert.is_false(sync(a).changed)
        assert.are.equal(1, #a.items)
    end)

    it("picks the repeated phrase nearest the saved place", function()
        local a = reader("A")
        found["a repeated passage"] = { 10, 52, 90 }
        webHighlight("a repeated passage", 0.5)
        sync(a)
        assert.are.equal("/found52.0", a.items[1].pos0)
    end)

    it("skips a phrase it can't place, and doesn't search for it again", function()
        local a = reader("A")
        found["a repeated passage"] = { 49, 50 }
        webHighlight("a repeated passage", 0.5)
        assert.are.equal(0, sync(a).added)
        assert.are.equal(0, sync(a).added)
        assert.are.equal(1, found.searches)
    end)

    it("finds a highlight that sits elsewhere in another copy of the book", function()
        local a, b = reader("A"), reader("B")
        highlight(a, 1, "words that moved")
        found["words that moved"] = { 7 }
        sync(a)
        assert.are.equal(1, sync(b).added)
        assert.are.equal("/found7.0", b.items[1].pos0)
        assert.is_false(sync(b).changed)
    end)

    it("carries multi-page PDF highlights through the cloud file", function()
        local a, b = reader("A"), reader("B")
        a.ui.rolling, a.ui.paging = nil, {}
        b.ui.rolling, b.ui.paging = nil, {}
        table.insert(a.items, {
            datetime = "2026-01-01 10:00:00", drawer = "lighten", text = "over two pages", pageno = 2, page = 2,
            pos0 = { page = 2, x = 1, y = 2 }, pos1 = { page = 3, x = 3, y = 4 },
            ext = {
                [2] = { pos0 = { x = 1, y = 2 }, pos1 = { x = 9, y = 9 }, pboxes = { { x = 1 } } },
                [3] = { pos0 = { x = 0, y = 0 }, pos1 = { x = 3, y = 4 }, pboxes = { { x = 5 } } },
            },
        })
        sync(a)
        assert.are.equal(1, sync(b).added)
        assert.are.equal(5, b.items[1].ext[3].pboxes[1].x)
        assert.are.equal(3, b.items[1].pos1.page)
        assert.is_false(sync(b).changed)
    end)

    it("publishes a closed book's highlights without touching its sidecar", function()
        local saved_docsettings, saved_lfs = package.loaded["docsettings"], package.loaded["libs/libkoreader-lfs"]
        local sidecar = reader("A")
        highlight(sidecar, 1, "first words")
        sidecar.sidecar.doc_pages = 100
        local mtime = 5
        package.loaded["docsettings"] = {
            findSidecarFile = function() return "x.sdr/metadata.epub.lua" end,
            open = function()
                return { readSetting = function(_, k) return sidecar.sidecar[k] end }
            end,
        }
        package.loaded["libs/libkoreader-lfs"] = { attributes = function() return mtime end }
        local first = Annotations.publishSidecar("book.epub", BOOK)
        local again = Annotations.publishSidecar("book.epub", BOOK)
        package.loaded["docsettings"], package.loaded["libs/libkoreader-lfs"] = saved_docsettings, saved_lfs

        assert.is_true(first)
        assert.is_false(again)
        assert.is_nil(sidecar.items[1].nimbus_id)
        assert.is_nil(sidecar.sidecar.nimbus_annotations)
        Sync.uploadDeviceAnnotations()
        assert.are.equal("first words", uploaded("A")[1].text)

        -- Opening it later settles on the same record.
        assert.is_true(Annotations.sync(sidecar.ui, BOOK).changed)
        Sync.uploadDeviceAnnotations()
        assert.are.equal(1, #uploaded("A"))
    end)

    it("places a passage that search can't match across formatting", function()
        local a = reader("A")
        -- Positions are offsets into one string; search only matches inside a single run.
        local runs = { "She said it was ", "absolutely never", " going to happen." }
        local all = table.concat(runs)
        local function at(i) return "/found" .. i end
        local function offset(xp) return tonumber(xp:match("^/found(%d+)")) end
        local doc = a.ui.document
        doc.findAllText = function(_, text)
            local start = 0
            for _, run in ipairs(runs) do
                local i = run:find(text, 1, true)
                if i then return { { start = at(start + i - 1), ["end"] = at(start + i - 1 + #text) } } end
                start = start + #run
            end
            return {}
        end
        doc.getTextFromXPointers = function(_, x, y) return all:sub(offset(x) + 1, offset(y)) end
        doc.getPrevVisibleChar = function(_, xp) return offset(xp) > 0 and at(offset(xp) - 1) or nil end
        doc.getNextVisibleChar = function(_, xp) return offset(xp) < #all and at(offset(xp) + 1) or nil end
        doc.getPageFromXPointer = function() return 1 end

        webHighlight("was absolutely never going", 0.4)
        assert.are.equal(1, sync(a).added)
        assert.are.equal("was absolutely never going",
            doc.getTextFromXPointers(doc, a.items[1].pos0, a.items[1].pos1):match("^%s*(.-)%s*$"))
    end)

    it("tries again for highlights an earlier matcher gave up on", function()
        local a = reader("A")
        found["a web app passage"] = { 40 }
        webHighlight("a web app passage", 0.4)
        a.sidecar.nimbus_annotations = { book_id = BOOK, items = {}, unplaced = { ann_web = 1000 } }
        assert.are.equal(1, sync(a).added)
    end)

    it("retries a failed upload on the next sync", function()
        local a = reader("A")
        highlight(a, 1, "first words")
        local upload = Cloud.uploadString
        Cloud.uploadString = function(_, _, _, cb) cb(false, "offline") end
        sync(a)
        Cloud.uploadString = upload
        sync(a)
        assert.are.equal(1, #uploaded("A"))
    end)
end)
