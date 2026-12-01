-- nimbus_transfer_test.lua
-- Chunked transfers used when jobs run on the UI thread (Android, GitHub issue #6).
-- Each provider is exercised against a fake server that speaks its upload/download protocol.

local lfs = require("libs/libkoreader-lfs")
local Http = require("nimbus_http")
local Sync = require("nimbus_sync")
local OAuth = require("nimbus_cloud_oauth")
local GDrive = require("nimbus_cloud_gdrive")
local Dropbox = require("nimbus_cloud_dropbox")
local OneDrive = require("nimbus_cloud_onedrive")

local TMP = "tests/tmp/transfer"
local CHUNK = 10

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

local function exists(path)
    return lfs.attributes(path, "mode") ~= nil
end

local function drain(source)
    local parts = {}
    while true do
        local piece = source()
        if not piece then break end
        table.insert(parts, piece)
    end
    return table.concat(parts)
end

--- Runs fn with small chunks, a fake Http.request and a fake token; restores everything.
local function with_server(server, fn)
    local orig_request, orig_chunk, orig_token = Http.request, Http.CHUNK_SIZE, OAuth.getValidAccessToken
    Http.request = server
    Http.CHUNK_SIZE = CHUNK
    OAuth.getValidAccessToken = function(_, _, cb) cb(true, "token") end
    local ok, err = pcall(fn)
    Http.request, Http.CHUNK_SIZE, OAuth.getValidAccessToken = orig_request, orig_chunk, orig_token
    if not ok then error(err, 0) end
end

--- Runs fn as a cooperative (UI-thread) job, resuming it until it finishes.
local function cooperative(fn)
    local co = coroutine.create(fn)
    Http.markCooperative(co)
    while coroutine.status(co) ~= "dead" do
        local ok, err = coroutine.resume(co)
        if not ok then error(err, 0) end
    end
    Http.releaseCooperative(co)
end

--- A download server honoring Range. `faults[n]` replaces the reply to request number n.
local function range_server(content, faults, log)
    return function(req)
        table.insert(log, req.headers.Range or "none")
        local fault = faults and faults[#log]
        if fault then return fault(req) end
        local first, last = tostring(req.headers.Range):match("bytes=(%d+)%-(%d+)")
        if not first then
            req.sink(content)
            req.sink(nil)
            return 1, 200, {}
        end
        first, last = tonumber(first), math.min(tonumber(last), #content - 1)
        req.sink(content:sub(first + 1, last + 1))
        req.sink(nil)
        return 1, 206, { ["content-range"] = string.format("bytes %d-%d/%d", first, last, #content) }
    end
end

local CONTENT = "abcdefghijklmnopqrstuvwxyz0123456" -- 33 bytes: four chunks of CHUNK

describe("chunked download", function()
    local dest = TMP .. "/book.epub"
    before_each(function()
        os.execute("rm -rf " .. TMP .. " && mkdir -p " .. TMP)
    end)

    local function download(server, opts, run)
        local ok, result
        with_server(server, function()
            (run or cooperative)(function()
                ok, result = Http.downloadToFile({ url = "u", headers = {} }, dest, opts or {})
            end)
        end)
        return ok, result
    end

    it("assembles the file from Range requests", function()
        local log = {}
        local ok = download(range_server(CONTENT, nil, log))
        assert.is_true(ok)
        assert.are.equal(CONTENT, read_file(dest))
        assert.are.same({ "bytes=0-9", "bytes=10-19", "bytes=20-29", "bytes=30-39" }, log)
        assert.is_false(exists(dest .. ".part"))
    end)

    it("uses one plain request outside the UI thread", function()
        local log = {}
        local ok = download(range_server(CONTENT, nil, log), nil, function(fn) fn() end)
        assert.is_true(ok)
        assert.are.same({ "none" }, log)
        assert.are.equal(CONTENT, read_file(dest))
    end)

    it("accepts a server that ignores Range", function()
        local ok = download(function(req)
            req.sink(CONTENT)
            req.sink(nil)
            return 1, 200, {}
        end)
        assert.is_true(ok)
        assert.are.equal(CONTENT, read_file(dest))
    end)

    it("retries a failed chunk without writing the error body", function()
        local log = {}
        local ok = download(range_server(CONTENT, {
            [2] = function(req) req.sink("<html>busy</html>"); return 1, 503, {} end,
            [3] = function(req) req.sink("klm"); return nil, "timeout" end,
        }, log))
        assert.is_true(ok)
        assert.are.equal(CONTENT, read_file(dest))
        assert.are.equal(6, #log)
    end)

    it("gives up on a permanent error and keeps the existing file", function()
        write_file(dest, "old copy")
        local log = {}
        local ok, code = download(range_server(CONTENT, {
            [2] = function(req) req.sink("gone"); return 1, 404, {} end,
        }, log))
        assert.is_false(ok)
        assert.are.equal(404, code)
        assert.are.equal("old copy", read_file(dest))
        assert.is_false(exists(dest .. ".part"))
    end)

    it("stops when canceled and leaves no partial file", function()
        local log = {}
        local ok, why = download(range_server(CONTENT, nil, log), {
            is_canceled = function() return #log >= 2 end,
        })
        assert.is_false(ok)
        assert.are.equal("canceled", why)
        assert.is_false(exists(dest))
        assert.is_false(exists(dest .. ".part"))
    end)

    it("removes the partial file when the runner abandons a suspended job", function()
        local log, queue, canceled, done = {}, {}, false, false
        local serve = range_server(CONTENT, nil, log)
        with_server(function(req)
            coroutine.yield("cpu_slice") -- as the real Http.request does between chunks
            return serve(req)
        end, function()
            Sync._runCoroutineTask({ scheduleIn = function(_, _, fn) queue[#queue + 1] = fn end },
                function() return Http.downloadToFile({ url = "u", headers = {} }, dest, {}) end,
                function() return canceled end,
                function() done = true end)
            for _ = 1, 2 do table.remove(queue, 1)() end -- one chunk written, next one pending
            assert.is_true(exists(dest .. ".part"))
            canceled = true
            table.remove(queue, 1)()
        end)
        assert.is_false(done)
        assert.are.equal(0, #queue)
        assert.is_false(exists(dest))
        assert.is_false(exists(dest .. ".part"))
    end)
end)

describe("cooperative yields", function()
    it("never yields a coroutine that Sync does not run", function()
        local co = coroutine.create(function()
            assert(not Http.isCooperative())
            Sync.yield()
            return "finished"
        end)
        local ok, res = coroutine.resume(co)
        assert.is_true(ok, tostring(res))
        assert.are.equal("finished", res)
    end)
end)

describe("chunked uploads", function()
    local book = TMP .. "/upload.epub"
    before_each(function()
        os.execute("rm -rf " .. TMP .. " && mkdir -p " .. TMP)
        write_file(book, CONTENT)
    end)

    local function upload(driver, server)
        local ok, err
        local progress = {}
        with_server(server, function()
            cooperative(function()
                driver.uploadFile("Nimbus/Books/x/upload.epub", book, {}, function(o, e) ok, err = o, e end, {
                    on_progress = function(sent) table.insert(progress, sent) end,
                })
            end)
        end)
        return ok, err, progress
    end

    it("Google Drive: resumes from the offset Drive reports after a lost chunk", function()
        local stored, puts = "", {}
        local ok, err, progress = upload(GDrive, function(req)
            if req.url:find("uploadType=resumable", 1, true) then
                return 1, 200, { location = "https://session" }, "", ""
            end
            if req.url ~= "https://session" then -- folder and file lookups
                local body = (req.url:find("upload.epub", 1, true)) and '{"files":[]}' or '{"files":[{"id":"dir"}]}'
                return 1, 200, {}, "", body
            end
            local range = req.headers["Content-Range"]
            table.insert(puts, range)
            local function incomplete()
                return 1, 308, { range = "bytes=0-" .. (#stored - 1) }, "", ""
            end
            if range:match("^bytes %*/") then return incomplete() end
            local first, last, total = range:match("bytes (%d+)%-(%d+)/(%d+)")
            local data = drain(req.source)
            assert(#data == tonumber(last) - tonumber(first) + 1, "length mismatch")
            if #puts == 2 then -- connection drops after the server kept half the chunk
                stored = stored .. data:sub(1, 5)
                return nil, "closed"
            end
            assert(tonumber(first) == #stored, "gap or overlap at " .. first)
            stored = stored .. data
            if #stored == tonumber(total) then return 1, 200, {}, "", "{}" end
            return incomplete()
        end)
        assert.is_true(ok, tostring(err))
        assert.are.equal(CONTENT, stored)
        assert.are.equal("bytes */33", puts[3])
        assert.are.equal("bytes 15-24/33", puts[4])
        assert.are.equal(33, progress[#progress])
    end)

    it("Dropbox: continues from correct_offset when a reply was lost", function()
        local stored, calls = "", {}
        local ok, err = upload(Dropbox, function(req)
            local endpoint = req.url:match("/2(/.+)$")
            table.insert(calls, endpoint)
            local arg = Http.jsonDecode(req.headers["Dropbox-API-Arg"])
            local data = drain(req.source)
            if endpoint == "/files/upload_session/start" then
                stored = data
                return 1, 200, {}, "", '{"session_id":"s1"}'
            end
            if arg.cursor.offset ~= #stored then
                return 1, 409, {}, "", '{"error":{".tag":"incorrect_offset","correct_offset":' .. #stored .. "}}"
            end
            stored = stored .. data
            if #calls == 2 then return nil, "timeout" end -- stored, but the reply never arrived
            if endpoint == "/files/upload_session/finish" then
                assert(arg.commit.path == "/Nimbus/Books/x/upload.epub", "commit path")
            end
            return 1, 200, {}, "", "{}"
        end)
        assert.is_true(ok, tostring(err))
        assert.are.equal(CONTENT, stored)
        assert.are.equal("/files/upload_session/finish", calls[#calls])
    end)

    it("OneDrive: asks the session what it expects after a server error", function()
        local stored, calls = "", {}
        local ok, err = upload(OneDrive, function(req)
            if req.url:find("createUploadSession", 1, true) then
                return 1, 200, {}, "", '{"uploadUrl":"https://session"}'
            end
            if req.url ~= "https://session" then return 1, 200, {}, "", "{}" end -- folder checks
            table.insert(calls, req.method)
            local expect = function() return '{"nextExpectedRanges":["' .. #stored .. '-"]}' end
            if req.method == "GET" then return 1, 200, {}, "", expect() end
            local first, _, total = req.headers["Content-Range"]:match("bytes (%d+)%-(%d+)/(%d+)")
            local data = drain(req.source)
            if #calls == 2 then return 1, 503, {}, "", "" end
            assert(tonumber(first) == #stored, "gap or overlap at " .. first)
            stored = stored .. data
            if #stored == tonumber(total) then return 1, 201, {}, "", "{}" end
            return 1, 202, {}, "", expect()
        end)
        assert.is_true(ok, tostring(err))
        assert.are.equal(CONTENT, stored)
        assert.are.equal("GET", calls[3])
    end)

    it("stops after repeated failures", function()
        local attempts = 0
        local ok, why
        with_server(function() return nil, "timeout" end, function()
            ok, why = Http.uploadInChunks(33, function()
                attempts = attempts + 1
                return nil, "timeout", true
            end)
        end)
        assert.is_false(ok)
        assert.are.equal("timeout", why)
        assert.are.equal(Http.CHUNK_RETRIES + 1, attempts)
    end)
end)
