--[[--
nimbus_http.lua
Shared HTTP/HTTPS request, URL encoding, and streaming file source/sink helpers.
--]]

local ok_https, https = pcall(require, "ssl.https")
local ok_http, http = pcall(require, "socket.http")
local ok_ltn, ltn12 = pcall(require, "ltn12")
local ok_su, socketutil = pcall(require, "socketutil")
local ok_socket, socket = pcall(require, "socket")
local ok_json, json = pcall(require, "json")
if not ok_json or not json then
    ok_json, json = pcall(require, "dkjson")
end
local ok_log, Logger = pcall(require, "nimbus_logger")
if not ok_log or not Logger then
    Logger = {
        debug = function() end,
        warn = function() end,
        err = function() end,
        sanitizeUrl = function(u) return tostring(u or "") end,
    }
end

local Constants = require("nimbus_constants")
local Pool = require("nimbus_http_pool")
local ok_loc, Localization = pcall(require, "localization_nimbus")
local _ = (ok_loc and Localization and Localization.getHelper) and Localization:getHelper() or require("gettext")

local Http = {}

local _session_depth = 0
local _session_cache = nil
local _totals = { requests = 0, reused = 0, waited = 0 }

-- Bytes per request when a transfer is split so the UI can run between requests.
-- 1,310,720 is a multiple of both 256 KiB (Google Drive) and 320 KiB (OneDrive).
Http.CHUNK_SIZE = 1310720
Http.CHUNK_RETRIES = 2

-- A name lookup can fail for a moment, e.g. while Wi-Fi reconnects.
Http.DNS_RETRIES = 2
Http.DNS_RETRY_DELAY = 1

-- Coroutines pumped on the UI thread by Sync (Android). Only these may be yielded: a yield
-- anywhere else would suspend someone else's coroutine and never resume it.
local _cooperative = setmetatable({}, { __mode = "k" })

local function currentJob()
    local co = coroutine.running()
    return co and _cooperative[co] or nil
end

function Http.markCooperative(co)
    _cooperative[co] = { cleanups = {} }
end

function Http.isCooperative()
    return currentJob() ~= nil
end

--- Registers cleanup to run if the current job is canceled or fails while suspended.
-- @return function that unregisters the cleanup
function Http.onAbandon(fn)
    local job = currentJob()
    if not job then return function() end end
    local key = {}
    job.cleanups[key] = fn
    return function() job.cleanups[key] = nil end
end

--- Forgets a finished coroutine; with `abandoned`, runs its pending cleanups.
function Http.releaseCooperative(co, abandoned)
    local job = _cooperative[co]
    if not job then return end
    _cooperative[co] = nil
    if abandoned then
        for _, fn in pairs(job.cleanups) do pcall(fn) end
    end
end

local function now()
    return ok_socket and socket.gettime and socket.gettime() or os.time()
end

--- Starts a run of requests that share connections. Pass the result to Http.endSession.
-- @param name string|nil what the log calls it
function Http.beginSession(name)
    _session_depth = _session_depth + 1
    if _session_depth == 1 then
        _session_cache = {}
        Pool.open()
    end
    return { name = name, started = now(), requests = _totals.requests, reused = _totals.reused, waited = _totals.waited }
end

function Http.endSession(session)
    if _session_depth > 0 then
        _session_depth = _session_depth - 1
        if _session_depth == 0 then
            _session_cache = nil
            Pool.closeAll()
        end
    end
    local requests = session and session.name and _totals.requests - session.requests or 0
    if requests > 0 then
        Logger.info(string.format("%s: %.1f s, %d requests (%d on an open connection), %.1f s waiting for the network",
            session.name, now() - session.started, requests, _totals.reused - session.reused, _totals.waited - session.waited))
    end
end

--- A table for things that need fetching only once per session, or nil outside one.
function Http.sessionCache()
    return _session_cache
end

