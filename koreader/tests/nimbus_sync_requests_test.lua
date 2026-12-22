-- What a sync asks the cloud for: nothing twice, and nothing from folders that are gone.
local Http = require("nimbus_http")
local OAuth = require("nimbus_cloud_oauth")
local Settings = require("nimbus_settings")
local Cloud = require("nimbus_cloud")
local GDrive = require("nimbus_cloud_gdrive")
local OneDrive = require("nimbus_cloud_onedrive")
local FolderMemory = require("nimbus_folder_memory")
local Sync = require("nimbus_sync")
local Stats = require("nimbus_stats")

local function unescape(s)
    return (s:gsub("+", " "):gsub("%%(%x%x)", function(h) return string.char(tonumber(h, 16)) end))
end

describe("folders remembered between sync jobs", function()
    local orig_request, orig_token = Http.request, OAuth.getValidAccessToken
    local items, log, next_id, offline_checks

    local function add(id, parent, name, body)
        items[id] = { id = id, parent = parent, name = name, body = body,
            mimeType = body and "application/json" or "application/vnd.google-apps.folder" }
    end
    local function trashed(id)
        local item = items[id]
        return item and (item.trashed or (item.parent ~= "root" and trashed(item.parent)))
    end
    local function drive(req)
        table.insert(log, req.method .. " " .. req.url)
        local q = req.url:match("[?&]q=([^&]*)")
        if q then
            q = unescape(q)
            local parent, name = q:match("'([^']*)' in parents"), q:match("^name = '([^']*)'")
            if parent ~= "root" and not items[parent] then return 1, 404, {}, "", "" end
            local files = {}
            for id, item in pairs(items) do
                if item.parent == parent and not trashed(id) and (not name or item.name == name) then table.insert(files, item) end
            end
            return 1, 200, {}, "", Http.jsonEncode({ files = files })
        end
        local id = req.url:match("/files/([^?/]+)%?")
        if req.url:find("fields=id,trashed", 1, true) then
            if offline_checks then return nil, "timeout" end
            if not items[id] then return 1, 404, {}, "", "" end
            return 1, 200, {}, "", Http.jsonEncode({ id = id, trashed = trashed(id) or false })
        end
        if req.method == "GET" then return 1, 200, {}, "", items[id].body end
        if req.method == "PATCH" then items[id].body = req.body return 1, 200, {}, "", "{}" end
        next_id = next_id + 1
        local parent, name = req.body:match('"parents":%["([^"]*)"%]'), req.body:match('"name":"([^"]*)"')
        add("new" .. next_id, parent, name, req.url:find("multipart") and req.body or nil)
        return 1, 200, {}, "", Http.jsonEncode({ id = "new" .. next_id })
    end
    -- A job runs in its own process, so only the saved file carries over.
    local function newJob()
        log = {}
        GDrive.clearFolderCache()
        OneDrive.clearFolderCache()
        Cloud.forgetActiveLibrary()
    end
    local function read(path)
        local ok, res
        Cloud.downloadString(path, function(a, b) ok, res = a, b end)
        return ok, res
    end
    local function use(provider)
        local cfg = Settings.load()
        cfg.provider, cfg.remote_root = provider, "Nimbus"
        Settings.save(cfg)
        FolderMemory.forget()
        newJob()
    end

    before_each(function()
        items, next_id, offline_checks = {}, 0, false
        add("n1", "root", "Nimbus")
        add("s1", "n1", "_sync")
        add("d1", "s1", "devices")
        add("k1", "d1", "Kobo")
        add("c1", "s1", "catalog.json", "old catalog")
        add("p1", "k1", "progress.json", "kobo progress")
        Http.request = drive
        OAuth.getValidAccessToken = function(_, _, cb) cb(true, "t") end
        use("gdrive")
    end)
    after_each(function()
        Http.request, OAuth.getValidAccessToken = orig_request, orig_token
        FolderMemory.forget()
        GDrive.clearFolderCache()
        OneDrive.clearFolderCache()
        Cloud.forgetActiveLibrary()
        os.remove("tests/tmp/settings/nimbus/settings.lua")
        Settings.clearCache()
    end)

    it("finds a file in two requests instead of six", function()
        assert.is_true(read("_sync/devices/Kobo/progress.json"))
        assert.are.equal(6, #log)
        newJob()
        local ok, body = read("_sync/devices/Kobo/progress.json")
        assert.is_true(ok)
        assert.are.equal("kobo progress", body)
        assert.are.equal(2, #log)
    end)

    it("checks a folder once before believing that a file is missing", function()
        read("_sync/devices/Kobo/progress.json")
        newJob()
        local _, err = read("_sync/devices/Kobo/bookinfo.json")
        assert.are.equal("not_found", err)
        assert.are.equal(2, #log)
        _, err = read("_sync/devices/Kobo/annotations.json")
        assert.are.equal("not_found", err)
        assert.are.equal(3, #log)
    end)

    local function recreated()
        add("n2", "root", "Nimbus")
        add("s2", "n2", "_sync")
        add("c2", "s2", "catalog.json", "new catalog")
    end

    it("finds the library again after its folder was put in the trash and made anew", function()
        read("_sync/catalog.json")
        items.n1.trashed = true
        recreated()
        newJob()
        local ok, body = read("_sync/catalog.json")
        assert.is_true(ok)
        assert.are.equal("new catalog", body)
    end)

    it("finds it again after the old folder was deleted for good", function()
        read("_sync/catalog.json")
        items.n1, items.s1, items.c1 = nil, nil, nil
        recreated()
        newJob()
        local ok, body = read("_sync/catalog.json")
        assert.is_true(ok)
        assert.are.equal("new catalog", body)
    end)

    it("never uploads into a folder in the trash", function()
        read("_sync/devices/Kobo/progress.json")
        items.n1.trashed = true
        recreated()
        newJob()
        local ok
        Cloud.uploadString("_sync/devices/Kobo/progress.json", "fresh", "application/json", function(a) ok = a end)
        assert.is_true(ok)
        local parent
        for _, item in pairs(items) do
            if item.name == "progress.json" and item.id ~= "p1" then parent = item.parent end
        end
        while items[parent].parent ~= "root" do parent = items[parent].parent end
        assert.are.equal("n2", parent)
    end)

    it("reports an error, not a missing file, when the folder could not be checked", function()
        read("_sync/devices/Kobo/progress.json")
        newJob()
        offline_checks = true
        local ok, err = read("_sync/devices/Kobo/bookinfo.json")
        assert.is_false(ok)
        assert.is_true(err ~= "not_found")
    end)

    it("lists a folder that was made anew", function()
        read("_sync/devices/Kobo/progress.json")
        items.n1.trashed = true
        recreated()
        add("d2", "s2", "devices")
        add("w2", "d2", "Web")
        newJob()
        local names
        Cloud.listDir("_sync/devices", function(_, entries) names = entries end)
        assert.are.equal(1, #names)
        assert.are.equal("Web", names[1].name)
    end)

    it("does not use folders saved for another library, or more than a day ago", function()
        read("_sync/catalog.json")
        local cfg = Settings.load()
        cfg.remote_root = "Other"
        Settings.save(cfg)
        newJob()
        local _, err = read("_sync/catalog.json")
        assert.are.equal("not_found", err)

        use("gdrive")
        read("_sync/catalog.json")
        newJob()
        local age = FolderMemory.MAX_AGE
        FolderMemory.MAX_AGE = -1
        read("_sync/catalog.json")
        FolderMemory.MAX_AGE = age
        assert.are.equal(4, #log)
    end)

    it("does not save book folders", function()
        read("_sync/catalog.json")
        add("b1", "n1", "Books")
        add("x1", "b1", "Some Book")
        Cloud.listDir("Books", function() end)
        local cfg = Settings.load()
        local saved = FolderMemory.load(table.concat({ Settings.getAccountDir(), cfg.provider, cfg.remote_root }, "|"))
        assert.are.equal("s1", saved["Nimbus/_sync"])
        assert.is_nil(saved["Nimbus/Books"])
        assert.is_nil(saved["Nimbus/Books/Some Book"])
    end)

    it("makes OneDrive folders again when an upload finds them gone", function()
        use("onedrive")
        local exists = {}
        Http.request = function(req)
            table.insert(log, req.method .. " " .. req.url)
            local path = req.url:match("/root:/([^:]*)")
            if req.method == "PUT" then return 1, exists["Nimbus/_sync"] and 201 or 404, {}, "", "{}" end
            if req.method == "POST" then
                exists[((path and path .. "/") or "") .. req.body:match('"name":"([^"]*)"')] = true
                return 1, 201, {}, "", "{}"
            end
            return 1, exists[path] and 200 or 404, {}, "", "{}"
        end
        local function upload()
            local ok
            Cloud.uploadString("_sync/catalog.json", "{}", "application/json", function(a) ok = a end)
            return ok
        end
        assert.is_true(upload())
        newJob()
        assert.is_true(upload())
        assert.are.equal(1, #log)
        exists = {}
        newJob()
        assert.is_true(upload())
        assert.is_true(exists["Nimbus/_sync"])
    end)
end)

describe("reading other devices' statistics", function()
    local orig = { list = Cloud.listDir, down = Cloud.downloadString, import = Stats.importSessions, opened = Stats.getOpenedBooks }
    local files, downloads, imports, opened, map

    before_each(function()
        Sync.clearCachedCatalog()
        files = { ["2026-01.json"] = "t1", ["2026-12.json"] = "t2" }
        downloads, imports, opened, map = 0, true, { "md5_a" }, { md5_a = "a" }
        Cloud.listDir = function(path, cb)
            if path == "_sync/devices" then return cb(true, { { name = "Mine", is_dir = true }, { name = "Kobo", is_dir = true } }) end
            local entries = {}
            for name, mtime in pairs(files) do table.insert(entries, { name = name, mtime = mtime, size = 10 }) end
            cb(true, entries)
        end
        Cloud.downloadString = function(_, cb)
            downloads = downloads + 1
            cb(true, '{"sessions":[]}')
        end
        Stats.importSessions = function() return imports and 0 or nil end
        Stats.getOpenedBooks = function() return opened end
    end)
    after_each(function()
        Cloud.listDir, Cloud.downloadString, Stats.importSessions, Stats.getOpenedBooks = orig.list, orig.down, orig.import, orig.opened
        Sync.clearCachedCatalog()
    end)

    local function import()
        downloads = 0
        Sync.importStats("Mine", map, "2026-12")
        return downloads
    end

    it("skips months that have not changed", function()
        assert.are.equal(2, import())
        assert.are.equal(0, import())
        files["2026-12.json"] = "t3"
        assert.are.equal(1, import())
        assert.are.equal(0, import())
    end)

    local function onNextDay(fn)
        local real = os.date
        os.date = function(f, t) if f == "!%Y-%m-%d" and not t then return "2099-01-01" end return real(f, t) end
        local ok, res = pcall(fn)
        os.date = real
        assert.is_true(ok, res)
        return res
    end

    it("reads every month again once a book is opened or matched here", function()
        import()
        opened = { "md5_a", "md5_b" }
        assert.are.equal(2, onNextDay(import))
        assert.are.equal(0, import())
        map = { md5_a = "a", md5_b = "b" }
        assert.are.equal(1, import())
    end)

    it("tries a month again that could not be imported", function()
        imports = false
        import()
        imports = true
        assert.are.equal(2, import())
    end)

    it("lists the devices once per background job", function()
        local lists = 0
        local list = Cloud.listDir
        Cloud.listDir = function(path, cb)
            if path == "_sync/devices" then lists = lists + 1 end
            list(path, cb)
        end
        local session = Http.beginSession()
        for _ = 1, 3 do Sync.fetchAllDeviceShards("bookinfo.json", function() end) end
        Http.endSession(session)
        assert.are.equal(1, lists)
        Sync.listDevices(function() end)
        assert.are.equal(2, lists)
    end)
end)
