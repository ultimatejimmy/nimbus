-- Several accounts: each keeps its own settings and files, and nothing crosses between them.

local Settings = require("nimbus_settings")
local Accounts = require("nimbus_accounts")
local Sync = require("nimbus_sync")
local Cloud = require("nimbus_cloud")
local OAuth = require("nimbus_cloud_oauth")

local DIR = "tests/tmp/settings/nimbus"

local function exists(path)
    local f = io.open(path, "rb")
    if f then f:close() end
    return f ~= nil
end

local function write(path, text)
    local f = assert(io.open(path, "wb"))
    f:write(text)
    f:close()
end

describe("accounts", function()
    local saved = {}
    for _, name in ipairs({ "settings.lua", "accounts.lua", "creds.lua", "oauth.lua", "book_links.lua",
            "local_state.lua", "queue.lua", "catalog_cache.json" }) do
        local f = io.open(DIR .. "/" .. name, "rb")
        saved[name] = f and f:read("*a") or false
        if f then f:close() end
    end

    local function reset()
        for name in pairs(saved) do os.remove(DIR .. "/" .. name) end
        os.execute("rm -rf " .. DIR .. "/accounts")
        Settings.clearCache()
        OAuth.clearCache()
    end

    -- A device set up before accounts existed.
    local function legacy()
        reset()
        OAuth.saveTokens("gdrive", { access_token = "one", expires_at = os.time() + 3600 })
        local cfg = Settings.load()
        cfg.provider = "gdrive"
        cfg.provider_user_selected = true
        cfg.remote_root = "Nimbus"
        Settings.save(cfg)
        Settings.linkBook("/books/Dune.epub", "dune0001")
        Sync.saveLocalState({ progress = { dune0001 = { percent = 0.5 } } })
    end

    local function addSecond()
        OAuth.saveTokens("gdrive#0002", { access_token = "two", expires_at = os.time() + 3600 })
        return Accounts.add({ name = "Work", provider = "gdrive#0002", remote_root = "Nimbus" })
    end

    it("turns the current provider into the first account without moving its files", function()
        legacy()
        assert.is_true(Accounts.ensure())
        assert.are.equal(1, Accounts.count())
        local first = Accounts.list()[1]
        assert.are.equal("gdrive", first.provider)
        assert.are.equal(DIR, Settings.getAccountDir())
        assert.are.equal("dune0001", Settings.loadBookLinks().by_path["/books/Dune.epub"])
        assert.are.equal(0.5, Sync.loadLocalState().progress.dune0001.percent)
        assert.is_false(Accounts.ensure())
    end)

    it("gives a second account empty data of its own", function()
        legacy()
        Accounts.ensure()
        local first = Accounts.activeId()
        local work = addSecond()
        assert.are.equal(first, Accounts.activeId())

        Accounts.activate(work.id)
        assert.are.equal("gdrive#0002", Settings.load().provider)
        assert.is_nil(Settings.loadBookLinks().by_path["/books/Dune.epub"])
        assert.is_nil(next(Sync.loadLocalState().progress))
        Sync.enqueue({ type = "upload_json", rel_path = "x", body = "{}" })

        Accounts.activate(first)
        assert.are.equal("gdrive", Settings.load().provider)
        assert.are.equal(0, #Sync.loadQueue())
        assert.are.equal(0.5, Sync.loadLocalState().progress.dune0001.percent)
    end)

    it("keeps account settings apart and shared settings together", function()
        legacy()
        Accounts.ensure()
        local first = Accounts.activeId()
        local work = addSecond()
        local cfg = Settings.load()
        Accounts.with(work.id, function()
            local other = Settings.load()
            other.remote_root = "Work Books"
            other.sync_stats = false
            Settings.save(other)
        end)
        assert.are.equal("Nimbus", cfg.remote_root)
        assert.is_false(cfg.sync_stats)
        Settings.clearCache()
        assert.are.equal(first, Accounts.activeId())
        assert.are.equal("Nimbus", Settings.load().remote_root)
        assert.are.equal("Work Books", Accounts.with(work.id, Settings.load).remote_root)
    end)

    it("uses each account's own sign-in", function()
        legacy()
        Accounts.ensure()
        local work = addSecond()
        local function token()
            local got
            OAuth.getValidAccessToken(Cloud.loadCredentials(Settings.load().provider).token_slot, nil,
                function(_, t) got = t end)
            return got
        end
        assert.are.equal("one", token())
        assert.are.equal("two", Accounts.with(work.id, token))
        assert.are.equal("gdrive", (Cloud.parseProvider("gdrive#0002")))
        assert.are.equal("dropbox", (Cloud.parseProvider("backup:dropbox#0002")))
    end)

    it("keeps a callback with the account it was made for", function()
        legacy()
        Accounts.ensure()
        local first = Accounts.activeId()
        local work = addSecond()
        local later = Accounts.bind(function() return Settings.load().provider end)
        Accounts.activate(work.id)
        assert.are.equal("gdrive", later())
        assert.are.equal(work.id, Accounts.currentId())

        -- Inside a coroutine, as background work runs on Android.
        local co = coroutine.create(function()
            Accounts.with(first, function()
                coroutine.yield(Accounts.currentId())
                coroutine.yield(Accounts.currentId())
            end)
        end)
        local _, inside = coroutine.resume(co)
        assert.are.equal(first, inside)
        assert.are.equal(work.id, Accounts.currentId())
        local _, again = coroutine.resume(co)
        assert.are.equal(first, again)
    end)

    it("syncs an open book with every account that has it", function()
        legacy()
        Accounts.ensure()
        local first = Accounts.activeId()
        local work = addSecond()
        Sync.saveCachedCatalog({ books = { dune0001 = { title = "Dune" } } })
        Accounts.activate(work.id)
        assert.are.same({ first }, Accounts.forBook("/books/Dune.epub", { partial_md5 = "none" }))
        assert.are.same({}, Accounts.forBook("/books/Other.epub", { partial_md5 = "none" }))

        -- A book in both clouds syncs with both, the selected one first.
        Settings.linkBook("/books/Dune.epub", "dune0002")
        Sync.saveCachedCatalog({ books = { dune0002 = { title = "Dune" } } })
        assert.are.same({ work.id, first }, Accounts.forBook("/books/Dune.epub", { partial_md5 = "none" }))
    end)

    it("does not download over another account's file", function()
        legacy()
        Accounts.ensure()
        local work = addSecond()
        local path = "tests/tmp/accounts_book.epub"
        write(path, "x")
        Settings.linkBook(path, "mine0001")
        assert.are.equal(path, Accounts.downloadPath(path, "mine0001"))
        assert.are.equal("tests/tmp/accounts_book (2).epub", Accounts.downloadPath(path, "else0001"))
        Accounts.with(work.id, function()
            assert.are.equal("tests/tmp/accounts_book (2).epub", Accounts.downloadPath(path, "work0001"))
        end)
        os.remove(path)
    end)

    it("keeps one cover cache, so switching accounts loses no covers", function()
        legacy()
        Accounts.ensure()
        local work = addSecond()
        local here = Settings.getCoversCacheDir()
        assert.are.equal(here, Accounts.with(work.id, Settings.getCoversCacheDir))
    end)

    it("reads the catalog from the file again whenever the file changes", function()
        legacy()
        Accounts.ensure()
        Sync.saveCachedCatalog({ books = { one = { title = "One" } } })
        local first = Sync.loadCachedCatalog()
        assert.is_true(Sync.loadCachedCatalog() == first, "the same decoded catalog is reused")

        -- Another process rewrites the file, as a background sync does.
        local path = DIR .. "/catalog_cache.json"
        local f = assert(io.open(path, "rb"))
        local raw = f:read("*a")
        f:close()
        write(path .. ".tmp", (raw:gsub("One", "Two")))
        os.remove(path)
        os.rename(path .. ".tmp", path)
        assert.are.equal("Two", Sync.loadCachedCatalog().books.one.title)

        Sync.saveCachedCatalog({ books = { one = { title = "Three" } } })
        assert.are.equal("Three", Sync.loadCachedCatalog().books.one.title)
        Sync.clearCachedCatalog()
        assert.is_nil(Sync.loadCachedCatalog().books.one)
    end)

    it("removes an account's data and sign-in but nothing else", function()
        legacy()
        Accounts.ensure()
        local first = Accounts.activeId()
        local work = addSecond()
        local work_dir = Accounts.dirFor(work.id)
        Accounts.with(work.id, function() Settings.linkBook("/books/Work.epub", "work0001") end)
        assert.is_true(exists(work_dir .. "/book_links.lua"))

        Accounts.remove(work.id)
        assert.is_false(exists(work_dir .. "/book_links.lua"))
        assert.is_nil(OAuth.loadTokens("gdrive#0002"))
        assert.is_not_nil(OAuth.loadTokens("gdrive"))
        assert.are.equal("dune0001", Settings.loadBookLinks().by_path["/books/Dune.epub"])

        Accounts.remove(first)
        assert.are.equal(0, Accounts.count())
        assert.are.equal("none", Settings.load().provider)
        assert.is_false(exists(DIR .. "/book_links.lua"))
    end)

    it("keeps a shared sign-in while another folder uses it", function()
        legacy()
        Accounts.ensure()
        local comics = Accounts.add({ name = "Comics", provider = "gdrive", remote_root = "Comics" })
        Accounts.remove(comics.id)
        assert.is_not_nil(OAuth.loadTokens("gdrive"))
    end)

    it("does not let a removed account's job write into another's files", function()
        legacy()
        Accounts.ensure()
        local work = addSecond()
        local late = Accounts.with(work.id, Accounts.bind, function()
            return Settings.load().provider, Settings.getAccountDir()
        end)
        Accounts.remove(work.id)
        local provider, dir = late()
        assert.are.equal("none", provider)
        assert.is_true(dir ~= DIR)
    end)

    reset()
    for name, content in pairs(saved) do
        if content then write(DIR .. "/" .. name, content) end
    end
    Settings.clearCache()
    OAuth.clearCache()
end)
