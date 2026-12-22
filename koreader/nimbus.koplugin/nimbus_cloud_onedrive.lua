--[[--
nimbus_cloud_onedrive.lua
Microsoft Graph OneDrive hierarchical CloudFS driver for nimbus.koplugin.
--]]

local ok_ltn, ltn12 = pcall(require, "ltn12")
local Constants = require("nimbus_constants")
local OAuth = require("nimbus_cloud_oauth")
local Http = require("nimbus_http")
local ok_loc, Localization = pcall(require, "localization_nimbus")
local _ = (ok_loc and Localization and Localization.getHelper) and Localization:getHelper() or require("gettext")

local OneDrive = {}

local GRAPH_API = "https://graph.microsoft.com/v1.0/me/drive"
local _known_dirs, _restored, _on_change = {}, false, nil

function OneDrive.clearFolderCache()
    _known_dirs, _restored, _on_change = {}, false, nil
end

--- Starts from folders an earlier job found or made. on_change(folders) is called when they change.
function OneDrive.restoreFolders(folders, on_change)
    _known_dirs, _restored, _on_change = folders, next(folders) ~= nil, on_change
end

local function foldersChanged()
    if _on_change then _on_change(_known_dirs) end
end

--- Forgets folders known only from an earlier job, which may have been deleted since.
-- @return boolean whether there were any
local function dropRestored()
    if not _restored then return false end
    _known_dirs, _restored = {}, false
    return true
end

local function normalizePath(path)
    if not path or path == "" or path == "/" then return "" end
    return tostring(path):gsub("\\", "/"):gsub("^/+", ""):gsub("/+$", ""):gsub("/+", "/")
end

local function splitPath(path)
    local p = normalizePath(path)
    if p == "" then return "", "" end
    local dir, name = p:match("^(.*)/([^/]+)$")
    if not dir then return "", p end
    return dir, name
end

--- `what` describes the failed action; `code` is an HTTP status, or a socket error string
-- when OneDrive was never reached.
local function failure(what, code, body)
    if type(code) ~= "number" then return Http.unreachableMessage("OneDrive") end
    local msg = what .. " (HTTP " .. code .. ")"
    if body then msg = msg .. ": " .. tostring(body) end
    return msg
end

local function withToken(creds, cb)
    local slot = (creds and creds.token_slot) or Constants.CLOUD_PROVIDERS.ONEDRIVE
    OAuth.getValidAccessToken(slot, nil, cb)
end

local function ensureDirSync(token, remote_dir)
    local norm = normalizePath(remote_dir)
    if norm == "" then return true end
    if _known_dirs[norm] then return true end
    local acc = ""
    for part in norm:gmatch("[^/]+") do
        local parent_url = (acc == "")
            and (GRAPH_API .. "/root/children")
            or (GRAPH_API .. "/root:/" .. Http.urlEncodePath(acc) .. ":/children")
        acc = (acc == "") and part or (acc .. "/" .. part)
        if not _known_dirs[acc] then
            local check_url = GRAPH_API .. "/root:/" .. Http.urlEncodePath(acc)
            local _, check_code = Http.request({
                url = check_url,
                method = "GET",
                headers = { ["Authorization"] = "Bearer " .. token },
            })
            if check_code ~= 200 then
                local _, mk_code, _, _, mk_body = Http.request({
                    url = parent_url,
                    method = "POST",
                    headers = {
                        ["Authorization"] = "Bearer " .. token,
                        ["Content-Type"] = "application/json",
                    },
                    body = Http.jsonEncode({
                        name = part,
                        folder = {},
                        ["@microsoft.graph.conflictBehavior"] = "replace",
                    }),
                })
                if mk_code ~= 200 and mk_code ~= 201 and mk_code ~= 409 then
                    return false, failure("Failed to create OneDrive folder '" .. acc .. "'", mk_code, mk_body)
                end
            end
            _known_dirs[acc] = true
            foldersChanged()
        end
    end
    return true
end

local function nextExpectedOffset(body)
    local data = Http.jsonDecode(body)
    local range = data and data.nextExpectedRanges and data.nextExpectedRanges[1]
    return range and tonumber(tostring(range):match("^(%d+)")) or nil
end

