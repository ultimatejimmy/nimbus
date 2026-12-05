local helper = require("spec_helper")
local lfs = require("libs/libkoreader-lfs")

local Matcher = require("nimbus_matcher")
local Organizer = require("nimbus_organizer")
local Settings = require("nimbus_settings")
local Scanner = require("nimbus_scanner")
local Clipboard = require("nimbus_clipboard")

local root = helper.tmp_dir .. "/organize"

local function write(path, body)
    os.execute("mkdir -p '" .. path:match("^(.*)/") .. "'")
    local f = io.open(path, "wb")
    f:write(body or "x")
    f:close()
end

local function exists(path)
    local f = io.open(path, "rb")
    if f then f:close() end
    return f ~= nil
end

local catalog = { books = {
    a = { title = "Dune", authors = { "Frank Herbert" }, calibre_uuid = "u-1", isbn = "9780441013593", relative_dir = "Dune" },
    b = { title = "Emma", authors = { "Jane Austen" } },
    c = { title = "Emma", authors = { "Jane Austen" } },
    gone = { title = "Persuasion", authors = { "Jane Austen" }, deleted = true },
} }

describe("nimbus automatic linking", function()
    it("matches by Calibre id, then ISBN, then title and author", function()
        assert.are.equal("a", Matcher.autoMatch(catalog, { calibre_uuid = "u-1" }))
        assert.are.equal("a", Matcher.autoMatch(catalog, { isbn = "978-0441013593" }))
        assert.are.equal("a", Matcher.autoMatch(catalog, { title = "DUNE", authors = "Herbert, Frank" }))
    end)

    it("leaves doubtful books alone", function()
        assert.is_nil(Matcher.autoMatch(catalog, { title = "Emma", authors = "Jane Austen" }))
        assert.is_nil(Matcher.autoMatch(catalog, { title = "Persuasion", authors = "Jane Austen" }))
        assert.is_nil(Matcher.autoMatch(catalog, { title = "Dune" }))
        assert.is_nil(Matcher.autoMatch(catalog, { title = "Dune", authors = "Someone Else" }))
    end)

    it("reads Calibre's id for a file from metadata.calibre above it", function()
        write(root .. "/metadata.calibre", '[{"uuid":"u-1","lpath":"Herbert/dune.epub"}]')
        write(root .. "/Herbert/dune.epub")
        assert.are.equal("u-1", Organizer.calibreRecord(root .. "/Herbert/dune.epub").uuid)
        assert.are.equal("a", Matcher.autoMatchFile(catalog, root .. "/Herbert/dune.epub", {}))
        os.execute("rm -rf '" .. root .. "'")
    end)

    it("does not overwrite links another process saved", function()
        local before = Settings.loadBookLinks()
        local path = Settings.getNimbusDir() .. "/book_links.lua"
        Settings.writeLuaTable(path, { by_path = { ["/other.epub"] = "z" }, by_id = { z = "/other.epub" } })
        Settings.linkBook("/mine.epub", "m")
        Settings.clearBookLinksCache()
        local links = Settings.loadBookLinks()
        local other, mine = links.by_path["/other.epub"], links.by_path["/mine.epub"]
        Settings.saveBookLinks(before)
        assert.are.equal("z", other)
        assert.are.equal("m", mine)
    end)
end)

local function run(cat)
    return Organizer.apply(Organizer.plan(cat))
end

