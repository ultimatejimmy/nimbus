local helper = require("spec_helper")
local Import = require("nimbus_import")
local Scan = Import.Scan

describe("nimbus import from a cloud folder", function()
    it("picks one file per book, with Calibre's details beside it", function()
        local files = {
            { path = "Lib/Frank Herbert/Dune (1)/Dune.epub", size = 10 },
            { path = "Lib/Frank Herbert/Dune (1)/Dune.mobi", size = 9 },
            { path = "Lib/Frank Herbert/Dune (1)/metadata.opf", size = 1 },
            { path = "Lib/Frank Herbert/Dune (1)/cover.jpg", size = 1 },
            { path = "Lib/SciFi/Ann Leckie - Ancillary_Justice.epub", size = 5 },
            { path = "Lib/.hidden/x.epub", size = 1 },
            { path = "Lib/Book.sdr/metadata.epub.lua", size = 1 },
            { path = "Lib/notes.txt", size = 1 },
        }
        local books = Scan.selectBooks(files, "Lib")
        assert.are.equal(2, #books)
        assert.are.equal("Lib/Frank Herbert/Dune (1)/Dune.epub", books[1].path)
        assert.are.equal("Lib/Frank Herbert/Dune (1)/metadata.opf", books[1].opf)
        assert.are.equal("Lib/Frank Herbert/Dune (1)/cover.jpg", books[1].cover)
        assert.are.equal("SciFi", books[2].relative_dir)
        local d = Scan.detailsFromPath(books[2].path)
        assert.are.equal("Ancillary Justice", d.title)
        assert.are.equal("Ann Leckie", d.authors[1])
    end)

    it("does not turn an old Nimbus library's book folders into shelves", function()
        local books = Scan.selectBooks({
            { path = "Old/Books/C. S. Lewis - Mere Christianity [d65a1ca4]/Mere Christianity.epub", size = 1 },
            { path = "Old/Books/My Shelf/Emma.epub", size = 1 },
        }, "Old")
        assert.are.equal("", books[1].relative_dir)
        assert.are.equal("Books/My Shelf", books[2].relative_dir)
        local inside = Scan.selectBooks(
            { { path = "Old/Books/Frank Herbert - Dune [0a1b2c3d]/Dune.epub", size = 1 } }, "Old/Books")
        assert.are.equal("", inside[1].relative_dir)
    end)

    it("reads Calibre's details, with or without a series", function()
        local opf = Scan.parseOpf('<dc:title>Dune &amp; More</dc:title><dc:creator opf:role="aut">Frank Herbert</dc:creator>'
            .. '<meta name="calibre:series" content="Dune"/><meta name="calibre:series_index" content="2"/>')
        assert.are.equal("Dune & More", opf.title)
        assert.are.equal(2, opf.series_index)
        local plain = Scan.parseOpf('<dc:title>Emma</dc:title><dc:creator>Jane Austen</dc:creator>')
        assert.are.equal("Emma", plain.title)
        assert.is_nil(plain.series_index)
    end)

    it("never imports the Nimbus folder itself", function()
        assert.is_true(Scan.overlapsRoot("", "Nimbus"))
        assert.is_true(Scan.overlapsRoot("Nimbus/Books", "Nimbus"))
        assert.is_true(Scan.overlapsRoot("Apps", "Apps/Nimbus"))
        assert.is_false(Scan.overlapsRoot("Library", "Nimbus"))
    end)
end)
