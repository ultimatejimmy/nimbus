--[[--
nimbus_http_pool.lua
Keeps connections open between the requests of one sync. LuaSocket closes the connection after
every request, and setting up a new secure one takes several times longer than a small request.
--]]

local ok_https, https = pcall(require, "ssl.https")
local ok_http, http = pcall(require, "socket.http")
local ok_ltn, ltn12 = pcall(require, "ltn12")
local ok_socket, socket = pcall(require, "socket")
local ok_ffi, ffi = pcall(require, "ffi")
if ok_ffi then pcall(ffi.cdef, "int getpid(void);") end

local Pool = {}

-- Servers drop idle connections without warning, so older ones are not worth trying.
Pool.IDLE_LIMIT = 20

local _open = false
local _idle = {}      -- "https://host:port" -> { conn = connection, since = time }
local _inherited = {} -- connections of the parent process, see claim()
local _owner = nil

local function currentPid()
    if not ok_ffi then return 0 end
    local ok, pid = pcall(function() return tonumber(ffi.C.getpid()) end)
    return ok and pid or 0
end

--- A forked job starts with copies of its parent's connections. Using or closing them would break
-- the parent's, so they are only kept from being garbage collected.
local function claim()
    local pid = currentPid()
    if _owner ~= pid then
        for _, item in pairs(_idle) do table.insert(_inherited, item) end
        _idle, _owner = {}, pid
    end
end

local function closeQuietly(conn)
    pcall(function() conn:close() end)
end

--- Nothing should arrive on an idle connection. If something did, the server is closing it.
local function isQuiet(conn)
    local ok, readable = pcall(socket.select, { conn }, nil, 0)
    return ok and type(readable) == "table" and #readable == 0
end

local function takeIdle(key)
    claim()
    local item = _idle[key]
    if not item then return nil end
    _idle[key] = nil
    if socket.gettime() - item.since <= Pool.IDLE_LIMIT and isQuiet(item.conn) then return item.conn end
    closeQuietly(item.conn)
    return nil
end

local function keepIdle(key, conn)
    claim()
    if _idle[key] then closeQuietly(_idle[key].conn) end
    _idle[key] = { conn = conn, since = socket.gettime() }
end

--- What LuaSocket gets instead of a socket. Its close() does nothing: request() decides, once it
-- knows whether the whole reply was read.
local function newConnection(scheme, fresh)
    local self = { reused = false, got_reply = false }
    local inner, timeout

    function self:settimeout(...)
        timeout = { ... }
        if inner then return inner:settimeout(...) end
        return 1
    end
    function self:connect(host, port)
        self.key = scheme .. "://" .. tostring(host) .. ":" .. tostring(port)
        inner = takeIdle(self.key)
        if inner and not fresh then
            self.reused = true
            inner:settimeout(unpack(timeout or {}))
            return 1
        end
        -- The new connection takes the idle one's place.
        if inner then closeQuietly(inner) end
        local err
        -- https.tcp applies the same TLS settings as https.request.
        inner, err = (scheme == "https" and https.tcp({}) or socket.tcp)()
        if not inner then return nil, err end
        inner:settimeout(unpack(timeout or {}))
        return inner:connect(host, port)
    end
    function self:send(...) return inner:send(...) end
    function self:receive(...)
        local data, err, partial = inner:receive(...)
        if data or (partial and partial ~= "") then self.got_reply = true end
        return data, err, partial
    end
    function self:getfd() return inner:getfd() end
    function self:dirty() return inner:dirty() end
    function self:close() return 1 end
    function self:keep()
        if inner then keepIdle(self.key, inner) end
        inner = nil
    end
    function self:destroy()
        if inner then closeQuietly(inner) end
        inner = nil
    end
    return self
end

local function saysClose(value)
    return tostring(value or ""):lower():find("close", 1, true) ~= nil
end

--- True when the reply was read to its end and the server will take another request.
local function canKeep(params, code, headers, status)
    if not _open or type(code) ~= "number" or type(headers) ~= "table" then return false end
    if not tostring(status):find("^HTTP/1%.1") or saysClose(headers.connection) then return false end
    for name, value in pairs(params.headers or {}) do
        if name:lower() == "connection" and saysClose(value) then return false end
    end
    -- After following a redirect LuaSocket leaves the first reply unread.
    if headers.location and params.redirect ~= false then return false end
    if params.method == "HEAD" or code == 204 or code == 304 then return true end
    local encoding = headers["transfer-encoding"]
    if encoding and encoding ~= "identity" then return true end
    return tonumber(headers["content-length"]) ~= nil
end

--- For the tests: whether this process has a connection it could reuse.
function Pool._hasIdle()
    claim()
    return next(_idle) ~= nil
end

function Pool.open()
    _open = true
end

function Pool.closeAll()
    _open = false
    claim()
    for _, item in pairs(_idle) do closeQuietly(item.conn) end
    _idle = {}
end

--- Whether requests to this URL can share connections. False for old KOReader versions and behind
-- a proxy, where the ordinary client has to be used.
function Pool.supports(url)
    if not (_open and ok_http and ok_ltn and ok_socket and socket.select and socket.gettime) then return false end
    if http.PROXY then return false end
    if url:match("^https://") then
        return ok_https and https.tcp ~= nil and http.schemes ~= nil and http.schemes.https ~= nil
    end
    return url:match("^http://") ~= nil
end

--- Same as socket.http.request with a table.
-- @param opts table body: the text params.source sends, needed to send it again;
--   fresh: always use a new connection, for requests that must not be sent twice
-- @return the results of socket.http.request, and whether an open connection was reused
function Pool.request(params, opts)
    opts = opts or {}
    local scheme = params.url:match("^(https?)://")
    local r, code, headers, status, conn
    for attempt = 1, 2 do
        conn = nil
        local request = {}
        for k, v in pairs(params) do request[k] = v end
        if opts.body and params.source then request.source = ltn12.source.string(opts.body) end
        -- Without the scheme, LuaSocket follows a redirect with its own sockets instead of these.
        request.scheme = scheme
        request.create = function()
            if conn then conn:destroy() end
            conn = newConnection(scheme, opts.fresh or attempt > 1)
            return conn
        end
        r, code, headers, status = http.request(request)
        if conn then
            if r and canKeep(params, code, headers, status) then conn:keep() else conn:destroy() end
        end
        -- The server may have closed the connection just as it was reused. Only then is it tried
        -- again; a timeout or a cut-off reply is reported as it would be on a new connection.
        local dropped = not r and conn and conn.reused and not conn.got_reply
            and code ~= "timeout" and code ~= "wantread"
        if not dropped then break end
    end
    return r, code, headers, status, conn ~= nil and conn.reused
end

return Pool
