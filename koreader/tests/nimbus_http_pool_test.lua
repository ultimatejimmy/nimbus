-- Connection sharing, against a real HTTP server running in a child process.
local ffi = require("ffi")
local socket = require("socket")
local Http = require("nimbus_http")
local Pool = require("nimbus_http_pool")
pcall(ffi.cdef, "int fork(void); int kill(int, int); int waitpid(int, int *, int); void _exit(int);")

local SIGKILL = 9

--- Answers each path in its own way; every reply says which connection and request it was.
local function serve(listener)
    local connections = 0
    local posts = 0
    while true do
        local client = listener:accept()
        connections = connections + 1
        local requests = 0
        while client do
            local line = client:receive("*l")
            if not line then client:close() break end
            local length, method, path = 0, line:match("^(%S+) (%S+)")
            repeat
                local header = client:receive("*l")
                length = tonumber(tostring(header):lower():match("^content%-length: (%d+)")) or length
            until not header or header == ""
            local body = length > 0 and client:receive(length) or ""
            requests = requests + 1
            if method == "POST" then posts = posts + 1 end
            local reply = string.format("%d/%d/%s/%d", connections, requests, body, posts)
            local head = "HTTP/1.1 200 OK\r\n"
            if path == "/chunked" then
                client:send(head .. "Transfer-Encoding: chunked\r\n\r\n" .. string.format("%x\r\n%s\r\n0\r\n\r\n", #reply, reply))
            elseif path == "/close" then
                client:send(head .. "Connection: close\r\nContent-Length: " .. #reply .. "\r\n\r\n" .. reply)
                client:close()
                break
            elseif path == "/unchanged" then
                client:send("HTTP/1.1 304 Not Modified\r\n\r\n")
            elseif path == "/moved" then
                client:send("HTTP/1.1 302 Found\r\nLocation: /plain\r\nContent-Length: 5\r\n\r\nmoved")
            elseif path == "/drops-second" and requests > 1 then
                client:close() -- after reading the request, before any reply
                break
            elseif path == "/drops-after" then
                client:send(head .. "Content-Length: " .. #reply .. "\r\n\r\n" .. reply)
                client:close()
                break
            else
                client:send(head .. "Content-Length: " .. #reply .. "\r\n\r\n" .. reply)
            end
        end
    end
end

describe("connections shared between requests", function()
    local listener, pid, base, session

    before_each(function()
        listener = assert(socket.bind("127.0.0.1", 0))
        base = "http://127.0.0.1:" .. select(2, listener:getsockname())
        pid = ffi.C.fork()
        if pid == 0 then
            pcall(serve, listener)
            ffi.C._exit(0)
        end
        listener:close()
        session = Http.beginSession()
    end)

    after_each(function()
        Http.endSession(session)
        ffi.C.kill(pid, SIGKILL)
        ffi.C.waitpid(pid, nil, 0)
    end)

    local function get(path, extra)
        local req = { url = base .. path, method = "GET", block_timeout = 3 }
        for k, v in pairs(extra or {}) do req[k] = v end
        local _, code, _, _, body = Http.request(req)
        return code == 200 and body or code
    end

    it("uses one connection for replies of every kind", function()
        assert.are.equal("1/1//0", get("/plain"))
        assert.are.equal("1/2//0", get("/chunked"))
        assert.are.equal(304, get("/unchanged"))
        assert.are.equal("1/4/hello/1", get("/plain", { method = "POST", body = "hello" }))
        assert.are.equal("1/5//1", get("/plain"))
    end)

    it("opens a new one when the server closes it", function()
        assert.are.equal("1/1//0", get("/close"))
        assert.are.equal("2/1//0", get("/plain"))
        assert.are.equal("2/2//0", get("/drops-after"))
        socket.sleep(0.05)
        assert.are.equal("3/1//0", get("/plain"))
    end)

    it("sends a request again, whole, when a reused connection dies before replying", function()
        assert.are.equal("1/1//0", get("/plain"))
        assert.are.equal("2/1/again/2", get("/drops-second", { method = "POST", body = "again" }))
    end)

    it("never sends a send_once request on a connection that may be dead", function()
        get("/plain")
        assert.are.equal("2/1/x/1", get("/drops-second", { method = "POST", body = "x", send_once = true }))
    end)

    it("does not reuse a connection with an unread redirect on it", function()
        assert.are.equal("2/1//0", get("/moved"))
        assert.are.equal("3/1//0", get("/plain"))
    end)

    it("keeps the first connection when the redirect was read", function()
        assert.are.equal("1/2//0", get("/moved", { drop_auth_on_redirect = true }))
    end)

    it("does not keep an old connection", function()
        get("/plain")
        local limit = Pool.IDLE_LIMIT
        Pool.IDLE_LIMIT = -1
        local second = get("/plain")
        Pool.IDLE_LIMIT = limit
        assert.are.equal("2/1//0", second)
    end)

    it("leaves the parent's connection alone in a forked job", function()
        get("/plain")
        local child = ffi.C.fork()
        if child == 0 then
            Http.beginSession()
            -- The parent's connection is the only one this server will talk to at a time.
            local taken = Pool._hasIdle()
            Pool.closeAll()
            ffi.C._exit(taken and 1 or 0)
        end
        local status = ffi.new("int[1]")
        ffi.C.waitpid(child, status, 0)
        assert.are.equal(0, status[0])
        assert.are.equal("1/2//0", get("/plain"))
    end)

    it("closes everything with the session, and shares nothing outside one", function()
        get("/plain")
        Http.endSession(session)
        assert.are.equal("2/1//0", get("/plain"))
        assert.are.equal("3/1//0", get("/plain"))
        session = Http.beginSession()
    end)
end)