--- Sends one fragment of an upload session; see Http.uploadInChunks for the return values.
local function putSessionChunk(upload_url, f, offset, length, size, opts)
    local _, code, _, _, body = Http.request({
        url = upload_url,
        method = "PUT",
        headers = {
            ["Content-Length"] = tostring(length),
            ["Content-Range"] = string.format("bytes %d-%d/%d", offset, offset + length - 1, size),
        },
        source = Http.makeSliceSource(f, offset, length, size, opts.on_progress, opts.is_canceled),
        total_timeout = 300,
    })
    if code == 200 or code == 201 then return true end
    if code == 202 then return nextExpectedOffset(body) or (offset + length) end
    if code == 416 or Http.isTransientCode(code) then
        -- Ask the session what it still needs before sending again.
        local _, status_code, _, _, status_body = Http.request({ url = upload_url, method = "GET" })
        local expected = status_code == 200 and nextExpectedOffset(status_body) or nil
        if expected then return expected end
        return nil, "HTTP " .. tostring(code), true
    end
    return nil, "HTTP " .. tostring(code), false
end

function OneDrive.testConnection(creds, cb)
    withToken(creds, function(ok, token_or_err)
        if not ok then return cb(false, token_or_err) end
        local _, code, _, _, body = Http.request({
            url = GRAPH_API,
            method = "GET",
            headers = { ["Authorization"] = "Bearer " .. token_or_err },
        })
        if code == 200 then
            local data = Http.jsonDecode(body)
            local owner = data and data.owner and data.owner.user and data.owner.user.displayName or "OneDrive"
            return cb(true, owner, data and data.id and ("onedrive:" .. data.id))
        end
        cb(false, failure("OneDrive connection failed", code))
    end)
end

function OneDrive.ensurePath(remote_dir, creds, cb)
    withToken(creds, function(ok, token_or_err)
        if not ok then return cb(false, token_or_err) end
        local ok_dir, err = ensureDirSync(token_or_err, remote_dir)
        if ok_dir then cb(true, normalizePath(remote_dir)) else cb(false, err) end
    end)
end

function OneDrive.uploadString(remote_path, content_str, content_type, creds, cb)
    withToken(creds, function(ok, token_or_err)
        if not ok then return cb(false, token_or_err) end
        local norm = normalizePath(remote_path)
        local dir = splitPath(norm)
        local ok_dir, err = ensureDirSync(token_or_err, dir)
        if not ok_dir then return cb(false, err) end

        local url = GRAPH_API .. "/root:/" .. Http.urlEncodePath(norm) .. ":/content"
        local _, code, _, _, body = Http.request({
            url = url,
            method = "PUT",
            headers = {
                ["Authorization"] = "Bearer " .. token_or_err,
                ["Content-Type"] = content_type or "application/octet-stream",
            },
            body = tostring(content_str or ""),
        })
        if code == 200 or code == 201 then return cb(true) end
        if (code == 404 or code == 409) and dropRestored() then
            return OneDrive.uploadString(remote_path, content_str, content_type, creds, cb)
        end
        cb(false, failure("OneDrive upload failed", code, body))
    end)
end

function OneDrive.uploadFile(remote_path, local_path, creds, cb, opts)
    opts = opts or {}
    withToken(creds, function(ok, token_or_err)
        if not ok then return cb(false, token_or_err) end
        local norm = normalizePath(remote_path)
        local dir = splitPath(norm)
        dropRestored() -- a file is only read once, so there is no second try
        local ok_dir, err = ensureDirSync(token_or_err, dir)
        if not ok_dir then return cb(false, err) end

        local f = io.open(local_path, "rb")
        if not f then return cb(false, "Cannot open local file: " .. tostring(local_path)) end
        local size = f:seek("end") or 0
        f:seek("set", 0)

        -- Files up to 4 MB use a simple PUT, unless they must be split to keep the UI responsive.
        if size <= 4 * 1024 * 1024 and not Http.shouldChunk(size) then
            local _, code, _, _, body = Http.request({
                url = GRAPH_API .. "/root:/" .. Http.urlEncodePath(norm) .. ":/content",
                method = "PUT",
                headers = {
                    ["Authorization"] = "Bearer " .. token_or_err,
                    ["Content-Type"] = "application/octet-stream",
                    ["Content-Length"] = tostring(size),
                },
                source = Http.makeFileProgressSource(f, size, opts.on_progress, opts.is_canceled),
                total_timeout = 300,
            })
            pcall(function() f:close() end)
            if opts.is_canceled and opts.is_canceled() then return cb(false, "canceled") end
            if code == 200 or code == 201 then return cb(true) end
            return cb(false, failure("OneDrive upload failed", code, body))
        end

        local _, s_code, _, _, s_body = Http.request({
            url = GRAPH_API .. "/root:/" .. Http.urlEncodePath(norm) .. ":/createUploadSession",
            method = "POST",
            headers = {
                ["Authorization"] = "Bearer " .. token_or_err,
                ["Content-Type"] = "application/json",
            },
            body = Http.jsonEncode({ item = { ["@microsoft.graph.conflictBehavior"] = "replace" } }),
        })
        local s_data = Http.jsonDecode(s_body)
        if (s_code ~= 200 and s_code ~= 201) or not s_data or not s_data.uploadUrl then
            f:close()
            return cb(false, failure("OneDrive upload session failed", s_code))
        end

        local unregister = Http.onAbandon(function() f:close() end)
        local ok_up, why = Http.uploadInChunks(size, function(offset, length)
            return putSessionChunk(s_data.uploadUrl, f, offset, length, size, opts)
        end, opts.is_canceled)
        unregister()
        pcall(function() f:close() end)
        if opts.is_canceled and opts.is_canceled() then return cb(false, "canceled") end
        if ok_up then return cb(true) end
        -- "HTTP <text>" rather than "HTTP <status>" means the connection itself failed.
        if tostring(why):match("^HTTP %D") then return cb(false, Http.unreachableMessage("OneDrive")) end
        cb(false, "OneDrive chunk upload failed (" .. tostring(why) .. ")")
    end)
