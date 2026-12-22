-- X-Ray data shared with the web reader.

local Settings = require("nimbus_settings")
local Cloud = require("nimbus_cloud")
local Http = require("nimbus_http")
local XRay = require("nimbus_xray")

local DIR = "tests/tmp"
local STATE = DIR .. "/xray_state.lua"
local CACHE = DIR .. "/xray_cache.lua"

describe("X-Ray sharing", function()
    local patched = { { XRay, "statePath" }, { Settings, "load" }, { Cloud, "uploadString" } }
    local orig, saved_ds, saved_lfs, uploads, online, attrs = {}, nil, nil, nil, nil, nil

    local function write(body, modification)
        local f = assert(io.open(CACHE, "wb"))
        f:write(body)
        f:close()
        attrs[CACHE] = { mode = "file", size = #body, modification = modification }
    end

    before_each(function()
        for i, p in ipairs(patched) do orig[i] = p[1][p[2]] end
        saved_ds, saved_lfs = package.loaded["docsettings"], package.loaded["libs/libkoreader-lfs"]
        uploads, online, attrs = {}, true, {}
        package.loaded["docsettings"] = { getSidecarDir = function() return DIR end }
        package.loaded["libs/libkoreader-lfs"] = { attributes = function(path) return attrs[path] end }
        os.remove(STATE)
        XRay.statePath = function() return STATE end
        Settings.load = function() return { device_id = "kobo" } end
        Cloud.uploadString = function(path, body, _, cb)
            if online then table.insert(uploads, { path = path, data = Http.jsonDecode(body) }) end
            cb(online, not online and "offline" or nil)
        end
    end)

    after_each(function()
        for i, p in ipairs(patched) do p[1][p[2]] = orig[i] end
        package.loaded["docsettings"], package.loaded["libs/libkoreader-lfs"] = saved_ds, saved_lfs
        os.remove(STATE)
        os.remove(CACHE)
    end)

    local ui = { document = {
        getPageCount = function() return 100 end,
        getToc = function() return { { title = "One", page = 1 }, { title = "Two", page = 51 } } end,
    } }
    local BODY = [[return { characters = {
        [2] = { name = "Tristan", description = "Student.", aliases = {} },
        [1] = { name = "Dowson", aliases = { "Farmer" }, description = "Late.",
            visible_from = { chapter_index = 2, chapter_pct = 0.5, page_hint = 70 },
            states = { [1] = { chapter_index = 2, description = "Early.", evidence = "secret" } },
            user_edits = { [1] = { chapter_index = 2, chapter_pct = 0.9, fields = { role = "Owner" } } } },
    }, terms = {} }]]

    it("uploads entries in order with where they appear", function()
        write(BODY, 10)
        XRay.upload("b1", XRay.prepare(ui, "book.epub"))
        assert.are.equal(1, #uploads)
        assert.are.equal("_sync/devices/kobo/xray/b1.json", uploads[1].path)
        local data = uploads[1].data
        assert.are.equal("Two", data.toc[2].title)
        assert.are.equal(0.5, data.toc[2].percent)
        assert.is_nil(data.terms)
        local dowson, tristan = data.characters[1], data.characters[2]
        assert.are.equal("Dowson", dowson.name)
        assert.are.equal(2, dowson.visible_from.chapter_index)
        assert.are.equal("Early.", dowson.states[1].description)
        assert.is_nil(dowson.states[1].evidence)
        assert.are.equal("Owner", dowson.states[2].role)
        assert.are.equal("Tristan", tristan.name)
        assert.is_nil(tristan.aliases)
    end)

    it("uploads again only after a change, and retries a failed upload", function()
        write(BODY, 10)
        online = false
        XRay.upload("b1", XRay.prepare(ui, "book.epub"))
        assert.are.equal(0, #uploads)
        online = true
        XRay.upload("b1", XRay.prepare(ui, "book.epub"))
        XRay.upload("b1", XRay.prepare(ui, "book.epub"))
        assert.are.equal(1, #uploads)
        write(BODY, 20)
        XRay.upload("b1", XRay.prepare(ui, "book.epub"))
        assert.are.equal(2, #uploads)
    end)

    it("does nothing without X-Ray data or with a damaged file", function()
        assert.is_nil(XRay.prepare(ui, "book.epub"))
        write("return { characters = ", 10)
        XRay.upload("b1", XRay.prepare(ui, "book.epub"))
        write("return { characters = {} }", 11)
        XRay.upload("b1", XRay.prepare(ui, "book.epub"))
        write("os.remove('x') return {}", 12)
        XRay.upload("b1", XRay.prepare(ui, "book.epub"))
        assert.are.equal(0, #uploads)
    end)

    it("applies a correction directly when there are no states", function()
        local out = XRay.build({ terms = { { name = "KSC", definition = "Rocket.",
            user_edits = { { fields = { description = "Space center." } } } } } })
        assert.are.equal("Space center.", out.terms[1].description)
    end)
end)
