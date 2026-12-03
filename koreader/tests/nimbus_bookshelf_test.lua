-- Tests for the Bookshelf shelf source.

local catalog, progress, local_paths

-- Stand-ins for the modules the bridge talks to; the real folder listing is used.
local Scanner = require("nimbus_scanner")
local stubs = {
    ["ui/uimanager"] = { scheduleIn = function() end, nextTick = function() end, close = function() end },
    ["nimbus_cloud"] = { isConfigured = function() return true end },
    ["nimbus_covers"] = {
        getCachedCoverPath = function() return nil end,
        enqueueFetchCover = function() end,
    },
    ["nimbus_sync"] = {
        loadCachedCatalog = function() return catalog, progress end,
        mergeLocalProgress = function(p) return p end,
        runInBackground = function() end,
    },
    ["nimbus_ui_library"] = {
        getLocalCloudBookPath = function(entry)
            local path = local_paths[entry.id]
            if path then return path, { path } end
        end,
    },
}

local saved = {}
for name, stub in pairs(stubs) do
    saved[name] = package.loaded[name]
    package.loaded[name] = stub
end
package.loaded["nimbus_bookshelf"] = nil
local Bridge = require("nimbus_bookshelf")

describe("nimbus_bookshelf", function()
    local local_file = "tests/tmp/bookshelf_local.epub"
    local real_cached

    local only_file = "tests/tmp/bookshelf_only.epub"
    local real_get, device_books

    before_each(function()
        for name, stub in pairs(stubs) do package.loaded[name] = stub end
        real_cached = Scanner.hasCachedLocalBooks
        real_get = Scanner.getCachedLocalBooks
        device_books = {}
        Scanner.hasCachedLocalBooks = function() return true end
        Scanner.getCachedLocalBooks = function() return device_books end
        local o = assert(io.open(only_file, "wb"))
        o:write("book")
        o:close()
        local f = assert(io.open(local_file, "wb"))
        f:write("book")
        f:close()
        catalog = { books = {
            a = { id = "a", title = "Alpha", authors = { "Ann" }, format = "epub", relative_dir = "" },
            b = { id = "b", title = "Beta", authors = "Bob", format = "pdf", relative_dir = "" },
            c = { id = "c", title = "Gamma", format = "epub", relative_dir = "Classics" },
            d = { id = "d", title = "Gone", deleted = true },
        } }
        progress = { b = { percent = 0.5, status = "reading", updated_at = 100 } }
        local_paths = { b = local_file }
        Bridge.changed()
    end)

    after_each(function()
        Scanner.hasCachedLocalBooks = real_cached
        Scanner.getCachedLocalBooks = real_get
        os.remove(only_file)
        os.remove(local_file)
        for name in pairs(stubs) do package.loaded[name] = saved[name] end
    end)

    local function titles(items)
        local out = {}
        for _, item in ipairs(items) do out[#out + 1] = item.title end
        table.sort(out)
        return table.concat(out, ",")
    end

    it("lists folders and top level books, leaving out deleted ones", function()
        local items, total = Bridge.fetch({}, nil, 0, 20)
        assert.are.equal(3, total)
        assert.are.equal("Alpha,Beta,Classics", titles(items))
    end)

    it("includes books that are only on this device, without cloud actions", function()
        device_books = {
            { local_path = only_file, id = only_file, title = "Delta" },
            { local_path = local_file, id = "b", cloud_id = "b", title = "Beta" },
        }
        Bridge.changed()
        assert.are.equal("Alpha,Beta,Classics,Delta", titles((Bridge.fetch({}, nil, 0, 20))))
        assert.are.equal("Beta,Delta", titles((Bridge.fetch({ show = "device" }, nil, 0, 20))))
        assert.are.equal("Alpha,Classics", titles((Bridge.fetch({ show = "cloud" }, nil, 0, 20))))
        for _, item in ipairs((Bridge.fetch({ show = "device" }, nil, 0, 20))) do
            if item.title == "Delta" then
                assert.are.equal(only_file, item.filepath)
                assert.is_nil(item.nimbus_id)
            end
        end
        assert.is_nil(Bridge.findBook(only_file))
    end)

    it("opens a folder onto the books inside it", function()
        local items = Bridge.fetch({}, nil, 0, 20)
        local folder
        for _, item in ipairs(items) do
            if item.is_folder then folder = item end
        end
        assert.are.equal("nimbus://nav/Classics", folder.filepath)
        assert.are.equal(1, folder.book_count)
        local drill = Bridge.spec.open_folder(folder)
        assert.are.equal("Gamma", titles((Bridge.fetch({}, drill, 0, 20))))
    end)

    it("shows only cloud or only downloaded books when asked", function()
        assert.are.equal("Alpha,Classics", titles((Bridge.fetch({ show = "cloud" }, nil, 0, 20))))
        assert.are.equal("Beta", titles((Bridge.fetch({ show = "device" }, nil, 0, 20))))
    end)

    it("pages the items and reports the full count", function()
        local first, total = Bridge.fetch({}, nil, 0, 2)
        local second = Bridge.fetch({}, nil, 2, 2)
        assert.are.equal(2, #first)
        assert.are.equal(1, #second)
        assert.are.equal(3, total)
    end)

    it("gives downloaded books their real path and cloud books a nimbus path", function()
        local by_title = {}
        for _, item in ipairs((Bridge.fetch({}, nil, 0, 20))) do by_title[item.title] = item end
        assert.are.equal("nimbus://book/a", by_title.Alpha.filepath)
        assert.are.equal("unread", by_title.Alpha.status)
        assert.are.equal(local_file, by_title.Beta.filepath)
        assert.are.equal("reading", by_title.Beta.status)
        assert.are.equal(0.5, by_title.Beta.percent_finished)
        assert.are.equal("Bob", by_title.Beta.author)
        assert.are.equal("PDF", by_title.Beta.format)
    end)

    it("treats a local copy that no longer exists as cloud only", function()
        os.remove(local_file)
        Bridge.changed()
        assert.are.equal("", titles((Bridge.fetch({ show = "device" }, nil, 0, 20))))
    end)

    it("finds a book from its nimbus path or its local path", function()
        assert.are.equal("Alpha", Bridge.findBook("nimbus://book/a").title)
        assert.are.equal("Beta", Bridge.findBook(local_file).title)
        assert.is_nil(Bridge.findBook("tests/tmp/other.epub"))
    end)

    it("opens a downloaded book from its local file", function()
        assert.are.equal(local_file, Bridge.open({ filepath = local_file, nimbus_id = "b" }, {}))
    end)

    it("cycles the shelf editor choice", function()
        local button = Bridge.editorRows()[1][1]
        local draft = { source = { kind = "nimbus" } }
        local function tap()
            button.callback(draft, function() end)
            return draft.source.show
        end
        assert.are.equal("cloud", tap())
        assert.are.equal("device", tap())
        assert.are.equal("all", tap())
    end)

    it("adds a start menu entry once, above the first divider", function()
        local Settings = require("nimbus_settings")
        local cfg = Settings.load()
        cfg.bookshelf_start_menu_added = nil
        local items = { { id = "one", type = "action" }, { id = "line", type = "divider" } }
        package.loaded["lib/bookshelf_start_menu_model"] = {
            load = function() return items end,
            save = function(updated) items = updated end,
        }
        assert.is_true(Bridge.addStartMenuEntry())
        assert.are.equal(3, #items)
        assert.is_true(items[2].action.nimbus_open_library)
        -- Removed by the user: it stays removed.
        table.remove(items, 2)
        assert.is_false(Bridge.addStartMenuEntry())
        assert.are.equal(2, #items)
        package.loaded["lib/bookshelf_start_menu_model"] = nil
        cfg.bookshelf_start_menu_added = nil
        Settings.save(cfg)
    end)

    it("registers only with a Bookshelf that has the source interface", function()
        assert.is_false(Bridge.register({}))
        assert.is_false(Bridge.register({ bookshelf = {} }))
    end)
end)
