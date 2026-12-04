local helper = require("spec_helper")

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

describe("nimbus cloud folder matching", function()
    local originals, books, cfg_before

    local function book(name, id)
        write(root .. "/" .. name)
        return { local_path = root .. "/" .. name, all_local_paths = { root .. "/" .. name }, cloud_id = id }
    end

    before_each(function()
        os.execute("rm -rf '" .. root .. "'")
        os.remove(Settings.getNimbusDir() .. "/organized.lua")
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
        assert.are.equal(1, Organizer.run(catalog))
        assert.is_true(exists(root .. "/Dune/dune.epub"))
        assert.is_false(exists(root .. "/dune.epub"))
    end)

    it("respects a later move by hand until the cloud folder changes", function()
        Organizer.run(catalog)
        os.rename(root .. "/Dune/dune.epub", root .. "/dune.epub")
        books[1].local_path, books[1].all_local_paths = root .. "/dune.epub", { root .. "/dune.epub" }
        assert.are.equal(0, Organizer.run(catalog))
        local moved = { books = { a = { relative_dir = "Classics" } } }
        assert.are.equal(1, Organizer.run(moved))
        assert.is_true(exists(root .. "/Classics/dune.epub"))
    end)

    it("never replaces a file, and skips copies and books without a folder", function()
        write(root .. "/Dune/dune.epub", "other")
        assert.are.equal(0, Organizer.run(catalog))
        os.remove(root .. "/Dune/dune.epub")
        books[2] = book("second.epub", "a")
        assert.are.equal(0, Organizer.run(catalog))
        books = { book("emma.epub", "b") }
        assert.are.equal(0, Organizer.run(catalog))
    end)

    it("does nothing when switched off", function()
        Settings.load().match_cloud_folders = false
        assert.are.equal(0, Organizer.run(catalog))
        assert.is_true(exists(root .. "/dune.epub"))
    end)
end)