end

function OneDrive.downloadString(remote_path, creds, cb)
    withToken(creds, function(ok, token_or_err)
        if not ok then return cb(false, token_or_err) end
        local norm = normalizePath(remote_path)
        local _, code, resp_headers, _, body = Http.request({
            url = GRAPH_API .. "/root:/" .. Http.urlEncodePath(norm) .. ":/content",
            method = "GET",
            headers = { ["Authorization"] = "Bearer " .. token_or_err },
            drop_auth_on_redirect = true,
        })
        if code == 200 then
            local etag = resp_headers and (resp_headers["etag"] or resp_headers["ETag"])
            return cb(true, body, { etag = etag })
        end
        if code == 404 then return cb(false, "not_found") end
        cb(false, failure("OneDrive download failed", code))
    end)
end

function OneDrive.downloadStringIfChanged(remote_path, known_etag, creds, cb)
    withToken(creds, function(ok, token_or_err)
        if not ok then return cb(false, token_or_err) end
        local norm = normalizePath(remote_path)
        local headers = { ["Authorization"] = "Bearer " .. token_or_err }
        if known_etag and known_etag ~= "" then
            headers["If-None-Match"] = known_etag
        end
        local _, code, resp_headers, _, body = Http.request({
            url = GRAPH_API .. "/root:/" .. Http.urlEncodePath(norm) .. ":/content",
            method = "GET",
            headers = headers,
            drop_auth_on_redirect = true,
        })
        if code == 304 then
            return cb(true, nil, { not_modified = true, etag = known_etag })
        end
        if code == 200 then
            local etag = resp_headers and (resp_headers["etag"] or resp_headers["ETag"])
            return cb(true, body, { etag = etag })
        end
        if code == 404 then return cb(false, "not_found") end
        cb(false, failure("OneDrive download failed", code))
    end)
end

function OneDrive.downloadFile(remote_path, local_dest_path, creds, cb, opts)
    opts = opts or {}
    withToken(creds, function(ok, token_or_err)
        if not ok then return cb(false, token_or_err) end
        local norm = normalizePath(remote_path)
        local ok_dl, result = Http.downloadToFile({
            url = GRAPH_API .. "/root:/" .. Http.urlEncodePath(norm) .. ":/content",
            method = "GET",
            headers = { ["Authorization"] = "Bearer " .. token_or_err },
            total_timeout = 300,
            drop_auth_on_redirect = true,
        }, local_dest_path, {
            expected_size = opts.expected_size or 0,
            on_progress = opts.on_progress,
            is_canceled = opts.is_canceled,
        })
        if ok_dl then return cb(true) end
        if result == "canceled" then return cb(false, "canceled") end
        -- Local and consistency errors are already sentences; anything else is a status or socket error.
        local text = tostring(result)
        if text:find("^Cannot write") or text:find("^file changed") then return cb(false, text) end
        cb(false, failure("OneDrive download failed", result))
    end)
end

