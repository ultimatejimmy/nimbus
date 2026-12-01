-- nimbus_clipboard_test.lua
-- Cut / copy / paste engine, and what the library shows afterwards.

local lfs = require("libs/libkoreader-lfs")
local Clipboard = require("nimbus_clipboard")
local Scanner = require("nimbus_scanner")
local Settings = require("nimbus_settings")

local ROOT = "tests/tmp/clipboard"

local function sh(cmd) os.execute(cmd) end
local function write_file(path, content)
    local f = assert(io.open(path, "wb"))
    f:write(content)
    f:close()
end
local function read_file(path)
    local f = io.open(path, "rb")
    if not f then return nil end
    local s = f:read("*a")
    f:close()
    return s
end
local function exists(p) return lfs.attributes(p, "mode") ~= nil end
local function quote(p) return "'" .. p .. "'" end

--- Replaces KOReader's file manager and bookkeeping with recorders that run real mv/cp.
local function with_fake_koreader(fn)
    local names = { "apps/filemanager/filemanager", "docsettings", "readhistory", "readcollection" }
    local saved = {}
    for _, n in ipairs(names) do saved[n] = package.loaded[n] end
    local log = {}
    local FileManager = {
        moveFile = function(_, from, to) return os.execute("mv " .. quote(from) .. " " .. quote(to)) == 0 end,
        copyRecursive = function(_, from, to) return os.execute("cp -r " .. quote(from) .. " " .. quote(to)) == 0 end,
    }
    package.loaded["apps/filemanager/filemanager"] = FileManager
    package.loaded["docsettings"] = {
        updateLocation = function(from, to, copy) table.insert(log, { "sidecar", from, to, copy }) end,
    }
    package.loaded["readhistory"] = {
        updateItem = function(_, from, to) table.insert(log, { "history", from, to }) end,
        updateItemsByPath = function(_, from, to) table.insert(log, { "history_dir", from, to }) end,
    }
    package.loaded["readcollection"] = {
        updateItem = function() end,
        updateItemsByPath = function() end,
    }
    local ok, err = pcall(fn, FileManager, log)
    Clipboard.clear()
    for _, n in ipairs(names) do package.loaded[n] = saved[n] end
    if not ok then error(err, 0) end
end

local function paste(dir, choice, apply_all)
    local result, asked = nil, {}
    Clipboard.paste(dir, function(conflict, remaining, reply)
        table.insert(asked, { conflict = conflict, remaining = remaining })
        reply(choice, apply_all)
    end, function(r) result = r end)
    return result, asked
end