describe("nimbus cloud folder matching", function()
    local originals, books, cfg_before

    local function book(name, id)
        write(root .. "/" .. name)
        return { local_path = root .. "/" .. name, all_local_paths = { root .. "/" .. name }, cloud_id = id }
    end

    before_each(function()
        os.execute("rm -rf '" .. root .. "'")
        os.remove(Settings.getNimbusDir() .. "/organized.lua")
        Organizer.forgetDeclined()
        originals = { cached = Scanner.getCachedLocalBooks, dirs = Scanner.getEffectiveBooksDirs,
            paste = Scanner.applyPaste, transfer = Clipboard.transfer }
        books = { book("dune.epub", "a") }
        Scanner.getCachedLocalBooks = function() return books end
        Scanner.getEffectiveBooksDirs = function() return { root } end
        Scanner.applyPaste = function(ops)
            for _, op in ipairs(ops) do
                for _, b in ipairs(books) do
                    if b.local_path == op.from then b.local_path, b.all_local_paths = op.to, { op.to } end
                end
            end
        end
        Clipboard.transfer = function(_, from, to)
            os.execute("mkdir -p '" .. to:match("^(.*)/") .. "'")
            return os.rename(from, to) and true or false
        end
        cfg_before = Settings.load().match_cloud_folders
        Settings.load().match_cloud_folders = true
    end)

    after_each(function()
        Scanner.getCachedLocalBooks, Scanner.getEffectiveBooksDirs = originals.cached, originals.dirs
        Scanner.applyPaste, Clipboard.transfer = originals.paste, originals.transfer
        Settings.load().match_cloud_folders = cfg_before
        os.remove(Settings.getNimbusDir() .. "/organized.lua")
        os.execute("rm -rf '" .. root .. "'")
    end)

    it("moves a book into its cloud folder, keeping its name", function()
        assert.are.equal(1, run(catalog))
        assert.is_true(exists(root .. "/Dune/dune.epub"))
        assert.is_false(exists(root .. "/dune.epub"))
    end)

    it("respects a later move by hand until the cloud folder changes", function()
        run(catalog)
        os.rename(root .. "/Dune/dune.epub", root .. "/dune.epub")
        books[1].local_path, books[1].all_local_paths = root .. "/dune.epub", { root .. "/dune.epub" }
        assert.are.equal(0, run(catalog))
        local moved = { books = { a = { relative_dir = "Classics" } } }
        assert.are.equal(1, run(moved))
        assert.is_true(exists(root .. "/Classics/dune.epub"))
    end)

    it("never replaces a file, and skips copies and books without a folder", function()
        write(root .. "/Dune/dune.epub", "other")
        assert.are.equal(0, run(catalog))
        os.remove(root .. "/Dune/dune.epub")
        books[2] = book("second.epub", "a")
        assert.are.equal(0, run(catalog))
        books = { book("emma.epub", "b") }
        assert.are.equal(0, run(catalog))
    end)

    local function withDialog(press, body)
        local previous = package.loaded["nimbus_ui_widgets"]
        local shown = {}
        package.loaded["nimbus_ui_widgets"] = { showCardDialog = function(opts)
            table.insert(shown, opts)
            if press == "close" then return opts.on_close() end
            for _, b in ipairs(opts.buttons) do
                if b.text == press then b.callback() end
            end
        end }
        local ok, err = pcall(body, shown)
        package.loaded["nimbus_ui_widgets"] = previous
        Settings.load().match_cloud_folders_auto = false
        assert(ok, err)
    end

    it("asks first and moves on Move", function()
        withDialog("Move", function(shown)
            local moved
            Organizer.runAfterSync(catalog, function(n) moved = n end)
            assert.are.equal(1, #shown)
            assert.is_true(shown[1].body_text:find("Dune: 1", 1, true) ~= nil)
            assert.are.equal(1, moved)
            assert.is_true(exists(root .. "/Dune/dune.epub"))
        end)
    end)

    it("remembers Not now until the cloud folder changes", function()
        withDialog("Not now", function(shown)
            Organizer.runAfterSync(catalog)
            Organizer.runAfterSync(catalog)
            assert.are.equal(1, #shown)
            assert.is_true(exists(root .. "/dune.epub"))
            Organizer.runAfterSync({ books = { a = { relative_dir = "Elsewhere" } } })
            assert.are.equal(2, #shown)
        end)
    end)

    it("asks again when the question is only closed", function()
        withDialog("close", function(shown)
            Organizer.runAfterSync(catalog)
            Organizer.runAfterSync(catalog)
            assert.are.equal(2, #shown)
            assert.is_true(exists(root .. "/dune.epub"))
        end)
    end)

    it("stops asking after Always move", function()
        withDialog("Always move", function(shown)
            Organizer.runAfterSync(catalog)
            assert.is_true(Settings.load().match_cloud_folders_auto)
            assert.is_true(exists(root .. "/Dune/dune.epub"))
            books = { book("emma.epub", "e") }
            local moved
            Organizer.runAfterSync({ books = { e = { relative_dir = "Austen" } } }, function(n) moved = n end)
            assert.are.equal(1, #shown)
            assert.are.equal(1, moved)
        end)
    end)

    it("removes only the folders a move empties", function()
        books = { book("Old/Deep/dune.epub", "a"), book("Kept/emma.epub", "e") }
        write(root .. "/Kept/notes.txt")
        os.execute("mkdir -p '" .. root .. "/Unused'")
        local cat = { books = { a = { relative_dir = "Dune" }, e = { relative_dir = "Austen" } } }
        assert.are.equal(2, run(cat))
        assert.is_nil(lfs.attributes(root .. "/Old", "mode"))
        assert.are.equal("directory", lfs.attributes(root .. "/Kept", "mode"))
        assert.are.equal("directory", lfs.attributes(root .. "/Unused", "mode"))
        assert.are.equal("directory", lfs.attributes(root, "mode"))
    end)

    it("takes the rest of a sidecar along", function()
        books = { book("Old/dune.epub", "a") }
        write(root .. "/Old/dune.sdr/extra.dat", "mine")
        assert.are.equal(1, run(catalog))
        assert.is_true(exists(root .. "/Dune/dune.sdr/extra.dat"))
        assert.is_nil(lfs.attributes(root .. "/Old", "mode"))
    end)

    it("leaves a sidecar another format still uses", function()
        books = { book("Old/dune.epub", "a") }
        write(root .. "/Old/dune.pdf")
        write(root .. "/Old/dune.sdr/extra.dat")
        run(catalog)
        assert.is_true(exists(root .. "/Old/dune.sdr/extra.dat"))
    end)

    it("removes leftover folders only when told to", function()
        local function setup()
            books = { book("Old/Deep/dune.epub", "a") }
            write(root .. "/Old/Deep/.hidden")
            write(root .. "/Old/gone.sdr/metadata.epub.lua")
            os.remove(Settings.getNimbusDir() .. "/organized.lua")
            os.remove(root .. "/Dune/dune.epub")
        end
        withDialog("Move", function(shown)
            setup()
            Organizer.runAfterSync(catalog)
            assert.are.equal(2, #shown)
            assert.is_true(shown[2].body_text:find(".hidden", 1, true) ~= nil)
            assert.is_true(exists(root .. "/Old/Deep/.hidden"))
            for _, b in ipairs(shown[2].buttons) do
                if b.text == "Remove" then b.callback() end
            end
            assert.is_nil(lfs.attributes(root .. "/Old", "mode"))
            assert.are.equal("directory", lfs.attributes(root, "mode"))
        end)
    end)

    it("keeps a folder with anything visible in it", function()
        books = { book("Old/dune.epub", "a") }
        write(root .. "/Old/.hidden")
        write(root .. "/Old/notes.txt")
        local moved, leftovers = run(catalog)
        assert.are.equal(1, moved)
        assert.are.equal(0, #leftovers)
    end)

    it("can list every leftover", function()
        local leftovers = {}
        for i = 1, 8 do
            leftovers[i] = { dir = "/r/f" .. i, root = "/r", names = { ".a", ".b", ".c", ".d" } }
        end
        local short, shortened = Organizer.describeLeftovers(leftovers)
        assert.is_true(shortened)
        assert.is_nil(short:find("f8", 1, true))
        local full, still = Organizer.describeLeftovers(leftovers, true)
        assert.is_false(still)
        assert.is_true(full:find("f8: .a, .b, .c, .d", 1, true) ~= nil)
    end)

    it("does nothing when switched off", function()
        Settings.load().match_cloud_folders = false
        assert.are.equal(0, run(catalog))
        assert.is_true(exists(root .. "/dune.epub"))
    end)
end)