function Http.urlEncode(str)
    if not str then return "" end
    str = tostring(str)
    str = str:gsub("\n", "\r\n")
    str = str:gsub("([^%w %-%_%.%~])", function(c)
        return string.format("%%%02X", string.byte(c))
    end)
    str = str:gsub(" ", "+")
    return str
end

function Http.urlEncodePath(str)
    if not str then return "" end
    return (tostring(str):gsub("([^%w%-%_%.%~%/])", function(c)
        return string.format("%%%02X", string.byte(c))
    end))
end

function Http.makeFormData(tbl)
    local parts = {}
    for k, v in pairs(tbl or {}) do
        if v ~= nil then
            table.insert(parts, Http.urlEncode(k) .. "=" .. Http.urlEncode(v))
        end
    end
    return table.concat(parts, "&")
end

function Http.jsonEncode(val)
    if json and json.encode then return json.encode(val) end
    return "{}"
end

function Http.jsonDecode(str)
    if not str or str == "" or not json or not json.decode then return nil end
    local ok, data = pcall(json.decode, str)
    if ok then return Constants.stripJsonNulls(data) end
    return nil
end

function Http.makeFileProgressSource(file_handle, total_expected, on_progress, is_canceled)
    local sent = 0
    local finalized = false
    local chunk_size = 65536
    return function()
        if is_canceled and is_canceled() then
            return nil, "canceled"
        end
        if total_expected and total_expected > 0 and sent >= total_expected then
            if on_progress and not finalized then
                finalized = true
                on_progress(total_expected, total_expected, "finalizing")
            end
            return nil
        end
        local chunk = file_handle:read(chunk_size)
        if not chunk or #chunk == 0 then
            if on_progress and not finalized then
                finalized = true
                on_progress(total_expected or sent, total_expected or sent, "finalizing")
            end
            return nil
        end
        sent = sent + #chunk
        if on_progress then
            local total = total_expected and total_expected > 0 and total_expected or sent
            on_progress(math.min(sent, total), total, "uploading")
        end
        -- No coroutine.yield here: LuaSocket calls this source from C, and
        -- yielding across that boundary raises "attempt to yield across C-call boundary".
        return chunk
    end
end

function Http.makeFileProgressSink(file_handle, total_expected, on_progress, is_canceled)
    local received = 0
    return function(chunk, err)
        if is_canceled and is_canceled() then
            return nil, "canceled"
        end
        if chunk == nil then
            if file_handle then file_handle:close() end
            if on_progress then
                local total = (total_expected and total_expected > 0) and total_expected or received
                on_progress(total, total, "done")
            end
            return 1
        end
        if chunk ~= "" then
            file_handle:write(chunk)
            received = received + #chunk
            if on_progress then
                local total = (total_expected and total_expected > 0) and total_expected or received
                on_progress(received, total, "downloading")
            end
            -- No coroutine.yield here: this sink runs inside LuaSocket's C receive loop.
        end
        return 1
    end
end

--- True when the host name could not be looked up, so nothing was sent.
local function isLookupFailure(err)
    local text = tostring(err):lower()
    return (text:find("name resolution", 1, true)
        or text:find("name or service not known", 1, true)
        or text:find("host or service not provided", 1, true)
        or text:find("no address associated", 1, true)) ~= nil
end

--- Message for a request that got no HTTP response at all.
function Http.unreachableMessage(service)
    return string.format(_("Couldn't reach %s. Check your connection."), service)
end

--- @param opts table see Pool.request
local function clientFor(url, opts)
    local client
    if url:match("^https://") then client = ok_https and https or nil else client = ok_http and http or nil end
    if not client or not Pool.supports(url) then return client end
    return {
        request = function(params)
            local r, code, resp_headers, status, reused = Pool.request(params, opts)
            if reused then _totals.reused = _totals.reused + 1 end
            return r, code, resp_headers, status
        end,
    }
end