describe("clipboard paste", function()
    before_each(function()
        sh("rm -rf " .. ROOT .. " && mkdir -p " .. ROOT .. "/From/Series " .. ROOT .. "/To")
        write_file(ROOT .. "/From/A.epub", "a-from")
        write_file(ROOT .. "/From/B.epub", "b-from")
        write_file(ROOT .. "/From/Series/C.epub", "c-from")
    end)

    it("moves files and folders and clears the clipboard", function()
        with_fake_koreader(function(_, log)
            assert.is_true(Clipboard.set("cut", { ROOT .. "/From/A.epub", ROOT .. "/From/Series" }))
            local folders, files = Clipboard.counts(Clipboard.get())
            assert.are.equal(1, folders)
            assert.are.equal(1, files)
            local result = paste(ROOT .. "/To")
            assert.are.equal(2, #result.ops)
            assert.is_true(exists(ROOT .. "/To/A.epub"))
            assert.is_true(exists(ROOT .. "/To/Series/C.epub"))
            assert.is_false(exists(ROOT .. "/From/A.epub"))
            assert.is_nil(Clipboard.get())
            assert.are.equal("sidecar", log[1][1])
            assert.are.equal(false, log[1][4])
        end)
    end)

    it("copies and leaves the originals", function()
        with_fake_koreader(function(_, log)
            Clipboard.set("copy", { ROOT .. "/From/A.epub" })
            paste(ROOT .. "/To")
            assert.is_true(exists(ROOT .. "/From/A.epub"))
            assert.is_true(exists(ROOT .. "/To/A.epub"))
            assert.are.equal(1, #log) -- sidecar copied; history untouched
        end)
    end)

    it("refuses the same folder and a folder inside itself", function()
        with_fake_koreader(function()
            Clipboard.set("cut", { ROOT .. "/From/Series" })
            local state = Clipboard.get()
            local ok, why = Clipboard.canPasteInto(state, ROOT .. "/From")
            assert.is_false(ok)
            assert.are.equal("same", why)
            ok, why = Clipboard.canPasteInto(state, ROOT .. "/From/Series")
            assert.is_false(ok)
            assert.are.equal("inside", why)
            assert.is_true(Clipboard.canPasteInto(state, ROOT .. "/To"))
        end)
    end)

    it("keeps both under a numbered name", function()
        with_fake_koreader(function()
            write_file(ROOT .. "/To/A.epub", "a-to")
            Clipboard.set("cut", { ROOT .. "/From/A.epub" })
            local result, asked = paste(ROOT .. "/To", "keep")
            assert.are.equal(1, #asked)
            assert.is_true(asked[1].conflict.can_replace)
            assert.are.equal("a-to", read_file(ROOT .. "/To/A.epub"))
            assert.are.equal("a-from", read_file(ROOT .. "/To/A (2).epub"))
            assert.are.equal(ROOT .. "/To/A (2).epub", result.ops[1].to)
        end)
    end)

    it("replaces once for all remaining conflicts", function()
        with_fake_koreader(function()
            write_file(ROOT .. "/To/A.epub", "a-to")
            write_file(ROOT .. "/To/B.epub", "b-to")
            Clipboard.set("cut", { ROOT .. "/From/A.epub", ROOT .. "/From/B.epub" })
            local result, asked = paste(ROOT .. "/To", "replace", true)
            assert.are.equal(1, #asked)
            assert.are.equal(1, asked[1].remaining)
            assert.are.equal("a-from", read_file(ROOT .. "/To/A.epub"))
            assert.are.equal("b-from", read_file(ROOT .. "/To/B.epub"))
            assert.is_true(result.ops[2].replaced)
        end)
    end)

    it("never replaces a folder", function()
        with_fake_koreader(function()
            sh("mkdir -p " .. ROOT .. "/To/Series && echo keep > " .. ROOT .. "/To/Series/Keep.epub")
            Clipboard.set("cut", { ROOT .. "/From/Series" })
            local result, asked = paste(ROOT .. "/To", "replace")
            assert.is_false(asked[1].conflict.can_replace)
            assert.are.equal(0, #result.ops)
            assert.are.equal(1, result.skipped)
            assert.is_true(exists(ROOT .. "/To/Series/Keep.epub"))
            assert.is_true(exists(ROOT .. "/From/Series/C.epub"))
        end)
    end)

    it("keeps skipped and cancelled items on the clipboard", function()
        with_fake_koreader(function()
            write_file(ROOT .. "/To/A.epub", "a-to")
            Clipboard.set("cut", { ROOT .. "/From/A.epub", ROOT .. "/From/B.epub" })
            local result = paste(ROOT .. "/To", "cancel")
            assert.is_true(result.canceled)
            assert.are.equal(2, #Clipboard.get().entries)
            result = paste(ROOT .. "/To", "skip")
            assert.are.equal(1, #result.ops)
            assert.are.equal(1, #Clipboard.get().entries)
        end)
    end)

    it("reports each item before moving it and can stop between items", function()
        with_fake_koreader(function()
            Clipboard.set("cut", { ROOT .. "/From/A.epub", ROOT .. "/From/B.epub" })
            local seen, waiting, result = {}, nil, nil
            Clipboard.paste(ROOT .. "/To", function() end, function(r) result = r end, function(info, proceed)
                table.insert(seen, info.name .. " " .. info.index .. "/" .. info.total)
                waiting = proceed
            end)
            assert.are.equal("A.epub 1/2", seen[1])
            assert.is_false(exists(ROOT .. "/To/A.epub")) -- nothing moves until told to
            waiting()
            assert.is_true(exists(ROOT .. "/To/A.epub"))
            assert.are.equal("B.epub 2/2", seen[2])
            waiting(false)
            assert.is_true(result.canceled)
            assert.are.equal(1, #result.ops)
            assert.is_true(exists(ROOT .. "/From/B.epub"))
            assert.are.equal("B.epub", Clipboard.get().entries[1].name)
        end)
    end)

    it("stays in step with the file manager's own clipboard", function()
        with_fake_koreader(function(FileManager)
            local fm = {}
            FileManager.instance = fm
            Clipboard.set("cut", { ROOT .. "/From/A.epub" })
            assert.are.equal(ROOT .. "/From/A.epub", fm.clipboard)
            fm.clipboard = nil -- pasted there
            assert.is_nil(Clipboard.get())
            fm.clipboard, fm.cutfile = ROOT .. "/From/B.epub", false -- copied there
            local state = Clipboard.get()
            assert.are.equal("copy", state.mode)
            assert.are.equal("B.epub", state.entries[1].name)
            Clipboard.set("cut", { ROOT .. "/From/A.epub", ROOT .. "/From/B.epub" })
            assert.is_nil(fm.clipboard)
            assert.are.equal(2, #Clipboard.get().entries)
        end)
    end)
end)

describe("library after paste", function()
    local lib = ROOT .. "/lib"

    before_each(function()
        sh("rm -rf " .. ROOT .. " && mkdir -p " .. lib .. "/From " .. lib .. "/To " .. lib .. "/Empty/Nested " .. lib .. "/Photos")
        write_file(lib .. "/From/A.epub", "a-from")
        write_file(lib .. "/Photos/pic.jpg", "jpg")
        Settings.clearCache()
        Scanner.invalidateCache()
        Scanner.registerDownloadedBook(lib .. "/From/A.epub", { id = "cid_a", title = "A" })
    end)

    local function names(listing)
        local out = {}
        for _, f in ipairs(listing.folders) do out[f.name] = f.book_count end
        return out
    end

    it("lists empty folders but not folders holding only other files", function()
        local listing = Scanner.listFolderContents(lib, Scanner._mem_cache, { lib }, {})
        local folders = names(listing)
        assert.are.equal(0, folders["Empty"])
        assert.are.equal(0, folders["To"])
        assert.are.equal(1, folders["From"])
        assert.is_nil(folders["Photos"])
    end)

    it("moves the cloud link along with a moved folder", function()
        os.execute("mv " .. lib .. "/From " .. lib .. "/To/From")
        Scanner.applyPaste({ { from = lib .. "/From", to = lib .. "/To/From", is_dir = true } }, "cut")
        local moved = lib .. "/To/From/A.epub"
        assert.are.equal(moved, Scanner._mem_cache[1].local_path)
        local links = Settings.loadBookLinks()
        assert.are.equal("cid_a", links.by_path[moved])
        assert.are.equal(moved, links.by_id["cid_a"])
        assert.is_nil(links.by_path[lib .. "/From/A.epub"])
    end)

    it("shows a copy in both folders", function()
        os.execute("cp " .. lib .. "/From/A.epub " .. lib .. "/To/A.epub")
        Scanner.applyPaste({ { from = lib .. "/From/A.epub", to = lib .. "/To/A.epub" } }, "copy")
        local in_to = Scanner.listFolderContents(lib .. "/To", Scanner._mem_cache, { lib }, {})
        assert.are.equal(1, #in_to.books)
        assert.are.equal(lib .. "/To/A.epub", in_to.books[1].local_path)
        local in_from = Scanner.listFolderContents(lib .. "/From", Scanner._mem_cache, { lib }, {})
        assert.are.equal(lib .. "/From/A.epub", in_from.books[1].local_path)
        assert.are.equal("cid_a", Settings.loadBookLinks().by_path[lib .. "/To/A.epub"])
    end)
end)
