local json = require("json")
local Matcher = require("nimbus_matcher")
local Settings = require("nimbus_settings")

describe("nimbus_matcher", function()
    local f = assert(io.open("../spec/fixtures/catalog.json", "rb"))
    local catalog = json.decode(f:read("*all"))
    f:close()

    before_each(function()
        os.remove("tests/tmp/settings/nimbus/book_links.lua")
    end)

    it("matches by partial_md5 and persists local link", function()
        local id, method = Matcher.resolve("tests/tmp/mistborn.epub", catalog, {
            partial_md5 = "d41d8cd98f00b204e9800998ecf8427e",
        })
        assert.are.equal("a1b2c3d4", id)
        assert.are.equal("partial_md5", method)

        local id2, method2 = Matcher.resolve("tests/tmp/mistborn.epub", catalog, {})
        assert.are.equal("a1b2c3d4", id2)
        assert.are.equal("linked", method2)
    end)

    it("returns fallback candidates by normalized title and author", function()
        local id, _, candidates = Matcher.resolve("tests/tmp/other.epub", catalog, {
            partial_md5 = "ffffffffffffffffffffffffffffffff",
            sha256 = "0000",
            title = "Mistborn: The Final Empire",
            authors = "Brandon Sanderson",
        })
        assert.is_nil(id)
        assert.are.equal(1, #candidates)
        assert.are.equal("a1b2c3d4", candidates[1].id)
    end)

    it("matches a differing copy only when exactly one cloud book has the key", function()
        local books = {
            one = { title = "Dune", authors = { "Frank Herbert" }, isbn = "978-0-441-17271-9" },
            two = { title = "Emma", authors = { "Jane Austen" } },
            three = { title = "Emma", authors = { "Austen, Jane" } },
            gone = { title = "Persuasion", authors = { "Jane Austen" }, deleted = true },
        }
        local cat = { books = books }
        assert.are.equal("one", (Matcher.autoMatch(cat, { title = "dune", authors = "Herbert Frank" })))
        assert.are.equal("one", (Matcher.autoMatch(cat, { isbn = "9780441172719" })))
        -- Two cloud books have this title and author, so neither is guessed.
        assert.is_nil(Matcher.autoMatch(cat, { title = "Emma", authors = "Jane Austen" }))
        assert.is_nil(Matcher.autoMatch(cat, { title = "Persuasion", authors = "Jane Austen" }))

        -- The same table changing is noticed.
        books.four = { title = "Persuasion", authors = { "Jane Austen" } }
        assert.are.equal("four", (Matcher.autoMatch(cat, { title = "Persuasion", authors = "Jane Austen" })))
        books.one.deleted = true
        assert.is_nil(Matcher.autoMatch(cat, { title = "Dune", authors = "Frank Herbert" }))
    end)

    it("finds a cloud book by partial_md5", function()
        local cat = { books = { a = { hashes = { partial_md5 = "abc" } }, b = { hashes = { partial_md5 = "def" }, deleted = true } } }
        assert.are.equal("a", Matcher.idByPartialMd5(cat, "abc"))
        assert.is_nil(Matcher.idByPartialMd5(cat, "def"))
        assert.is_nil(Matcher.idByPartialMd5(cat, "zzz"))
    end)

    it("only asks for Calibre's own records when the catalog could use them", function()
        assert.is_false(Matcher.usesCalibreRecords({ books = { a = { title = "Dune" } } }))
        assert.is_true(Matcher.usesCalibreRecords({ books = { a = { calibre_uuid = "u-1" } } }))
        assert.is_true(Matcher.usesCalibreRecords({ books = { a = { isbn = "9780441172719" } } }))
        assert.is_false(Matcher.usesCalibreRecords({ books = { a = { calibre_uuid = "u-1", deleted = true } } }))
        assert.is_false(Matcher.usesCalibreRecords(nil))
    end)
end)
