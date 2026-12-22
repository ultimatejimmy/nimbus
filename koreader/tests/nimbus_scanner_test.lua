local Scanner = require("nimbus_scanner")
local Settings = require("nimbus_settings")
local ok_lfs, lfs = pcall(require, "libs/libkoreader-lfs")
if not ok_lfs or not lfs then
    ok_lfs, lfs = pcall(require, "lfs")
end

local function mkdir_p(path)
    if not lfs or not lfs.mkdir then return end
    local acc = ""
    for part in path:gmatch("[^/]+") do
        acc = (acc == "") and part or (acc .. "/" .. part)
        lfs.mkdir(acc)
    end
end

local function write_bytes(path, content)
    local f = assert(io.open(path, "wb"))
    f:write(content)
    f:close()
end

describe("nimbus_scanner", function()
    local tmp_root = "tests/tmp/scanner_test"

    before_each(function()
        Settings.clearCache()
        Scanner.invalidateCache()
        os.remove("tests/tmp/settings/nimbus/settings.lua")
        os.remove("tests/tmp/settings/nimbus/book_links.lua")
        os.execute("rm -rf " .. tmp_root)
        mkdir_p(tmp_root)
    end)

    -- Three different books, all linked to one cloud entry, as seen on a real device.
    local function linkedToOneEntry()
        local paths, links = {}, {}
        for _, name in ipairs({ "Martian", "Hallmarked", "Ready" }) do
            local path = tmp_root .. "/" .. name .. ".epub"
            write_bytes(path, "contents of " .. name)
            mkdir_p(tmp_root .. "/" .. name .. ".sdr")
            write_bytes(tmp_root .. "/" .. name .. ".sdr/metadata.epub.lua",
                'return { doc_props = { title = "' .. name .. '", authors = "Someone" } }')
            paths[#paths + 1] = path
            links[path] = "cloud1"
        end
        Settings.save({ custom_books_dirs = { tmp_root } })
        Settings.linkBooksBatch(links)
        return paths
    end

    local function titlesOf(books)
        local out = {}
        for _, b in ipairs(books) do
            if b.local_path:find(tmp_root, 1, true) then out[#out + 1] = b.title end
        end
        table.sort(out)
        return table.concat(out, ",")
    end

    local borrowed = { books = { cloud1 = { id = "cloud1", title = "Another Book", authors = { "Other" },
        metadata_source = "calibre" } } }

    it("gives books their own titles back when the cloud entry they shared is gone", function()
        linkedToOneEntry()
        assert.are.equal("Another Book", titlesOf(Scanner.scanLocalBooks(borrowed)))
        assert.are.equal("Hallmarked,Martian,Ready", titlesOf(Scanner.getCachedLocalBooks({ books = {} })))
    end)

    it("does not reuse a borrowed title in a later scan", function()
        linkedToOneEntry()
        Scanner.scanLocalBooks(borrowed)
        assert.are.equal("Hallmarked,Martian,Ready", titlesOf(Scanner.scanLocalBooks({ books = {} })))
    end)

    it("reads every book again when the saved list is from an older version", function()
        local paths = linkedToOneEntry()
        Scanner.scanLocalBooks({ books = {} })
        -- What an affected install has saved: one merged record, no version, no cloud link left.
        local cache_path = Settings.getNimbusDir() .. "/local_books_cache.json"
        local saved = Settings.readJsonCache(cache_path)
        local stuck
        for _, b in ipairs(saved.books) do
            if b.local_path == paths[1] then stuck = b end
        end
        stuck.title = "Another Book"
        stuck.all_local_paths = paths
        Settings.writeJsonCache(cache_path, { saved_at = saved.saved_at, books = { stuck } })
        Scanner._mem_cache = nil
        assert.is_false(Scanner.hasCachedLocalBooks())
        assert.are.equal("Hallmarked,Martian,Ready", titlesOf(Scanner.getCachedLocalBooks({ books = {} })))
        assert.is_true(Scanner.hasCachedLocalBooks())
    end)

    it("identifies supported book formats case-insensitively", function()
        assert.is_true(Scanner.isBookFile("book.epub"))
        assert.is_true(Scanner.isBookFile("BOOK.EPUB"))
        assert.is_true(Scanner.isBookFile("paper.pdf"))
        assert.is_true(Scanner.isBookFile("comic.cbz"))
        assert.is_false(Scanner.isBookFile("cover.jpg"))
        assert.is_false(Scanner.isBookFile("metadata.epub.lua"))
        assert.is_false(Scanner.isBookFile("notes.sdr"))
        assert.is_false(Scanner.isBookFile(""))
        assert.is_false(Scanner.isBookFile(nil))
    end)

    it("reads metadata from .sdr sidecar files", function()
        local book_path = tmp_root .. "/christmas.epub"
        local sdr_dir = tmp_root .. "/christmas.sdr"
        mkdir_p(sdr_dir)
        Settings.writeLuaTable(sdr_dir .. "/metadata.epub.lua", {
            doc_props = {
                title = "A Christmas Carol",
                authors = "Charles Dickens",
                language = "en",
            },
            percent_finished = 0.42,
            partial_md5_checksum = "abc123md5",
        })

        local meta = Scanner.readSidecarMeta(book_path)
        assert.are.equal("A Christmas Carol", meta.title)
        assert.are.equal("Charles Dickens", meta.authors)
        assert.are.equal("en", meta.language)
        assert.are.equal(0.42, meta.percent)
        assert.are.equal("reading", meta.status)
        assert.are.equal("abc123md5", meta.partial_md5)
    end)

    it("scans directories recursively while skipping .sdr and hidden folders", function()
        mkdir_p(tmp_root .. "/sub")
        mkdir_p(tmp_root .. "/book1.sdr")
        mkdir_p(tmp_root .. "/.hidden")

        write_bytes(tmp_root .. "/book1.epub", "epub-bytes")
        write_bytes(tmp_root .. "/sub/book2.pdf", "pdf-bytes")
        write_bytes(tmp_root .. "/sub/cover.jpg", "jpg-bytes")
        write_bytes(tmp_root .. "/book1.sdr/ignored.epub", "should-skip")
        write_bytes(tmp_root .. "/.hidden/secret.epub", "should-skip")

        local seen, out = {}, {}
        Scanner.scanDirectory(tmp_root, seen, out)
        table.sort(out)

        assert.are.equal(2, #out)
        assert.are.equal(tmp_root .. "/book1.epub", out[1])
        assert.are.equal(tmp_root .. "/sub/book2.pdf", out[2])
    end)

    it("skips a folder it is not allowed to open", function()
        mkdir_p(tmp_root .. "/locked")
        write_bytes(tmp_root .. "/book.epub", "epub-bytes")

        local real_dir = lfs.dir
        lfs.dir = function(path)
            if path == tmp_root .. "/locked" then error("cannot open " .. path .. ": Permission denied") end
            return real_dir(path)
        end
        local out = {}
        local ok, err = pcall(Scanner.scanDirectory, tmp_root, {}, out)
        lfs.dir = real_dir

        assert.is_true(ok, tostring(err))
        assert.are.equal(1, #out)
    end)

    it("does not let the home or download folder widen the chosen book folder", function()
        local storage = tmp_root .. "/storage"
        mkdir_p(storage .. "/Books")
        mkdir_p(storage .. "/Other")
        local previous = _G.G_reader_settings
        local home_dir
        _G.G_reader_settings = { readSetting = function(_, key) if key == "home_dir" then return home_dir end end }
        local function roots(cfg)
            Settings.save(cfg)
            return table.concat(Scanner.getEffectiveBooksDirs(), "|")
        end

        local ok, err = pcall(function()
            home_dir = storage
            assert.are.equal(storage .. "/Books",
                roots({ custom_books_dirs = { storage .. "/Books" }, download_dir = storage }))

            -- A folder beside the chosen one is still scanned.
            home_dir = storage .. "/Other"
            assert.are.equal(storage .. "/Books|" .. storage .. "/Other",
                roots({ custom_books_dirs = { storage .. "/Books" }, download_dir = storage .. "/Books" }))

            -- With no chosen folder, the home folder takes its place.
            home_dir = storage .. "/Books"
            assert.are.equal(storage .. "/Books", roots({ download_dir = storage }))
            home_dir = storage
            assert.are.equal(storage, roots({ download_dir = storage }))

            -- A chosen folder that is gone does not hide the others.
            assert.are.equal(storage, roots({ custom_books_dirs = { storage .. "/Gone" }, download_dir = storage }))
        end)
        _G.G_reader_settings = previous
        assert.is_true(ok, tostring(err))
    end)

    it("scans local books and matches against cloud catalog", function()
        mkdir_p(tmp_root .. "/library/cloud_book.sdr")
        local cloud_book = tmp_root .. "/library/cloud_book.epub"
        local local_only = tmp_root .. "/library/local_only.epub"

        write_bytes(cloud_book, "cloud-book-content-12345")
        write_bytes(local_only, "local-only-content-67890")

        Settings.writeLuaTable(tmp_root .. "/library/cloud_book.sdr/metadata.epub.lua", {
            doc_props = {
                title = "Cloud Matched Book",
                authors = "Author One",
            },
            percent_finished = 0.5,
            partial_md5_checksum = "matched_pmd5_1",
        })

        Settings.save({
            provider = "gdrive",
            custom_books_dirs = { tmp_root .. "/library" },
        })

        local catalog = {
            books = {
                ["cloud-id-1"] = {
                    id = "cloud-id-1",
                    title = "Cloud Matched Book",
                    authors = "Author One",
                    hashes = { partial_md5 = "matched_pmd5_1" },
                },
            },
        }

        local scanned = Scanner.scanLocalBooks(catalog)
        assert.are.equal(2, #scanned)

        local by_path = {}
        for _, b in ipairs(scanned) do
            by_path[b.local_path] = b
        end

        assert.is_true(by_path[cloud_book].is_in_cloud)
        assert.are.equal("cloud-id-1", by_path[cloud_book].cloud_id)
        assert.are.equal("Cloud Matched Book", by_path[cloud_book].title)
        assert.are.equal("Author One", by_path[cloud_book].authors)

        assert.is_false(by_path[local_only].is_in_cloud)
        assert.is_nil(by_path[local_only].cloud_id)
        assert.are.equal("local_only", by_path[local_only].title)
        assert.are.equal("epub", by_path[local_only].format)
    end)

    it("deduplicates duplicate local copies of the same book and keeps canonical filename", function()
        mkdir_p(tmp_root .. "/dups")
        local copy1 = tmp_root .. "/dups/Gone Girl (1).epub"
        local canonical = tmp_root .. "/dups/Gone Girl.epub"
        write_bytes(copy1, "identical-gone-girl-bytes-12345")
        write_bytes(canonical, "identical-gone-girl-bytes-12345")

        Settings.save({
            provider = "gdrive",
            custom_books_dirs = { tmp_root .. "/dups" },
        })

        local scanned = Scanner.scanLocalBooks({ books = {} })
        assert.are.equal(1, #scanned)
        assert.are.equal("Gone Girl.epub", scanned[1].filename)
        assert.are.equal("Gone Girl", scanned[1].title)
        assert.are.equal(2, #scanned[1].all_local_paths)
    end)

    it("lists folders first and books directly inside the current folder", function()
        mkdir_p(tmp_root .. "/tree/Sci-Fi")
        mkdir_p(tmp_root .. "/tree/EmptyFolder")
        write_bytes(tmp_root .. "/tree/RootBook.epub", "root-book-bytes")
        write_bytes(tmp_root .. "/tree/Sci-Fi/Dune.epub", "dune-book-bytes")

        Settings.save({
            provider = "none",
            custom_books_dirs = { tmp_root .. "/tree" },
        })
        local scanned = Scanner.scanLocalBooks({ books = {} })
        local root_view = Scanner.listFolderContents(nil, scanned, { tmp_root .. "/tree" })

        assert.is_false(root_view.can_go_up)
        -- Empty folders are listed too, so they can be opened and pasted into.
        assert.are.equal(2, #root_view.folders)
        assert.are.equal("EmptyFolder", root_view.folders[1].name)
        assert.are.equal(0, root_view.folders[1].book_count)
        local scifi = root_view.folders[2]
        assert.are.equal("Sci-Fi", scifi.name)
        assert.are.equal(1, scifi.book_count)
        assert.are.equal(1, #root_view.books)
        assert.are.equal("RootBook", root_view.books[1].title)

        local sub_view = Scanner.listFolderContents(scifi.path, scanned, { tmp_root .. "/tree" })
        assert.is_true(sub_view.can_go_up)
        assert.are.equal(0, #sub_view.folders)
        assert.are.equal(1, #sub_view.books)
        assert.are.equal("Dune", sub_view.books[1].title)

        -- Verify sample_books for 2x2 folder mosaic
        assert.are.equal(1, #scifi.sample_books)
        assert.are.equal("Dune", scifi.sample_books[1].title)
    end)

    it("respects KOReader collate_mixed and reverse_collate settings and caches local books", function()
        mkdir_p(tmp_root .. "/mix/MiddleFolder")
        write_bytes(tmp_root .. "/mix/AlphaBook.epub", "alpha-bytes")
        write_bytes(tmp_root .. "/mix/MiddleFolder/Inside.epub", "inside-bytes")
        write_bytes(tmp_root .. "/mix/ZetaBook.epub", "zeta-bytes")

        Settings.save({
            provider = "none",
            custom_books_dirs = { tmp_root .. "/mix" },
        })
        local scanned = Scanner.scanLocalBooks({ books = {} })
        local cached = Scanner.getCachedLocalBooks({ books = {} })
        assert.are.equal(#scanned, #cached)

        -- Mixed sorting: AlphaBook, MiddleFolder, ZetaBook
        _G.G_reader_settings = {
            isTrue = function(_, key)
                return key == "collate_mixed"
            end,
        }
        local mixed = Scanner.listFolderContents(nil, cached, { tmp_root .. "/mix" })
        assert.are.equal(3, #mixed.items)
        assert.are.equal("AlphaBook", mixed.items[1].title)
        assert.is_true(mixed.items[2].is_folder)
        assert.are.equal("MiddleFolder", mixed.items[2].name)
        assert.are.equal("ZetaBook", mixed.items[3].title)

        -- Non-mixed + reverse: MiddleFolder first, then ZetaBook, AlphaBook
        _G.G_reader_settings = {
            isTrue = function(_, key)
                return key == "reverse_collate"
            end,
        }
        local unmixed = Scanner.listFolderContents(nil, cached, { tmp_root .. "/mix" })
        assert.is_true(unmixed.items[1].is_folder)
        assert.are.equal("ZetaBook", unmixed.items[2].title)
        assert.are.equal("AlphaBook", unmixed.items[3].title)
        _G.G_reader_settings = nil
    end)

    it("computes relative_dir and lists cloud folders hierarchically", function()
        local roots = { "/mnt/c/ko_library" }
        assert.are.equal("Beeline", Scanner.getRelativeDir("/mnt/c/ko_library/Beeline/Gone Girl.epub", roots))
        assert.are.equal("Sci-Fi/2025", Scanner.getRelativeDir("/mnt/c/ko_library/Sci-Fi/2025/Dune.epub", roots))
        assert.are.equal("", Scanner.getRelativeDir("/mnt/c/ko_library/Root.epub", roots))

        local cloud_books = {
            { id = "1", title = "Root Book", relative_dir = "" },
            { id = "2", title = "Gone Girl", relative_dir = "Beeline" },
            { id = "3", title = "Dune", relative_dir = "Sci-Fi/2025" },
        }
        local root_cloud = Scanner.listCloudFolderContents("", cloud_books)
        assert.is_false(root_cloud.can_go_up)
        assert.are.equal(2, #root_cloud.folders)
        assert.are.equal("Beeline", root_cloud.folders[1].name)
        assert.are.equal(1, root_cloud.folders[1].book_count)
        assert.are.equal("Sci-Fi", root_cloud.folders[2].name)
        assert.are.equal(1, #root_cloud.books)
        assert.are.equal("Root Book", root_cloud.books[1].title)

        local sub_cloud = Scanner.listCloudFolderContents("Beeline", cloud_books)
        assert.is_true(sub_cloud.can_go_up)
        assert.are.equal("", sub_cloud.parent_dir)
        assert.are.equal(0, #sub_cloud.folders)
        assert.are.equal(1, #sub_cloud.books)
        assert.are.equal("Gone Girl", sub_cloud.books[1].title)
    end)

    it("sorts by KOReader collate = access (last read date) including merged_progress and reverse_collate", function()
        _G.G_reader_settings = {
            readSetting = function(_, key)
                if key == "collate" then return "access" end
                return nil
            end,
            isTrue = function(_, key)
                return key == "collate_mixed"
            end,
        }
        local items = {
            { id = "a", title = "Alpha", last_read_ts = 100 },
            { id = "b", title = "Beta", last_read_ts = 50 },
            { id = "c", title = "Gamma", last_read_ts = 10 },
        }
        local merged = {
            b = { updated_at = 500 },
        }
        Scanner.sortItems(items, merged)
        assert.are.equal("Beta", items[1].title)
        assert.are.equal("Alpha", items[2].title)
        assert.are.equal("Gamma", items[3].title)

        _G.G_reader_settings.isTrue = function(_, key)
            return key == "collate_mixed" or key == "reverse_collate"
        end
        Scanner.sortItems(items, merged)
        assert.are.equal("Gamma", items[1].title)
        assert.are.equal("Alpha", items[2].title)
        assert.are.equal("Beta", items[3].title)
        _G.G_reader_settings = nil
    end)

    it("parses Calibre-style filenames with series numbers, inverted articles, and copy suffixes", function()
        local m1 = Scanner.parseFilenameMetadata("1 - Cuckoo's Calling, The - Robert Galbraith.epub")
        assert.are.equal("The Cuckoo's Calling", m1.title)
        assert.are.equal("Robert Galbraith", m1.authors)
        assert.are.equal(1, m1.series_index)

        local m2 = Scanner.parseFilenameMetadata("Frankenstein - Mary Shelley (145).epub")
        assert.are.equal("Frankenstein", m2.title)
        assert.are.equal("Mary Shelley", m2.authors)
        assert.is_nil(m2.series_index)

        local m3 = Scanner.parseFilenameMetadata("farewell to arms, A - Ernest Hemingway (194).epub")
        assert.are.equal("A farewell to arms", m3.title)
        assert.are.equal("Ernest Hemingway", m3.authors)
    end)

    it("attaches cover_etag and prefers Calibre-synced metadata on cached local books", function()
        local book_path = tmp_root .. "/cal_sync_test.epub"
        write_bytes(book_path, "dummy-epub-bytes")
        local catalog = {
            books = {
                bid_cal = {
                    id = "bid_cal",
                    title = "Updated Calibre Title",
                    authors = { "Calibre Author" },
                    series = "Updated Series",
                    series_index = 2,
                    folder = "Books/Calibre",
                    has_cover = true,
                    cover_etag = "v2_cal_999",
                    metadata_source = "calibre",
                    deleted = false,
                },
            },
        }
        Settings.writeLuaTable(Settings.getNimbusDir() .. "/local_books_cache.lua", {
            version = 2,
            books = {
                {
                    id = book_path,
                    local_path = book_path,
                    title = "Old EPUB Title",
                    authors = "Old Author",
                    series = "Old Series",
                    series_index = 1,
                },
            },
        })
        Settings.linkBook(book_path, "bid_cal")

        local cached = Scanner.getCachedLocalBooks(catalog)
        assert.are.equal(1, #cached)
        assert.are.equal("bid_cal", cached[1].cloud_id)
        assert.are.equal("v2_cal_999", cached[1].cover_etag)
        assert.are.equal("Books/Calibre", cached[1].folder)
        assert.is_true(cached[1].has_cover)
        assert.are.equal("Updated Calibre Title", cached[1].title)
        assert.are.equal("Calibre Author", cached[1].authors)
        assert.are.equal("Updated Series", cached[1].series)
        assert.are.equal(2, cached[1].series_index)
    end)

    it("shows details edited in the web app until they are undone or changed here", function()
        local BookInfo = require("nimbus_bookinfo")
        local orig_own = BookInfo.ownBooks
        local own = {}
        BookInfo.ownBooks = function() return own end
        local book_path = tmp_root .. "/The Hobit.epub"
        write_bytes(book_path, "web-edited-bytes")
        local entry = {
            id = "bid_web", title = "The Hobbit", authors = { "J. R. R. Tolkien" }, folder = "Books/Hobbit",
            details_updated_at = 100, details_original = { title = "The Hobit" },
        }
        local catalog = { books = { bid_web = entry } }
        Settings.linkBook(book_path, "bid_web")

        local function titles(books)
            assert.are.equal(1, #books)
            return books[1].title, books[1].authors
        end
        local orig_dirs = Scanner.getEffectiveBooksDirs
        Scanner.getEffectiveBooksDirs = function() return { tmp_root } end
        local ok, err = pcall(function()
            local title, authors = titles(Scanner.scanLocalBooks(catalog))
            assert.are.equal("The Hobbit", title)
            assert.are.equal("J. R. R. Tolkien", authors)
            assert.are.equal("The Hobbit", (titles(Scanner.getCachedLocalBooks(catalog))))

            -- A newer change on this device wins over the web app's.
            own = { bid_web = { details = { updated_at = 200, value = { title = "Mine" } } } }
            assert.are.equal("The Hobit", (titles(Scanner.getCachedLocalBooks(catalog))))
            own = {}
            assert.are.equal("The Hobbit", (titles(Scanner.getCachedLocalBooks(catalog))))

            -- Undone in the web app: back to what the book itself says.
            entry.title, entry.details_original = "The Hobit", nil
            assert.are.equal("The Hobit", (titles(Scanner.getCachedLocalBooks(catalog))))
        end)
        BookInfo.ownBooks = orig_own
        Scanner.getEffectiveBooksDirs = orig_dirs
        if not ok then error(err, 0) end
    end)

    it("registerDownloadedBook and unregisterLocalBook incrementally update cache and links", function()
        Scanner.invalidateCache()
        local series_book = tmp_root .. "/The Expanse/Leviathan Wakes.epub"
        mkdir_p(tmp_root .. "/The Expanse")
        write_bytes(series_book, "leviathan-wakes-content")

        local cat_entry = {
            id = "cid_leviathan",
            title = "Leviathan Wakes",
            authors = { "James S.A. Corey" },
            series = "The Expanse",
            series_index = 1,
            relative_dir = "The Expanse",
            has_cover = true,
            cover_etag = "v2_lw_123",
            hashes = { partial_md5 = "md5_lw_test" },
        }

        local item = Scanner.registerDownloadedBook(series_book, cat_entry)
        assert.is_not_nil(item)
        assert.are.equal("cid_leviathan", item.cloud_id)
        assert.are.equal("Leviathan Wakes", item.title)
        assert.are.equal(series_book, item.local_path)
        assert.are.equal("The Expanse", item.series)
        assert.is_true(item.is_in_cloud)

        local links = Settings.loadBookLinks()
        assert.are.equal("cid_leviathan", links.by_path[series_book])

        local cached = Scanner.getCachedLocalBooks()
        assert.are.equal(1, #cached)
        assert.are.equal("cid_leviathan", cached[1].cloud_id)

        -- Unregister removes from cache and links
        Scanner.unregisterLocalBook(series_book, "cid_leviathan")
        local cached_after = Scanner.getCachedLocalBooks()
        assert.are.equal(0, #cached_after)
        local links_after = Settings.loadBookLinks()
        assert.is_nil(links_after.by_path[series_book])
    end)

    it("drops cloud status when the catalog is empty and restores it on switching back", function()
        mkdir_p(tmp_root .. "/switch")
        local book_path = tmp_root .. "/switch/Dune.epub"
        write_bytes(book_path, "dune-switch-bytes")
        Settings.save({ provider = "gdrive", custom_books_dirs = { tmp_root .. "/switch" } })

        local full = {
            version = 1,
            books = { c1 = { id = "c1", title = "Dune", folder = "Books/Dune [c1]" } },
        }
        Settings.linkBook(book_path, "c1")
        assert.is_true(Scanner.scanLocalBooks(full)[1].is_in_cloud)

        -- Cleared cache after a switch, then a new cloud with nothing in it.
        for _, empty in ipairs({ { books = {} }, { version = 1, books = {} } }) do
            Scanner.getCachedLocalBooks(full)
            local cached = Scanner.getCachedLocalBooks(empty)[1]
            assert.is_false(cached.is_in_cloud)
            assert.is_nil(cached.cloud_id)
            assert.is_nil(cached.folder)
            assert.are.equal(book_path, cached.id)

            local scanned = Scanner.scanLocalBooks(empty)[1]
            assert.is_false(scanned.is_in_cloud)
            assert.is_nil(scanned.cloud_id)
        end

        assert.are.equal("c1", Scanner.getCachedLocalBooks(full)[1].cloud_id)
    end)

    it("points a folder's books at the copy inside that folder", function()
        local shared = { title = "Red Rising", local_path = "/lib/Saga/rr.epub",
            all_local_paths = { "/lib/Saga/rr.epub", "/lib/test/Saga/rr.epub" } }
        local elsewhere = { title = "Dune", local_path = "/lib/dune.epub" }

        local inside = Scanner.booksInDir({ shared, elsewhere }, "/lib/test")
        assert.are.equal(1, #inside)
        assert.are.equal("/lib/test/Saga/rr.epub", inside[1].local_path)
        assert.are.equal("test/Saga", Scanner.getRelativeDir(inside[1].local_path, { "/lib" }))
        assert.are.equal("/lib/Saga/rr.epub", shared.local_path)
        assert.are.equal(0, #Scanner.booksInDir({ shared }, ""))
    end)
end)