--- Follows a redirect without the Authorization header. LuaSocket would forward it, and
-- OneDrive's download host answers 401 to it: the redirect URL carries its own permission.
local function requestDroppingAuth(client, params, opts)
    local held = {}
    local r, code, resp_headers, status = client.request({
        url = params.url,
        method = params.method,
        headers = params.headers,
        source = params.source,
        sink = ltn12.sink.table(held),
        redirect = false,
    })
    if not r then return r, code, resp_headers, status end

    local location = resp_headers and resp_headers.location
    if location and (code == 301 or code == 302 or code == 303 or code == 307 or code == 308) then
        if location:sub(1, 1) == "/" then
            location = params.url:match("^(https?://[^/]+)") .. location
        end
        local headers = {}
        for k, v in pairs(params.headers) do
            if k:lower() ~= "authorization" then headers[k] = v end
        end
        local target = clientFor(location, opts)
        _totals.requests = _totals.requests + 1
        if not target then return nil, "unsupported redirect" end
        return target.request({ url = location, method = params.method, headers = headers, sink = params.sink })
    end

    -- No redirect: hand the response to the caller's sink.
    for _i, piece in ipairs(held) do
        if not params.sink(piece) then break end
    end
    params.sink(nil)
    return r, code, resp_headers, status
end

