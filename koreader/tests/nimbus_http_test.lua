local https = require("ssl.https")
local Http = require("nimbus_http")
local OAuth = require("nimbus_cloud_oauth")
local OneDrive = require("nimbus_cloud_onedrive")

local LOOKUP_ERROR = "temporary failure in name resolution"
local UNREACHABLE = "Couldn't reach OneDrive. Check your connection."

describe("HTTP redirects and lookup failures", function()
    local orig_request, orig_delay, orig_token = https.request, Http.DNS_RETRY_DELAY, OAuth.getValidAccessToken
    local calls

    before_each(function()
        calls = {}
        Http.DNS_RETRY_DELAY = 0
        OAuth.getValidAccessToken = function(_, _, cb) cb(true, "token") end
    end)

    after_each(function()
        https.request, Http.DNS_RETRY_DELAY, OAuth.getValidAccessToken = orig_request, orig_delay, orig_token
    end)

    --- Each reply is { code, headers, body }, or an error string for no response.
    local function serve(replies)
        https.request = function(params)
            table.insert(calls, params)
            local reply = replies[#calls] or replies[#replies]
            if type(reply) == "string" then return nil, reply end
            if reply[3] then params.sink(reply[3]) end
            params.sink(nil)
            return 1, reply[1], reply[2] or {}, "status"
        end
    end

    local function download()
        local ok, res, meta
        OneDrive.downloadString("Ebooks/_sync/catalog.json", {}, function(a, b, c) ok, res, meta = a, b, c end)
        return ok, res, meta
    end

    it("does not send the sign-in to the redirect target", function()
        serve({
            { 302, { location = "https://files.example.com/abc" }, "moved" },
            { 200, { etag = "e1" }, "content" },
        })
        local ok, body, meta = download()
        assert.is_true(ok)
        assert.are.equal("content", body)
        assert.are.equal("e1", meta.etag)
        assert.are.equal("Bearer token", calls[1].headers.Authorization)
        assert.is_false(calls[1].redirect)
        assert.are.equal("https://files.example.com/abc", calls[2].url)
        assert.is_nil(calls[2].headers.Authorization)
    end)

    it("passes a response that is not redirected through", function()
        serve({ { 200, {}, "direct" } })
        local ok, body = download()
        assert.is_true(ok)
        assert.are.equal("direct", body)
        assert.are.equal(1, #calls)
    end)

    it("retries a failed name lookup", function()
        serve({ LOOKUP_ERROR, { 200, {}, "content" } })
        local ok, body = download()
        assert.is_true(ok)
        assert.are.equal("content", body)
        assert.are.equal(2, #calls)
    end)

    it("gives up with a readable message", function()
        serve({ LOOKUP_ERROR })
        local ok, err = download()
        assert.is_false(ok)
        assert.are.equal(UNREACHABLE, err)
        assert.are.equal(1 + Http.DNS_RETRIES, #calls)
    end)

    it("does not retry other network errors", function()
        serve({ "timeout" })
        local ok, err = download()
        assert.is_false(ok)
        assert.are.equal(UNREACHABLE, err)
        assert.are.equal(1, #calls)
    end)

    it("keeps the status in HTTP errors", function()
        serve({ { 401, {}, "" } })
        local ok, err = download()
        assert.is_false(ok)
        assert.are.equal("OneDrive download failed (HTTP 401)", err)
    end)
end)
