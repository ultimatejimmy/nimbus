local helper = require("spec_helper")

local Settings = require("nimbus_settings")
local Merge = require("nimbus_merge")
local BookInfo = require("nimbus_bookinfo")

local root = helper.tmp_dir .. "/bookinfo"
local book = root .. "/dune.epub"

-- A sidecar held in memory.
local function docSettings(data)
    return {
        data = data or {},
        readSetting = function(self, k) return self.data[k] end,
        saveSetting = function(self, k, v) self.data[k] = v end,
    }
end

local function reader(data)
    return { document = { file = book }, doc_settings = docSettings(data), doc_props = {} }
end

local function other(field, rec)
    return { { device_id = "other", books = { a = { [field] = rec } } } }
end

describe("nimbus rating and review sync", function()
    local originals

    before_each(function()
        os.remove(BookInfo.statePath())
        originals = { ds = package.loaded["docsettings"], event = package.loaded["ui/event"],
            ui = package.loaded["ui/uimanager"] }
        package.loaded["docsettings"] = {
            findCustomMetadataFile = function() return nil end,
            findCustomCoverFile = function() return nil end,
        }
        package.loaded["ui/event"] = { new = function(_, name) return name end }
        package.loaded["ui/uimanager"] = { broadcastEvent = function() end }
    end)

    after_each(function()
        package.loaded["docsettings"] = originals.ds
        package.loaded["ui/event"] = originals.event
        package.loaded["ui/uimanager"] = originals.ui
        os.remove(BookInfo.statePath())
    end)

    it("lets the newest record of each field win", function()
        local merged = Merge.mergeBookInfo({
            { device_id = "one", books = { a = { rating = { updated_at = 5, value = 2 }, note = { updated_at = 9, value = "x" } } } },
            { device_id = "two", books = { a = { rating = { updated_at = 8, value = 4 }, note = { updated_at = 3, removed = true } } } },
        })
        assert.are.equal(4, merged.a.rating.value)
        assert.are.equal("x", merged.a.note.value)
    end)

    it("publishes what was set here and applies what is newer elsewhere", function()
        local ui = reader({ summary = { rating = 3, status = "reading" } })
        assert.is_true(BookInfo.sync(ui, "a").changed)
        assert.are.equal(3, BookInfo.ownBooks().a.rating.value)
        local result = BookInfo.sync(ui, "a", other("rating", { updated_at = os.time() + 10, value = 5 }))
        assert.are.equal(1, result.applied)
        assert.are.equal(5, ui.doc_settings.data.summary.rating)
        assert.are.equal("reading", ui.doc_settings.data.summary.status)
        -- Applying it must not republish it as this device's own change.
        assert.is_false(BookInfo.sync(ui, "a").changed)
    end)

    it("forgets the library's picture of a book when its cover changes", function()
        local Covers = require("nimbus_covers")
        local path = Covers.getCoverFilePath({ cover_key = "file_abc123" })
        local function keep() local f = assert(io.open(path, "wb")); f:write("old"); f:close() end
        local function kept() local f = io.open(path, "rb"); if f then f:close() end return f ~= nil end
        local ui = reader({ partial_md5_checksum = "abc123" })
        keep()
        BookInfo.sync(ui, "a", other("rating", { updated_at = 60, value = 5 }))
        assert.is_true(kept())

        local cover = root .. "/cover.jpg"
        os.execute("mkdir -p " .. root)
        local f = assert(io.open(cover, "wb")); f:write("a new cover"); f:close()
        package.loaded["docsettings"].findCustomCoverFile = function() return cover end
        BookInfo.sync(ui, "a")
        assert.is_false(kept())

        keep()
        BookInfo.sync(ui, "a")
        assert.is_true(kept())
        os.remove(path)
        os.remove(cover)
    end)

    it("does not let what was there before the first sync override a later choice", function()
        local ui = reader({ summary = { rating = 2, modified = "2020-01-01" } })
        BookInfo.sync(ui, "a", other("rating", { updated_at = os.time() - 100, value = 4 }))
        assert.are.equal(4, ui.doc_settings.data.summary.rating)
    end)

    it("counts a removal only when this sidecar had the value", function()
        local ui = reader({ summary = { note = "Loved it" } })
        BookInfo.sync(ui, "a")
        ui.doc_settings.data.summary.note = nil
        assert.is_true(BookInfo.sync(ui, "a").changed)
        assert.is_true(BookInfo.ownBooks().a.note.removed)

        -- A wiped sidecar removes nothing and gets the value back.
        os.remove(BookInfo.statePath())
        local fresh = reader({})
        assert.is_false(BookInfo.sync(fresh, "a", other("note", { updated_at = 50, value = "Loved it" })).changed)
        assert.are.equal("Loved it", fresh.doc_settings.data.summary.note)
    end)

    it("ignores values it does not accept", function()
        local ui = reader({})
        local result = BookInfo.sync(ui, "a", other("rating", { updated_at = 50, value = 99 }))
        assert.are.equal(0, result.applied)
        assert.is_nil(ui.doc_settings.data.summary)
        assert.are.equal(0, BookInfo.sync(ui, "a", other("cover", { updated_at = 50, value = { ext = "lua", sha256 = "ab" } })).applied)
    end)
end)
