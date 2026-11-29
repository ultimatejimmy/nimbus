--[[--
nimbus_http.lua
Shared HTTP/HTTPS request, URL encoding, and streaming file source/sink helpers.
--]]

local ok_https, https = pcall(require, "ssl.https")
local ok_http, http = pcall(require, "socket.http")
local ok_socket, socket = pcall(require, "socket")
local ok_ltn, ltn12 = pcall(require, "ltn12")
local ok_su, socketutil = pcall(require, "socketutil")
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

local Http = {}

local _session_depth = 0

-- Detect Android once at module load.  On Android, KOReader's LuaSocket/LuaSec
-- build rejects the `create` parameter in client.request{} with the error
-- "http create function not permitted".  We therefore disable the non-blocking
-- socket wrapper entirely on Android; coroutines still yield *between* requests
-- via Sync._runCoroutineTask / UIManager:scheduleIn, which is sufficient there.
local _ok_device, _Device = pcall(require, "device")
local _is_android = _ok_device and _Device and _Device.isAndroid and _Device:isAndroid() or false

-- Start as false on Android so we never attempt create_fn even on the first try.
local _nonblocking_supported = not _is_android

local function getTimeNow()
    if ok_socket and socket and socket.gettime then
        return socket.gettime()
    end
    return os.time()
end

local function shouldYieldInCoroutine()
    return coroutine.running() ~= nil
end

function Http.beginSession()
    _session_depth = _session_depth + 1
end

function Http.endSession()
    if _session_depth > 0 then
        _session_depth = _session_depth - 1
    end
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
    if ok then return data end
    return nil
end

function Http.makeFileProgressSource(file_handle, total_expected, on_progress, is_canceled)
    local sent = 0
    local bytes_since_yield = 0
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
        bytes_since_yield = bytes_since_yield + #chunk
        if on_progress then
            local total = total_expected and total_expected > 0 and total_expected or sent
            on_progress(math.min(sent, total), total, "uploading")
        end
        if bytes_since_yield >= 262144 and shouldYieldInCoroutine() then
            bytes_since_yield = 0
            coroutine.yield("io_progress")
        end
        return chunk
    end
end

function Http.makeFileProgressSink(file_handle, total_expected, on_progress, is_canceled)
    local received = 0
    local bytes_since_yield = 0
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
            bytes_since_yield = bytes_since_yield + #chunk
            if on_progress then
                local total = (total_expected and total_expected > 0) and total_expected or received
                on_progress(received, total, "downloading")
            end
            if bytes_since_yield >= 262144 and shouldYieldInCoroutine() then
                bytes_since_yield = 0
                coroutine.yield("io_progress")
            end
        end
        return 1
    end
end

function Http.request(req)
    if not ok_ltn or not ltn12 then
        Logger.err("HTTP request failed: ltn12 not available")
        return nil, "ltn12 not available", nil, nil, ""
    end
    local url = req.url or ""
    local method = req.method or "GET"
    local is_ssl = url:match("^https://")
    local client = is_ssl and https or http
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

    local block_timeout = req.block_timeout or 15
    local total_timeout = req.total_timeout or 60
    -- Android: never use the create_fn non-blocking wrapper (see _is_android note above).
    local use_coro_nb = not _is_android
        and _nonblocking_supported
        and shouldYieldInCoroutine()
        and (req.non_blocking ~= false)
        and ok_socket and socket and socket.tcp

    local create_fn = nil
    if use_coro_nb then
        local start_ts = getTimeNow()
        create_fn = function()
            local raw_sock, err_s = socket.tcp()
            if not raw_sock then return nil, err_s end
            raw_sock:settimeout(0.04)
            local wrapper = {}
            local function isRetryable(err)
                return err == "timeout" or err == "wantread" or err == "wantwrite"
            end
            local function waitSlice(op_fn, ...)
                local op_start = getTimeNow()
                while true do
                    local r1, r2, r3 = op_fn(...)
                    if r1 ~= nil or not isRetryable(r2) then
                        return r1, r2, r3
                    end
                    local now_t = getTimeNow()
                    if (now_t - start_ts) >= total_timeout or (now_t - op_start) >= block_timeout then
                        return nil, "timeout", r3
                    end
                    coroutine.yield("io_wait")
                end
            end
            function wrapper:settimeout(_t) return 1 end
            function wrapper:connect(host, port) return waitSlice(raw_sock.connect, raw_sock, host, port) end
            function wrapper:send(data, i, j) return waitSlice(raw_sock.send, raw_sock, data, i, j) end
            function wrapper:receive(pattern, prefix) return waitSlice(raw_sock.receive, raw_sock, pattern, prefix) end
            function wrapper:close() return raw_sock:close() end
            function wrapper:getfd() return raw_sock.getfd and raw_sock:getfd() end
            function wrapper:setoption(...) return raw_sock.setoption and raw_sock:setoption(...) end
            return wrapper
        end
    end

    local prev_block, prev_total
    if ok_su and socketutil and socketutil.set_timeout then
        prev_block = socketutil.block_timeout
        prev_total = socketutil.total_timeout
        pcall(function()
            socketutil:set_timeout(block_timeout, total_timeout)
        end)
    end

    local ok_call, r, code, resp_headers, status = pcall(client.request, {
        url = url,
        method = req.method or "GET",
        headers = headers,
        source = source,
        sink = sink,
        create = create_fn,
    })

    if not ok_call and use_coro_nb then
        _nonblocking_supported = false
        ok_call, r, code, resp_headers, status = pcall(client.request, {
            url = url,
            method = req.method or "GET",
            headers = headers,
            source = source,
            sink = sink,
        })
    end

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
    return r, code, resp_headers, status, body_str
end

return Http
