local json = require("json")
local Http = require("nimbus_http")
local OAuth = require("nimbus_cloud_oauth")
local Cloud = require("nimbus_cloud")
local GDrive = require("nimbus_cloud_gdrive")
local Sync = require("nimbus_sync")

describe("GDrive lookups that fail", function()
    local orig_request, orig_get_token = Http.request, OAuth.getValidAccessToken
    local writes

    -- Every lookup answers with the given code and body; anything else is recorded as a write.
    local function lookupsReply(code, body)
        Http.request = function(req)
            if req.method == "GET" then return 1, code, {}, tostring(code), body end
            table.insert(writes, req)
            return 1, 200, {}, "200 OK", json.encode({ id = "new" })
        end
    end

    before_each(function()
        writes = {}
        OAuth.getValidAccessToken = function(_, _, cb) cb(true, "token") end
        GDrive.clearFolderCache()
    end)

    after_each(function()
        Http.request, OAuth.getValidAccessToken = orig_request, orig_get_token
    end)

    local function download()
        local ok, err
        GDrive.downloadString("Nimbus/_sync/catalog.json", {}, function(o, e) ok, err = o, e end)
        return ok, err
    end

    it("does not report a failed request as a missing file", function()
        for _, reply in ipairs({ { 500, "" }, { 429, "" }, { 401, "" }, { nil, nil }, { 200, "<html>" } }) do
            GDrive.clearFolderCache()
            lookupsReply(reply[1], reply[2])
            local ok, err = download()
            assert.is_false(ok)
            assert.is_true(err ~= "not_found")
        end
    end)

    it("still reports a file that is really missing", function()
        lookupsReply(200, json.encode({ files = {} }))
        local ok, err = download()
        assert.is_false(ok)
        assert.are.equal("not_found", err)
    end)

    it("creates no folder or file when a lookup fails", function()
        lookupsReply(500, "")
        local ok
        GDrive.uploadString("Nimbus/_sync/catalog.json", "{}", "application/json", {}, function(o) ok = o end)
        assert.is_false(ok)
        assert.are.equal(0, #writes)
    end)

    it("does not list a folder as empty when its lookup fails", function()
        lookupsReply(500, "")
        local ok
        GDrive.listDir("Nimbus/_sync", {}, function(o) ok = o end)
        assert.is_false(ok)
    end)
end)

describe("cached catalog", function()
    local orig_download, orig_if_changed = Cloud.downloadString, Cloud.downloadStringIfChanged
    local remote = json.encode({ books = { b1 = { id = "b1", title = "Dune" } } })

    before_each(function()
        Sync.clearCachedCatalog()
        Cloud.downloadString = function(_, cb) cb(true, remote, { etag = "v1" }) end
        Cloud.downloadStringIfChanged = function(_, known, cb)
            if known == "v1" then return cb(true, nil, { not_modified = true, etag = "v1" }) end
            cb(true, remote, { etag = "v1" })
        end
    end)

    after_each(function()
        Cloud.downloadString, Cloud.downloadStringIfChanged = orig_download, orig_if_changed
        Sync.clearCachedCatalog()
    end)

    it("forgets the etag when told to", function()
        Sync.saveCachedCatalog({ books = {} }, {}, { catalog_etag = "v1" })
        Sync.saveCachedCatalog({ books = {} }, {}, { catalog_etag = false })
        assert.is_nil(Sync.loadCachedCatalogMeta().catalog_etag)
    end)

    it("downloads again when the cache is empty but still has an etag", function()
        Sync.saveCachedCatalog({ books = {} }, {}, { catalog_etag = "v1" })
        local result
        Sync.loadCatalog(function(_, catalog) result = catalog end)
        assert.is_not_nil(result.books.b1)
    end)
end)
