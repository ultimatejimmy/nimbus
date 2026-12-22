-- Runs main.lua's open/close sync against a fake KOSync server.

local Settings = require("nimbus_settings")
local Sync = require("nimbus_sync")
local Cloud = require("nimbus_cloud")
local Http = require("nimbus_http")
local Matcher = require("nimbus_matcher")

local DAY = 86400
local BOOK = "tests/tmp/reading_sync.epub"

describe("reading position sync", function()
    local stubbed = {
        "ui/widget/container/widgetcontainer", "ui/uimanager", "dispatcher", "ui/event",
        "nimbus_ui_library", "nimbus_ui_widgets", "nimbus_progress",
    }
    local saved = {}
    for _, name in ipairs(stubbed) do saved[name] = package.loaded[name] end

    package.loaded["ui/widget/container/widgetcontainer"] = { extend = function(_, t) return t end }
    package.loaded["ui/uimanager"] = { scheduleIn = function(_, _, fn) fn() end, nextTick = function(_, fn) fn() end }
    package.loaded["dispatcher"] = {}
    package.loaded["ui/event"] = { new = function(_, name, arg) return { name = name, arg = arg } end }
    package.loaded["nimbus_ui_library"] = {}
    package.loaded["nimbus_ui_widgets"] = {
        showConfirmDialog = function() error("reading sync must not prompt") end,
        showToast = function() end,
    }
    package.loaded["nimbus_progress"] = {}
    local Nimbus = assert(loadfile("nimbus.koplugin/main.lua"))()
    for _, name in ipairs(stubbed) do package.loaded[name] = saved[name] end

    local wf = assert(io.open(BOOK, "wb"))
    wf:write("reading-sync-bytes")
    wf:close()

    local server, pushes, pull_code

    -- A reader with a book open at `xpointer`; `settings` stands in for the book's sidecar.
    local function openReader(settings, xpointer)
        local reader = { xpointer = xpointer }
        local ds = {
            readSetting = function(_, k) return settings[k] end,
            saveSetting = function(_, k, v) settings[k] = v end,
        }
        local plugin = setmetatable({ _last_sync_ts = 0 }, { __index = Nimbus })
        plugin.ui = {
            doc_settings = ds,
            doc_props = { title = "Sample" },
            document = {
                file = BOOK,
                getXPointer = function() return reader.xpointer end,
                getCurrentPage = function() return 1 end,
                getPageCount = function() return 100 end,
            },
            rolling = {},
            link = { addCurrentLocationToStack = function() reader.back_to = reader.xpointer end },
            handleEvent = function(_, ev)
                if ev.name == "GotoXPointer" then reader.xpointer = ev.arg end
                if ev.name == "GotoPercent" then reader.xpointer = "/p" .. math.floor(ev.arg + 0.5) end
            end,
        }
        reader.plugin = plugin
        reader.close = function()
            if plugin.onSaveSettings then plugin:onSaveSettings() end
            plugin:onCloseDocument()
        end
        return reader
    end

    -- The book's sidecar as left by an earlier session that ended `age` seconds ago.
    local function readEarlier(xpointer, percent, age)
        local settings = { percent_finished = percent }
        local real_time = os.time
        os.time = function(t) if t then return real_time(t) end return real_time() - age end
        local reader = openReader(settings, "/start")
        reader.plugin:onReaderReady()
        reader.xpointer = xpointer
        reader.close()
        os.time = real_time
        pushes = {}
        return settings
    end

    local function serverHas(xpointer, percent, age, device)
        server = { progress = xpointer, percentage = percent, device_id = device or "XTEink", timestamp = os.time() - age }
    end

    local function noop() end
    local patched = {
        { Http, "request" }, { Cloud, "isConfigured" }, { Matcher, "resolve" },
        { Sync, "runInBackground" }, { Sync, "loadCatalog" }, { Sync, "fetchAllDeviceShards" },
        { Sync, "saveCachedCatalog" }, { Sync, "saveLocalState" }, { Sync, "loadLocalState" },
        { Sync, "uploadDeviceProgress" },
    }
    local orig = {}
    before_each(function()
        for i, p in ipairs(patched) do orig[i] = p[1][p[2]] end
        Cloud.isConfigured = function() return false end
        Sync.runInBackground = function(work, done)
            local res = work()
            if done then done(true, res) end
        end
        pushes, server, pull_code = {}, nil, 200
        Http.request = function(req)
            if req.method == "GET" then
                return 1, pull_code, {}, tostring(pull_code), Http.jsonEncode(server or {})
            end
            table.insert(pushes, Http.jsonDecode(req.body))
            return 1, 200, {}, "200 OK", "{}"
        end
        Settings.clearCache()
        Settings.save({
            kosync_enabled = true, kosync_user_configured = true,
            kosync_server = "https://kosync.example", kosync_username = "u", kosync_userkey = "k",
            device_id = "ThisReader", auto_sync_open = true, auto_sync_close = true,
            sync_stats = false,
        })
    end)
    after_each(function()
        for i, p in ipairs(patched) do p[1][p[2]] = orig[i] end
        Settings.clearCache()
        os.remove("tests/tmp/settings/nimbus/settings.lua")
    end)

    it("jumps to a newer position from another device and leaves it on the server", function()
        local settings = readEarlier("/p20", 0.20, 2 * DAY)
        serverHas("/p60", 0.60, DAY)
        local reader = openReader(settings, "/p20")
        reader.plugin:onReaderReady()
        assert.are.equal("/p60", reader.xpointer)
        assert.are.equal("/p20", reader.back_to, "no way back")
        assert.are.equal(0, #pushes, "overwrote the other device")
        reader.close()
        assert.are.equal("/p60", pushes[1].progress)
    end)

    it("pushes the page read here after jumping", function()
        local settings = readEarlier("/p20", 0.20, 2 * DAY)
        serverHas("/p60", 0.60, DAY)
        local reader = openReader(settings, "/p20")
        reader.plugin:onReaderReady()
        reader.xpointer = "/p61"
        reader.close()
        assert.are.equal(1, #pushes)
        assert.are.equal("/p61", pushes[1].progress)
    end)

    it("jumps to a position that is further along, even if it is older", function()
        local settings = readEarlier("/p20", 0.20, DAY)
        serverHas("/p60", 0.60, 2 * DAY)
        local reader = openReader(settings, "/p20")
        reader.plugin:onReaderReady()
        assert.are.equal("/p60", reader.xpointer)
        assert.are.equal(0, #pushes)
    end)

    it("goes back to a newer position that is behind", function()
        local settings = readEarlier("/p60", 0.60, 2 * DAY)
        serverHas("/p20", 0.20, DAY)
        local reader = openReader(settings, "/p60")
        reader.plugin:onReaderReady()
        assert.are.equal("/p20", reader.xpointer)
        assert.are.equal(0, #pushes)
    end)

    it("ignores a position that is older and behind, and updates the server", function()
        local settings = readEarlier("/p60", 0.60, DAY)
        serverHas("/p20", 0.20, 2 * DAY)
        local reader = openReader(settings, "/p60")
        reader.plugin:onReaderReady()
        assert.are.equal("/p60", reader.xpointer)
        assert.are.equal("/p60", pushes[1].progress)
    end)

    it("does nothing when the server already has this position", function()
        local settings = readEarlier("/p20", 0.20, 2 * DAY)
        serverHas("/p20", 0.20, DAY)
        local reader = openReader(settings, "/p20")
        reader.plugin:onReaderReady()
        assert.are.equal("/p20", reader.xpointer)
        assert.are.equal(0, #pushes)
    end)

    local function cloudHas(percent, xpointer, age)
        Cloud.isConfigured = function() return true end
        Sync.loadCatalog = function(cb) cb(true, { books = {} }) end
        Matcher.resolve = function() return "b1" end
        Sync.fetchAllDeviceShards = function(_, cb)
            cb(true, { { device_id = "OtherKOReader", books = { b1 = {
                percent = percent, xpointer = xpointer, updated_at = os.time() - age,
            } } } })
        end
        Sync.saveCachedCatalog, Sync.saveLocalState, Sync.uploadDeviceProgress = noop, noop, noop
        Sync.loadLocalState = function() return { progress = {} } end
    end

    it("takes the most recent when Nimbus Cloud and KOSync both qualify", function()
        local settings = readEarlier("/p30", 0.30, 3 * DAY)
        cloudHas(0.80, "/p80", 2 * DAY)
        serverHas("/p50", 0.50, DAY)
        local reader = openReader(settings, "/p30")
        reader.plugin:onReaderReady()
        assert.are.equal("/p50", reader.xpointer)
    end)

    it("does not go back for a record that has no saved position", function()
        local settings = readEarlier("/p60", 0.60, 2 * DAY)
        cloudHas(0.20, nil, DAY)
        local reader = openReader(settings, "/p60")
        reader.plugin:onReaderReady()
        assert.are.equal("/p60", reader.xpointer)
    end)

    local function webHas(percent, age)
        cloudHas(percent, nil, age)
        local fetch = Sync.fetchAllDeviceShards
        Sync.fetchAllDeviceShards = function(name, cb)
            fetch(name, function(ok, shards)
                shards[1].device_id = "Web-Browser_1"
                shards[1].books.b1.cfi = "epubcfi(/6/4!/4/2:0)"
                cb(ok, shards)
            end)
        end
        local cfg = Settings.load()
        cfg.kosync_enabled = false
        Settings.save(cfg)
    end

    it("goes back to a newer web reader position", function()
        local settings = readEarlier("/p60", 0.60, 2 * DAY)
        webHas(0.20, DAY)
        local reader = openReader(settings, "/p60")
        reader.plugin:onReaderReady()
        assert.are.equal("/p20", reader.xpointer)
    end)

    it("picks up the web reader's position when a book left open wakes", function()
        local settings = readEarlier("/p20", 0.20, 2 * DAY)
        local reader = openReader(settings, "/p20")
        reader.plugin:onReaderReady()
        webHas(0.60, DAY)
        reader.plugin._last_sync_ts = 0
        reader.plugin:onResume()
        assert.are.equal("/p60", reader.xpointer)
    end)

    it("only sends what was read when the device goes to sleep", function()
        local settings = readEarlier("/p20", 0.20, 2 * DAY)
        local reader = openReader(settings, "/p20")
        reader.plugin:onReaderReady()
        cloudHas(0.60, "/p60", DAY)
        serverHas("/p60", 0.60, DAY)
        pushes = {}
        local fetched, uploaded = 0, 0
        Sync.fetchAllDeviceShards = function() fetched = fetched + 1 end
        Sync.loadCatalog = Sync.fetchAllDeviceShards
        Sync.uploadDeviceProgress = function(books) uploaded = books.b1.xpointer end
        reader.xpointer = "/p30"
        reader.plugin:onSuspend()
        assert.are.equal(0, fetched)
        assert.are.equal("/p30", uploaded)
        assert.are.equal("/p30", reader.xpointer, "jumped while going to sleep")
        assert.are.equal(1, #pushes)
        assert.are.equal("/p30", pushes[1].progress)
        reader.plugin:onSuspend()
        assert.are.equal(1, #pushes, "sent the same position twice")
    end)

    it("does not replace another device's position when nothing was read before sleeping", function()
        local settings = readEarlier("/p20", 0.20, 2 * DAY)
        local reader = openReader(settings, "/p20")
        reader.plugin:onReaderReady()
        pushes = {}
        reader.plugin:onSuspend()
        assert.are.equal(0, #pushes)
    end)

    it("syncs again on reconnect when waking found no network", function()
        local settings = readEarlier("/p20", 0.20, 2 * DAY)
        local reader = openReader(settings, "/p20")
        reader.plugin:onReaderReady()
        webHas(0.60, DAY)
        local online = Sync.loadCatalog
        Sync.loadCatalog = function(cb) cb(false, "offline") end
        reader.plugin._last_sync_ts = 0
        reader.plugin:onResume()
        assert.are.equal("/p20", reader.xpointer)
        Sync.loadCatalog = online
        reader.plugin:onNetworkConnected()
        assert.are.equal("/p60", reader.xpointer)
    end)

    it("does not undo rereading when waking, for a position that is older", function()
        local settings = readEarlier("/p20", 0.20, DAY)
        local reader = openReader(settings, "/p20")
        reader.plugin:onReaderReady()
        webHas(0.60, 2 * DAY)
        reader.plugin._last_sync_ts = 0
        reader.plugin:onResume()
        assert.are.equal("/p20", reader.xpointer)
    end)

    it("jumps to another device's position for a book never opened here", function()
        serverHas("/p60", 0.60, DAY)
        local reader = openReader({}, "/start")
        reader.plugin:onReaderReady()
        assert.are.equal("/p60", reader.xpointer)
        assert.are.equal(0, #pushes)
    end)

    it("pushes the current percentage, not the one from the last settings save", function()
        local settings = readEarlier("/p20", 0.20, DAY)
        local reader = openReader(settings, "/p20")
        reader.plugin:onReaderReady()
        reader.plugin.ui.rolling.getLastPercent = function() return 0.30 end
        reader.xpointer = "/p30"
        reader.plugin:onCloseDocument()
        assert.are.equal(0.30, pushes[#pushes].percentage)
    end)

    it("records when a book was read even with sync on close turned off", function()
        local settings = readEarlier("/p20", 0.20, 2 * DAY)
        local cfg = Settings.load()
        cfg.auto_sync_open, cfg.auto_sync_close = false, false
        Settings.save(cfg)
        local reader = openReader(settings, "/p20")
        reader.plugin:onReaderReady()
        reader.xpointer = "/p30"
        reader.plugin:onCloseDocument()
        assert.are.equal("/p30|", settings.nimbus_position.key)
    end)

    local function withPlugin(name, settings, server_url, auto_sync)
        local reader = openReader(settings, "/p20")
        reader.plugin.ui[name] = { settings = {
            auto_sync = auto_sync, username = "u", userkey = "k",
            server_url = server_url, custom_server = server_url,
        } }
        reader.plugin:onReaderReady()
        return reader
    end

    for _, name in ipairs({ "sink", "kosync" }) do
        it("leaves jumping and the shared server to " .. name .. " when it is syncing", function()
            local settings = readEarlier("/p20", 0.20, 2 * DAY)
            serverHas("/p60", 0.60, DAY)
            local reader = withPlugin(name, settings, "https://kosync.example/", true)
            assert.are.equal("/p20", reader.xpointer)
            reader.xpointer = "/p60" -- the other plugin jumps
            reader.close()
            assert.are.equal(0, #pushes)
            assert.are.equal("/p60|", settings.nimbus_position.key)
        end)
    end

    it("still updates a different server, without jumping, while another plugin syncs", function()
        local settings = readEarlier("/p20", 0.20, DAY)
        local reader = withPlugin("sink", settings, "https://elsewhere.example", true)
        assert.are.equal("/p20", reader.xpointer)
        assert.are.equal("/p20", pushes[1].progress)
    end)

    it("jumps itself when the other plugin has auto sync turned off", function()
        local settings = readEarlier("/p20", 0.20, 2 * DAY)
        serverHas("/p60", 0.60, DAY)
        local reader = withPlugin("sink", settings, "https://kosync.example", false)
        assert.are.equal("/p60", reader.xpointer)
    end)

    -- A reader whose Sink or KOSync syncs by itself, with a web reader shard in the cloud.
    local function besideExternal(name, web_age, server_age, read_age)
        local settings = readEarlier("/p60", 0.60, read_age)
        webHas(0.20, web_age)
        if server_age then serverHas("/p60", 0.60, server_age) end
        local reader = openReader(settings, "/p60")
        reader.plugin.ui[name] = {
            settings = { auto_sync = true, username = "u", userkey = "k",
                server_url = "https://sink.example", custom_server = "https://sink.example" },
            device_id = "plugin-device",
            getDocumentDigest = function() return "digest" end,
            _getDocumentMD5 = function() return "digest" end,
            _getDeviceInfo = function() return "Model", "plugin-device" end,
            _getBookMetadata = function() return "Sample", "", "sample" end,
        }
        return reader, settings
    end

    for _, name in ipairs({ "sink", "kosync" }) do
        it("follows the web reader beside " .. name .. " and tells its server", function()
            local reader = besideExternal(name, DAY, 2 * DAY, 3 * DAY)
            reader.plugin:onReaderReady()
            assert.are.equal("/p20", reader.xpointer)
            assert.are.equal(1, #pushes)
            assert.are.equal("/p20", pushes[1].progress)
            assert.are.equal("digest", pushes[1].document)
            assert.are.equal("plugin-device", pushes[1].device_id)
        end)
    end

    it("follows the web reader when the other plugin's server has nothing yet", function()
        local reader = besideExternal("kosync", DAY, nil, 3 * DAY)
        reader.plugin:onReaderReady()
        assert.are.equal("/p20", reader.xpointer)
        assert.are.equal(1, #pushes)
    end)

    it("leaves a web position that is older than the other plugin's server", function()
        local reader = besideExternal("sink", 2 * DAY, DAY, 3 * DAY)
        reader.plugin:onReaderReady()
        assert.are.equal("/p60", reader.xpointer)
        assert.are.equal(0, #pushes)
    end)

    it("leaves a web position that is older than this device's reading", function()
        local reader = besideExternal("sink", 2 * DAY, 3 * DAY, DAY)
        reader.plugin:onReaderReady()
        assert.are.equal("/p60", reader.xpointer)
        assert.are.equal(0, #pushes)
    end)

    it("does nothing when the other plugin's server cannot be read", function()
        local reader = besideExternal("kosync", DAY, 2 * DAY, 3 * DAY)
        pull_code = 500
        reader.plugin:onReaderReady()
        assert.are.equal("/p60", reader.xpointer)
        assert.are.equal(0, #pushes)
    end)

    it("still follows the web reader if the other plugin moved the page first", function()
        local reader = besideExternal("kosync", DAY, 2 * DAY, 3 * DAY)
        local UIManager = reader.plugin
        local sync = reader.plugin.syncCurrentBook
        UIManager.syncCurrentBook = function(self, ...)
            reader.xpointer = "/p70" -- the other plugin's jump
            return sync(self, ...)
        end
        reader.plugin:onReaderReady()
        assert.are.equal("/p20", reader.xpointer)
    end)

    it("only counts the web reader's own reading as a web position", function()
        local Merge = require("nimbus_merge")
        local copied = { device_id = "Web-1", books = { b1 = { device_id = "Kobo", updated_at = 5, percent = 0.5 } } }
        assert.is_nil(Merge.webPosition({ copied }, "b1", "ThisReader"))
        local web = { device_id = "Web-2", books = { b1 = { device_id = "Web-2", updated_at = 4, percent = 0.4 } } }
        assert.is_nil(Merge.webPosition({ copied, web }, "b1", "ThisReader"), "another reader is newer")
        assert.are.equal(0.4, Merge.webPosition({ web }, "b1", "ThisReader").percent)
    end)

    it("sends the page number for a paged document", function()
        local reader = openReader({}, "/unused")
        local ui = reader.plugin.ui
        ui.document.getXPointer, ui.document.getCurrentPage, ui.rolling = nil, nil, nil
        ui.paging = { current_page = 7 }
        reader.plugin:onReaderReady()
        assert.are.equal("7", pushes[1].progress)
    end)

    it("does not push on open when the server cannot be read", function()
        local settings = readEarlier("/p20", 0.20, 2 * DAY)
        pull_code = 500
        local reader = openReader(settings, "/p20")
        reader.plugin:onReaderReady()
        assert.are.equal(0, #pushes)
    end)
end)