--- @param req table url, method, headers, body or source, sink, block_timeout, total_timeout,
-- drop_auth_on_redirect for services that redirect to a pre-authorised URL, and send_once for
-- requests that would do harm if a lost reply made us send them again
function Http.request(req)
    if not ok_ltn or not ltn12 then
        Logger.err("HTTP request failed: ltn12 not available")
        return nil, "ltn12 not available", nil, nil, ""
    end
    local url = req.url or ""
    local method = req.method or "GET"
    local is_ssl = url:match("^https://")
    if is_ssl and not ok_https then
        Logger.err("HTTP request failed: ssl.https not available")
        return nil, "ssl.https not available", nil, nil, ""
    end
    if not is_ssl and not ok_http then
        Logger.err("HTTP request failed: socket.http not available")
        return nil, "socket.http not available", nil, nil, ""
    end

    local resp_body = {}
    local sink = req.sink or ltn12.sink.table(resp_body)
    local source = req.source
    local headers = {}
    for k, v in pairs(req.headers or {}) do
        headers[k] = v
    end
    if not headers["User-Agent"] then
        headers["User-Agent"] = "Nimbus-KOReader/0.1.0"
    end
    if req.body ~= nil and not source then
        source = ltn12.source.string(req.body)
        if not headers["Content-Length"] then
            headers["Content-Length"] = tostring(#req.body)
        end
    end

    if _session_depth > 0 and not headers["Connection"] then
        headers["Connection"] = "keep-alive"
    end

    local block_timeout = req.block_timeout or 10
    local total_timeout = req.total_timeout or 30
    -- Requests block until done: LuaSocket cannot be yielded from inside. Cooperative jobs
    -- therefore yield before and after each request (outside the global timeout override) and
    -- split large transfers into several requests.
    if Http.isCooperative() then
        coroutine.yield("cpu_slice")
    end

    local prev_block, prev_total
    if ok_su and socketutil and socketutil.set_timeout then
        prev_block = socketutil.block_timeout
        prev_total = socketutil.total_timeout
        pcall(function()
            socketutil:set_timeout(block_timeout, total_timeout)
        end)
    end

    -- A source given by the caller can only be read once, so it can't be sent again either.
    local pool_opts = { body = not req.source and req.body or nil, fresh = req.source ~= nil or req.send_once }
    local client = clientFor(url, pool_opts)
    local started = now()
    local ok_call, r, code, resp_headers, status
    for attempt = 0, Http.DNS_RETRIES do
        local params = {
            url = url,
            method = req.method or "GET",
            headers = headers,
            source = source,
            sink = sink,
        }
        if req.drop_auth_on_redirect then
            ok_call, r, code, resp_headers, status = pcall(requestDroppingAuth, client, params, pool_opts)
        else
            ok_call, r, code, resp_headers, status = pcall(client.request, params)
        end
        if not ok_call or r or not isLookupFailure(code) or attempt == Http.DNS_RETRIES then break end
        Logger.warn(string.format("HTTP %s %s: %s, retrying", method, Logger.sanitizeUrl(url), tostring(code)))
        if ok_socket and socket.sleep then socket.sleep(Http.DNS_RETRY_DELAY) end
    end

    _totals.requests = _totals.requests + 1
    _totals.waited = _totals.waited + (now() - started)

    if ok_su and socketutil then
        pcall(function()
            if prev_block and prev_total and socketutil.set_timeout then
                socketutil:set_timeout(prev_block, prev_total)
            elseif socketutil.reset_timeout then
                socketutil:reset_timeout()
            end
        end)
    end

    if not ok_call then
        Logger.err(string.format("HTTP %s %s exception: %s", method, Logger.sanitizeUrl(url), tostring(r)))
        return nil, tostring(r), nil, nil, ""
    end

    if not r then
        Logger.warn(string.format("HTTP %s %s network error: %s", method, Logger.sanitizeUrl(url), tostring(code)))
    else
        Logger.debug(string.format("HTTP %s %s -> %s", method, Logger.sanitizeUrl(url), tostring(code)))
    end

    local body_str = req.sink and "" or table.concat(resp_body)
    if Http.isCooperative() then
        coroutine.yield("cpu_slice")
    end
    return r, code, resp_headers, status, body_str
end

local function copyRequest(req)
    local copy = {}
    for k, v in pairs(req) do copy[k] = v end
    copy.headers = {}
    for k, v in pairs(req.headers or {}) do copy.headers[k] = v end
    return copy
end

--- Network failures, timeouts and server errors are worth retrying.
function Http.isTransientCode(code)
    return type(code) ~= "number" or code == 408 or code == 429 or code >= 500
end

local function fetchWhole(req, f, opts)
    local request = copyRequest(req)
    request.sink = Http.makeFileProgressSink(f, opts.expected_size or 0, opts.on_progress, opts.is_canceled)
    local _, code = Http.request(request)
    return code == 200, code
end

local function fetchInRanges(req, f, opts)
    local chunk = Http.CHUNK_SIZE
    local offset, total, failures = 0, nil, 0
    while true do
        if opts.is_canceled and opts.is_canceled() then return false, "canceled" end
        -- A chunk is buffered and written only once verified, so error bodies never reach the file.
        -- More than a chunk means the server ignored Range: stream the whole file instead.
        local pieces, got, streaming = {}, 0, false
        local request = copyRequest(req)
        request.headers["Range"] = string.format("bytes=%d-%d", offset, offset + chunk - 1)
        request.sink = function(piece)
            if opts.is_canceled and opts.is_canceled() then return nil, "canceled" end
            if piece and piece ~= "" then
                got = got + #piece
                if streaming then
                    f:write(piece)
                else
                    table.insert(pieces, piece)
                    if got > chunk and offset == 0 then
                        streaming = true
                        f:seek("set", 0)
                        f:write(table.concat(pieces))
                        pieces = {}
                    end
                end
                if opts.on_progress then
                    local known = total or tonumber(opts.expected_size) or 0
                    opts.on_progress(offset + got, math.max(known, offset + got), "downloading")
                end
            end
            return 1
        end

        local r, code, resp_headers = Http.request(request)
        local advanced = false
        if r and code == 206 then
            local range = resp_headers and resp_headers["content-range"]
            local first, last, size = tostring(range):match("bytes%s+(%d+)%-(%d+)/(%S+)")
            first, last, size = tonumber(first), tonumber(last), tonumber(size)
            if not streaming and first == offset and got == last - first + 1 then
                if total and size and size ~= total then return false, "file changed during download" end
                total = total or size
                f:seek("set", offset)
                f:write(table.concat(pieces))
                offset, failures, advanced = last + 1, 0, true
                if (total and offset >= total) or (not total and got < chunk) then return true, 200 end
            end
        elseif r and code == 200 and offset == 0 then
            if not streaming then
                f:seek("set", 0)
                f:write(table.concat(pieces))
            end
            return true, code
        elseif code == 416 and offset == 0 then
            return fetchWhole(req, f, opts) -- empty file: no range can be satisfied
        elseif code == 416 and not total then
            return true, 200
        elseif code ~= 206 and not Http.isTransientCode(code) then
            return false, code
        end
        if not advanced then
            failures = failures + 1
            if streaming or failures > Http.CHUNK_RETRIES then return false, code end
        end
    end
end

--- Downloads to `dest_path` through a ".part" file, so a partial file never looks like a book.
-- Cooperative jobs fetch it in Range requests with a yield between them; others use one request.
-- @param req table Request without a sink: url, method, headers, total_timeout
-- @param opts table expected_size, on_progress, is_canceled
-- @return boolean ok, number|string HTTP code or reason
function Http.downloadToFile(req, dest_path, opts)
    opts = opts or {}
    local part_path = dest_path .. ".part"
    local f = io.open(part_path, "wb")
    if not f then return false, "Cannot write local file: " .. tostring(dest_path) end
    local function close() pcall(function() f:close() end) end
    local function discard()
        close()
        os.remove(part_path)
    end
    local unregister = Http.onAbandon(discard)
    local fetch = Http.isCooperative() and fetchInRanges or fetchWhole
    local ok, result = fetch(req, f, opts)
    unregister()
    if opts.is_canceled and opts.is_canceled() then
        discard()
        return false, "canceled"
    end
    if not ok then
        discard()
        return false, result
    end
    close()
    if not os.rename(part_path, dest_path) then
        os.remove(dest_path)
        if not os.rename(part_path, dest_path) then
            os.remove(part_path)
            return false, "Cannot write local file: " .. tostring(dest_path)
        end
    end
    return true, result
end

--- True when an upload of `size` bytes should be split so the UI can run between requests.
function Http.shouldChunk(size)
    return Http.isCooperative() and (tonumber(size) or 0) > Http.CHUNK_SIZE
end

--- ltn12 source for `length` bytes of an open file starting at `offset`.
function Http.makeSliceSource(f, offset, length, total, on_progress, is_canceled)
    f:seek("set", offset)
    local sent, finalized = 0, false
    return function()
        if is_canceled and is_canceled() then return nil, "canceled" end
        local piece = sent < length and f:read(math.min(65536, length - sent)) or nil
        if not piece or #piece == 0 then
            if on_progress and not finalized and offset + sent >= total then
                finalized = true
                on_progress(total, total, "finalizing")
            end
            return nil
        end
        sent = sent + #piece
        if on_progress then on_progress(offset + sent, total, "uploading") end
        return piece
    end
end

--- Drives an upload as consecutive chunk requests.
-- `step(offset, length)` returns true when the server has the whole file, the next offset the
-- server expects, or nil, reason, retryable.
function Http.uploadInChunks(size, step, is_canceled)
    local offset, failures = 0, 0
    while true do
        if is_canceled and is_canceled() then return false, "canceled" end
        local length = math.max(0, math.min(Http.CHUNK_SIZE, size - offset))
        local next_offset, reason, retryable = step(offset, length)
        if next_offset == true then return true end
        if next_offset and next_offset > offset then
            offset, failures = next_offset, 0
        else
            failures = failures + 1
            if (not next_offset and not retryable) or failures > Http.CHUNK_RETRIES then
                return false, reason or "upload made no progress"
            end
            offset = next_offset or offset
        end
    end
end

return Http
