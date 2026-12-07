-- nimbus_regression_test.lua
-- Guards for the failures reported in GitHub issues #6-#9 (see the 26.11.30 hotfix).

local lfs = require("libs/libkoreader-lfs")

local PLUGIN_DIR = "nimbus.koplugin"
local TMP = "tests/tmp/regression"

local function write_file(path, content)
    local f = assert(io.open(path, "wb"))
    f:write(content)
    f:close()
end

local function plugin_files()
    local files = {}
    for name in lfs.dir(PLUGIN_DIR) do
        if name:sub(-4) == ".lua" then table.insert(files, name) end
    end
    table.sort(files)
    return files
end

describe("nimbus.koplugin global references", function()
    -- Standard Lua/LuaJIT names plus the KOReader globals the plugin is allowed to read.
    local ALLOWED = {}
    for name in ([[
        _G _VERSION arg assert bit collectgarbage coroutine debug dofile error
        getfenv getmetatable io ipairs jit load loadfile loadstring math module newproxy next
        os package pairs pcall print rawequal rawget rawset require select setfenv setmetatable
        string table tonumber tostring type unpack xpcall
        G_reader_settings G_defaults
    ]]):gmatch("%S+") do
        ALLOWED[name] = true
    end

    it("reads or writes no undefined global in any plugin file", function()
        local ok_bc, bc = pcall(require, "jit.bc")
        assert.is_true(ok_bc, "jit.bc is required to list global accesses")
        os.execute("mkdir -p " .. TMP)

        local problems = {}
        for _, name in ipairs(plugin_files()) do
            local chunk, err = loadfile(PLUGIN_DIR .. "/" .. name)
            assert.is_not_nil(chunk, "failed to compile " .. name .. ": " .. tostring(err))

            local listing_path = TMP .. "/bc_listing.txt"
            local out = assert(io.open(listing_path, "w"))
            bc.dump(chunk, out, true)
            out:close()

            local seen = {}
            for line in io.lines(listing_path) do
                local op, gname = line:match('(G[GS]ET)%s+%d+%s+%d+%s*;%s*"([^"]+)"')
                if op and not ALLOWED[gname] and not seen[gname] then
                    seen[gname] = true
                    table.insert(problems, name .. ": " .. op .. " " .. gname)
                end
            end
        end
        assert.are.equal(0, #problems, "undefined globals:\n  " .. table.concat(problems, "\n  "))
    end)
end)

describe("nimbus_sync.uploadBook with reading progress (issue #7)", function()
    local Cloud = require("nimbus_cloud")
    local Sync = require("nimbus_sync")
    local dir = TMP .. "/upload"
    local book = dir .. "/Upload Test.epub"
    local orig = {}

    before_each(function()
        os.execute("mkdir -p '" .. dir .. "/Upload Test.sdr'")
        write_file(book, "upload-test-book-bytes")
        -- A sidecar with progress exercises normalizeStatusForCloud, the path that crashed.
        write_file(dir .. "/Upload Test.sdr/metadata.epub.lua",
            'return { percent_finished = 0.5, summary = { status = "reading" } }\n')
        orig.isConfigured = Cloud.isConfigured
        orig.uploadFile = Cloud.uploadFile
        orig.uploadString = Cloud.uploadString
        orig.downloadString = Cloud.downloadString
        Cloud.isConfigured = function() return true end
        Cloud.uploadFile = function(_, _, cb) if cb then cb(true) end end
        Cloud.uploadString = function(_, _, _, cb) if cb then cb(true) end end
        Cloud.downloadString = function(_, cb) if cb then cb(false, "not found") end end
    end)

    after_each(function()
        Cloud.isConfigured = orig.isConfigured
        Cloud.uploadFile = orig.uploadFile
        Cloud.uploadString = orig.uploadString
        Cloud.downloadString = orig.downloadString
    end)

    it("succeeds and returns the new catalog entry", function()
        local ok_res, res
        Sync.uploadBook(book, { title = "Upload Test", authors = { "Tester" } }, nil,
            function(ok, r) ok_res, res = ok, r end,
            { catalog = { books = {} }, defer_catalog_save = true, skip_metadata_file = true })
        assert.is_true(ok_res == true, "upload failed: " .. tostring(res))
        assert.is_true(type(res) == "table" and res.id ~= nil, "no catalog entry returned")
        assert.are.equal("reading", (function()
            local st = Sync.loadLocalState()
            return st and st.progress and st.progress[res.id] and st.progress[res.id].status
        end)())
    end)

    it("says when the cloud already has the book", function()
        local catalog = { books = {} }
        local opts = { catalog = catalog, defer_catalog_save = true, skip_metadata_file = true }
        local props = { title = "Upload Test", authors = { "Tester" } }
        local first, again
        Sync.uploadBook(book, props, nil, function(_, _, skipped) first = skipped end, opts)
        Sync.uploadBook(book, props, nil, function(_, _, skipped) again = skipped end, opts)
        assert.is_true(first == nil)
        assert.is_true(again == true)
    end)
end)

describe("nimbus_http transfer callbacks (issue #6)", function()
    local Http = require("nimbus_http")

    -- LuaSocket calls sources and sinks from C. string.gsub is a C function that calls
    -- back into Lua, so it reproduces that boundary: a yield inside the callback fails.
    local function run_inside_c_callback(fn)
        local co = coroutine.create(function()
            string.gsub("x", "x", function() fn() end)
            return true
        end)
        local ok, res = coroutine.resume(co)
        return ok and res == true, res
    end

    it("progress sink writes large chunks inside a C callback without yielding", function()
        os.execute("mkdir -p " .. TMP)
        local fh = assert(io.open(TMP .. "/sink.bin", "wb"))
        local progress_calls = 0
        local sink = Http.makeFileProgressSink(fh, 3 * 262144, function() progress_calls = progress_calls + 1 end)
        local chunk = string.rep("a", 262144)
        local ok, err = run_inside_c_callback(function() sink(chunk) end)
        assert.is_true(ok, "sink yielded across a C boundary: " .. tostring(err))
        local ok2 = run_inside_c_callback(function() sink(chunk) end)
        local ok3 = run_inside_c_callback(function() sink(chunk) end)
        assert.is_true(ok2 and ok3)
        assert.is_true(progress_calls >= 3)
        sink(nil)
        assert.are.equal(3 * 262144, lfs.attributes(TMP .. "/sink.bin", "size"))
    end)

    it("progress source reads large chunks inside a C callback without yielding", function()
        os.execute("mkdir -p " .. TMP)
        write_file(TMP .. "/source.bin", string.rep("b", 3 * 262144))
        local fh = assert(io.open(TMP .. "/source.bin", "rb"))
        local source = Http.makeFileProgressSource(fh, 3 * 262144, function() end)
        local got = 0
        for _ = 1, 14 do  -- 12 chunks of 64 KiB, then EOF
            local ok, err = run_inside_c_callback(function()
                local chunk = source()
                if chunk then got = got + #chunk end
            end)
            assert.is_true(ok, "source yielded across a C boundary: " .. tostring(err))
        end
        fh:close()
        assert.are.equal(3 * 262144, got)
    end)
end)

describe("Sync.runInBackground without subprocesses (issue #6, Android)", function()
    local Sync = require("nimbus_sync")

    it("lets a transfer callback report progress from inside a C callback", function()
        local orig_ui = package.loaded["ui/uimanager"]
        local orig_can = Sync.canUseSubProcess
        local queue = {}
        package.loaded["ui/uimanager"] = {
            scheduleIn = function(_, _, fn) queue[#queue + 1] = fn end,
            forceRePaint = function() end,
        }
        Sync.canUseSubProcess = function() return false end

        local ok_res, res, reported
        Sync.runInBackground(function(report_progress)
            -- Transfers call progress from LuaSocket's C loop; string.gsub stands in for it.
            string.gsub("x", "x", function() report_progress(50, "sub", "detail") end)
            return "done"
        end, function(ok, r) ok_res, res = ok, r end, {
            user_initiated = true,
            on_progress = function(pct) reported = pct end,
        })
        local guard = 0
        while #queue > 0 and guard < 100 do
            table.remove(queue, 1)()
            guard = guard + 1
        end

        package.loaded["ui/uimanager"] = orig_ui
        Sync.canUseSubProcess = orig_can

        assert.is_true(ok_res == true, "background job failed: " .. tostring(res))
        assert.are.equal("done", res)
        assert.are.equal(50, reported)
    end)
end)

describe("offload and folder delete safety (issue #8)", function()
    local Scanner = require("nimbus_scanner")
    local Settings = require("nimbus_settings")
    local root = TMP .. "/offload"
    local inside = root .. "/Folder/Book.epub"
    local outside = root .. "/Elsewhere/Book.epub"

    before_each(function()
        os.execute("rm -rf " .. root .. " && mkdir -p " .. root .. "/Folder " .. root .. "/Elsewhere")
        Settings.clearCache()
        Scanner.invalidateCache()
        write_file(inside, "same-book")
        write_file(outside, "same-book")
        local item = Scanner.registerDownloadedBook(inside, { id = "cid_dup", title = "Book", authors = { "A", "B" } })
        item.all_local_paths = { inside, outside }
    end)

    it("stores authors as text", function()
        assert.are.equal("A, B", Scanner._mem_cache[1].authors)
    end)

    it("scopes paths to the folder and never matches everything for an empty folder", function()
        local book = Scanner._mem_cache[1]
        assert.are.same({ inside }, Scanner.localPathsOf(book, root .. "/Folder"))
        assert.are.equal(0, #Scanner.localPathsOf(book, ""))
        assert.are.equal(0, #Scanner.localPathsOf(book, root .. "/Fold"))
        assert.are.equal(2, #Scanner.localPathsOf(book))
    end)

    it("keeps the book and relinks it when another copy survives", function()
        local removed, failed = Scanner.deleteLocalFiles({ inside })
        assert.are.equal(1, #removed)
        assert.are.equal(0, #failed)
        assert.is_not_nil(lfs.attributes(outside, "mode"), "copy outside the folder must survive")
        assert.are.equal(1, #Scanner._mem_cache)
        assert.are.equal(outside, Scanner._mem_cache[1].local_path)
        local links = Settings.loadBookLinks()
        assert.is_nil(links.by_path[inside])
        assert.are.equal(outside, links.by_id["cid_dup"])
    end)

    it("forgets the book once every copy is removed", function()
        Scanner.deleteLocalFiles({ inside, outside })
        assert.are.equal(0, #Scanner._mem_cache)
        assert.is_nil(Settings.loadBookLinks().by_id["cid_dup"])
    end)

    it("reports a file it cannot remove and keeps it in the library", function()
        local real_remove = os.remove
        os.remove = function(p)
            if p == inside then return nil, "permission denied" end
            return real_remove(p)
        end
        local removed, failed = Scanner.deleteLocalFiles({ inside })
        os.remove = real_remove
        assert.are.equal(0, #removed)
        assert.are.equal(1, #failed)
        assert.are.equal(inside, Scanner._mem_cache[1].local_path)
    end)

    it("counts what a folder holds besides its books", function()
        os.execute("mkdir -p " .. root .. "/Folder/Sub/Inside.sdr " .. root .. "/Folder/.hidden")
        write_file(root .. "/Folder/Sub/Inside.sdr/metadata.epub.lua", "return {}")
        write_file(root .. "/Folder/.hidden/a", "x")
        write_file(root .. "/Folder/.DS_Store", "x")
        -- the .sdr, the hidden folder and the hidden file count once each
        assert.are.equal(3, Scanner.countFolderExtras(root .. "/Folder", { inside }))
        assert.are.equal(4, Scanner.countFolderExtras(root .. "/Folder", {}))
    end)

    it("deletes a folder with its hidden files and forgets its books", function()
        os.execute("mkdir -p " .. root .. "/Folder/Book.sdr " .. root .. "/Elsewhere")
        write_file(root .. "/Folder/Book.sdr/metadata.epub.lua", "return {}")
        write_file(root .. "/Folder/.hidden", "x")
        write_file(root .. "/Elsewhere/keep", "x")
        os.execute("ln -s ../Elsewhere " .. root .. "/Folder/link")
        assert.is_true(Scanner.deleteFolderTree(root .. "/Folder/"))
        assert.is_nil(lfs.attributes(root .. "/Folder", "mode"))
        -- a link is removed, never followed
        assert.is_not_nil(lfs.attributes(root .. "/Elsewhere/keep", "mode"))
        for _, p in ipairs(Scanner.localPathsOf(Scanner._mem_cache[1] or {})) do
            assert.is_true(p ~= inside)
        end
    end)

    it("refuses to delete the library folder or anything above it", function()
        local Settings = require("nimbus_settings")
        local cfg = Settings.load()
        local before = cfg.custom_books_dirs
        cfg.custom_books_dirs = { root .. "/Folder" }
        assert.is_false(Scanner.deleteFolderTree(root .. "/Folder"))
        assert.is_false(Scanner.deleteFolderTree(root))
        assert.is_false(Scanner.deleteFolderTree(""))
        assert.is_false(Scanner.deleteFolderTree("/"))
        cfg.custom_books_dirs = before
        assert.is_not_nil(lfs.attributes(inside, "mode"))
    end)

    it("sanitizes folder names taken from metadata", function()
        assert.are.equal("", Scanner.folderNameFromSeries(".."))
        assert.are.equal("A_B", Scanner.folderNameFromSeries("A/B"))
        assert.are.equal("a/b", Scanner.safeRelativeDir("../a/./b/.."))
    end)
end)

describe("Sync.setCloudRelativeDirs", function()
    local Sync = require("nimbus_sync")
    local Cloud = require("nimbus_cloud")

    it("renames inside a freshly loaded catalog and keeps other devices' books", function()
        local orig_ui = package.loaded["ui/uimanager"]
        local orig = {
            can = Sync.canUseSubProcess, load = Sync.loadCatalog, save = Sync.saveCatalog,
            configured = Cloud.isConfigured,
        }
        local queue = {}
        package.loaded["ui/uimanager"] = { scheduleIn = function(_, _, fn) queue[#queue + 1] = fn end }
        Sync.canUseSubProcess = function() return false end
        Cloud.isConfigured = function() return true end
        Sync.loadCatalog = function(cb)
            cb(true, { books = {
                mine = { id = "mine", relative_dir = "Old" },
                added_elsewhere = { id = "added_elsewhere", relative_dir = "Other" },
            } })
        end
        local saved
        Sync.saveCatalog = function(cat, cb) saved = cat; cb(true) end

        local ok_res, res
        Sync.setCloudRelativeDirs({ mine = "New" }, function(ok, r) ok_res, res = ok, r end)
        local guard = 0
        while #queue > 0 and guard < 100 do
            table.remove(queue, 1)()
            guard = guard + 1
        end

        package.loaded["ui/uimanager"] = orig_ui
        Sync.canUseSubProcess, Sync.loadCatalog, Sync.saveCatalog = orig.can, orig.load, orig.save
        Cloud.isConfigured = orig.configured

        assert.is_true(ok_res == true and res.ok == true, "rename failed: " .. tostring(res and res.err or res))
        assert.are.equal("New", saved.books.mine.relative_dir)
        assert.are.equal("Other", saved.books.added_elsewhere.relative_dir)
    end)
end)

describe("Sync.backfillRelativeDirs", function()
    local Sync = require("nimbus_sync")
    local Scanner = require("nimbus_scanner")

    it("leaves a book at the top level when it was moved there on purpose", function()
        local orig = Scanner.getRelativeDir
        Scanner.getRelativeDir = function() return "Old" end
        local catalog = { books = {
            never_placed = { id = "never_placed", relative_dir = "" },
            moved = { id = "moved", relative_dir = "", relative_dir_set_at = "2026-12-01T00:00:00Z" },
        } }
        Sync.backfillRelativeDirs(catalog, {
            { cloud_id = "never_placed", local_path = "/books/Old/a.epub" },
            { cloud_id = "moved", local_path = "/books/Old/b.epub" },
        })
        Scanner.getRelativeDir = orig
        assert.are.equal("Old", catalog.books.never_placed.relative_dir)
        assert.are.equal("", catalog.books.moved.relative_dir)
    end)
end)

describe("folder tile placeholders", function()
    local Covers = require("nimbus_covers")
    local names = {
        "ui/widget/container/framecontainer", "ui/widget/container/centercontainer",
        "ui/widget/horizontalgroup", "ui/widget/horizontalspan", "ui/widget/verticalgroup",
        "ui/widget/verticalspan", "ui/widget/imagewidget", "ui/geometry", "ffi/blitbuffer",
        "nimbus_ui_widgets",
    }

    -- KOReader's FrameContainer measures its child but paints width/height. Whenever the two
    -- differ, the box is centered as if it were small and then drawn outside its card.
    it("have a child that fills each fixed-size box, for 1 to 5 books without covers", function()
        local saved = {}
        for _, name in ipairs(names) do
            saved[name] = package.loaded[name]
            local kind = name:match("([^/]+)$")
            package.loaded[name] = { new = function(_, t) t.kind = kind; return t end }
        end
        package.loaded["ffi/blitbuffer"] = {}
        package.loaded["nimbus_ui_widgets"] = { getAssetPath = function(n) return n end }
        local orig_cached, orig_fetch = Covers.getCachedCoverPath, Covers.enqueueFetchCover
        Covers.getCachedCoverPath = function() return nil end
        Covers.enqueueFetchCover = function() end

        local checked, problems = 0, {}
        local function walk(node)
            if type(node) ~= "table" then return end
            if node.kind == "framecontainer" and node.width and node.height then
                checked = checked + 1
                local child = node[1] and node[1].dimen
                local edge = 2 * ((node.bordersize or 0) + (node.padding or 0))
                if not child or child.w + edge ~= node.width or child.h + edge ~= node.height then
                    table.insert(problems, node.width .. "x" .. node.height)
                end
            end
            for _, c in ipairs(node) do walk(c) end
        end
        for count = 1, 5 do
            local books = {}
            for i = 1, count do books[i] = { id = "b" .. i } end
            walk(Covers.createFolderMosaicWidget(books, 325, 460))
        end

        Covers.getCachedCoverPath, Covers.enqueueFetchCover = orig_cached, orig_fetch
        for _, name in ipairs(names) do package.loaded[name] = saved[name] end

        assert.are.equal(1 + 2 + 3 + 4 + 4, checked)
        assert.are.equal(0, #problems, "boxes whose child does not fill them: " .. table.concat(problems, ", "))
    end)
end)

describe("JSON null handling (crash opening a cloud book)", function()
    local Constants = require("nimbus_constants")
    local Settings = require("nimbus_settings")

    -- KOReader's "json" decodes null as a function. The tests run on dkjson, so mimic it.
    local function null_sentinel() end

    it("removes null sentinels at any depth", function()
        local data = Constants.stripJsonNulls({
            books = { a = { series = null_sentinel, series_index = null_sentinel, title = "T", tags = { "x" }, deleted = false } },
        })
        local a = data.books.a
        assert.is_nil(a.series)
        assert.is_nil(a.series_index)
        assert.are.equal("T", a.title)
        assert.are.equal("x", a.tags[1])
        assert.are.equal(false, a.deleted)
        assert.is_nil(Constants.stripJsonNulls(null_sentinel))
    end)

    it("reads cached catalogs without null sentinels", function()
        os.execute("mkdir -p " .. TMP)
        write_file(TMP .. "/cache.json", "{}")
        local saved = package.loaded["json"]
        package.loaded["json"] = {
            encode = function() return "{}" end,
            decode = function() return { catalog = { books = { a = { series = null_sentinel } } } } end,
        }
        local data = Settings.readJsonCache(TMP .. "/cache.json")
        package.loaded["json"] = saved
        assert.is_not_nil(data.catalog.books.a)
        assert.is_nil(data.catalog.books.a.series)
    end)
end)