--- A reader for pieces of one file. The signed download link is looked up once; asking for each
-- piece by path would cost a redirect every time.
function OneDrive.openReader(remote_path, creds, cb)
    withToken(creds, function(ok, token_or_err)
        if not ok then return cb(false, token_or_err) end
        local _, code, _, _, body = Http.request({
            url = GRAPH_API .. "/root:/" .. Http.urlEncodePath(normalizePath(remote_path)),
            method = "GET",
            headers = { ["Authorization"] = "Bearer " .. token_or_err },
        })
        if code ~= 200 then return cb(false, failure("OneDrive lookup failed", code)) end
        local link = (Http.jsonDecode(body) or {})["@microsoft.graph.downloadUrl"]
        if not link then return cb(false, "OneDrive gave no download link") end
        cb(true, function(start, length, done)
            local _, range_code, _, _, data = Http.request({
                url = link,
                method = "GET",
                headers = { ["Range"] = string.format("bytes=%d-%d", start, start + length - 1) },
            })
            if range_code == 206 then return done(true, data) end
            if range_code == 200 then return done(true, data:sub(start + 1, start + length)) end
            done(false, failure("OneDrive download failed", range_code))
        end)
    end)
end

--- Copies a file inside OneDrive without downloading it. OneDrive copies in the background, so
-- this waits until the copy is there.
function OneDrive.copyFile(from_path, to_path, creds, cb)
    withToken(creds, function(ok, token_or_err)
        if not ok then return cb(false, token_or_err) end
        local to = normalizePath(to_path)
        local dir, name = to:match("^(.*)/([^/]+)$")
        dir, name = dir or "", name or to
        dropRestored()
        local ok_dir, dir_err = ensureDirSync(token_or_err, dir)
        if not ok_dir then return cb(false, dir_err) end
        local headers = { ["Authorization"] = "Bearer " .. token_or_err }
        local _, code = Http.request({
            url = GRAPH_API .. "/root:/" .. Http.urlEncodePath(normalizePath(from_path))
                .. ":/copy?@microsoft.graph.conflictBehavior=replace",
            method = "POST",
            headers = { ["Authorization"] = headers.Authorization, ["Content-Type"] = "application/json" },
            body = Http.jsonEncode({ parentReference = { path = "/drive/root:/" .. dir }, name = name }),
        })
        if code ~= 202 and code ~= 200 then return cb(false, failure("OneDrive copy failed", code)) end
        local ok_s, socket = pcall(require, "socket")
        for attempt = 1, 30 do
            local _, check = Http.request({
                url = GRAPH_API .. "/root:/" .. Http.urlEncodePath(to),
                method = "GET",
                headers = headers,
            })
            if check == 200 then return cb(true) end
            if ok_s and socket.sleep then socket.sleep(math.min(0.5 * attempt, 3)) end
        end
        cb(false, "OneDrive copy did not finish")
    end)
end

function OneDrive.listDir(remote_dir, creds, cb)
    withToken(creds, function(ok, token_or_err)
        if not ok then return cb(false, token_or_err) end
        local norm = normalizePath(remote_dir)
        local url = (norm == "")
            and (GRAPH_API .. "/root/children")
            or (GRAPH_API .. "/root:/" .. Http.urlEncodePath(norm) .. ":/children")
        local entries = {}
        while url do
            local _, code, _, _, body = Http.request({
                url = url,
                method = "GET",
                headers = { ["Authorization"] = "Bearer " .. token_or_err },
            })
            if code == 404 then return cb(true, {}) end
            if code ~= 200 then return cb(false, failure("OneDrive list failed", code)) end
            local data = Http.jsonDecode(body) or {}
            for _, item in ipairs(data.value or {}) do
                local full_path = (norm == "") and item.name or (norm .. "/" .. item.name)
                table.insert(entries, {
                    name = item.name,
                    path = full_path,
                    is_dir = item.folder ~= nil,
                    size = tonumber(item.size) or 0,
                    mtime = item.lastModifiedDateTime,
                    file_id = item.id,
                })
            end
            url = data["@odata.nextLink"]
        end
        cb(true, entries)
    end)
end

function OneDrive.deletePath(remote_path, creds, cb)
    withToken(creds, function(ok, token_or_err)
        if not ok then return cb(false, token_or_err) end
        local norm = normalizePath(remote_path)
        local _, code = Http.request({
            url = GRAPH_API .. "/root:/" .. Http.urlEncodePath(norm),
            method = "DELETE",
            headers = { ["Authorization"] = "Bearer " .. token_or_err },
        })
        if code == 200 or code == 204 or code == 404 then
            _known_dirs[norm] = nil
            local prefix = norm .. "/"
            for k in pairs(_known_dirs) do
                if k:sub(1, #prefix) == prefix then
                    _known_dirs[k] = nil
                end
            end
            foldersChanged()
            return cb(true)
        end
        cb(false, failure("OneDrive delete failed", code))
    end)
end

return OneDrive
