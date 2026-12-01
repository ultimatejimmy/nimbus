--[[--
nimbus_cloud_dropbox.lua
Dropbox API v2 hierarchical CloudFS driver for nimbus.koplugin.
--]]

local ok_ltn, ltn12 = pcall(require, "ltn12")
local Constants = require("nimbus_constants")
local OAuth = require("nimbus_cloud_oauth")
local Http = require("nimbus_http")

local Dropbox = {}

local RPC_API = "https://api.dropboxapi.com/2"
local CONTENT_API = "https://content.dropboxapi.com/2"

local function normalizePath(path)
    if not path or path == "" or path == "/" then return "" end
    local p = tostring(path):gsub("\\", "/"):gsub("^/+", ""):gsub("/+$", ""):gsub("/+", "/")
    if p == "" then return "" end
    return "/" .. p
end

local function withToken(creds, cb)
    local slot = (creds and creds.token_slot) or Constants.CLOUD_PROVIDERS.DROPBOX
    OAuth.getValidAccessToken(slot, nil, cb)
end

--- Uploads through a Dropbox upload session: start, append..., finish.
local function uploadSession(token, norm_path, f, size, opts)
    local session_id = nil
    return Http.uploadInChunks(size, function(offset, length)
        local last = offset + length >= size
        local endpoint, arg
        if not session_id then
            endpoint, arg = "/files/upload_session/start", { close = false }
        elseif not last then
            endpoint = "/files/upload_session/append_v2"
            arg = { cursor = { session_id = session_id, offset = offset }, close = false }
        else
            endpoint = "/files/upload_session/finish"
            arg = {
                cursor = { session_id = session_id, offset = offset },
                commit = { path = norm_path, mode = "overwrite", mute = true },
            }
        end
        local _, code, _, _, body = Http.request({
            url = CONTENT_API .. endpoint,
            method = "POST",
            headers = {
                ["Authorization"] = "Bearer " .. token,
                ["Content-Type"] = "application/octet-stream",
                ["Content-Length"] = tostring(length),
                ["Dropbox-API-Arg"] = Http.jsonEncode(arg),
            },
            source = Http.makeSliceSource(f, offset, length, size, opts.on_progress, opts.is_canceled),
            total_timeout = 300,
        })
        if code == 200 then
            if not session_id then
                local data = Http.jsonDecode(body)
                session_id = data and data.session_id
                if not session_id then return nil, "no upload session id", false end
                return offset + length
            end
            if last then return true end
            return offset + length
        end
        if code == 409 then
            -- A lost reply can leave Dropbox ahead of us; it reports the offset it expects.
            local data = Http.jsonDecode(body)
            local err = data and data.error
            local correct = err and (err.correct_offset
                or (err.lookup_failed and err.lookup_failed.correct_offset))
            if correct then return tonumber(correct) end
        end
        return nil, "HTTP " .. tostring(code), Http.isTransientCode(code)
    end, opts.is_canceled)
end

function Dropbox.testConnection(creds, cb)
    withToken(creds, function(ok, token_or_err)
        if not ok then return cb(false, token_or_err) end
        local _, code, _, _, body = Http.request({
            url = RPC_API .. "/users/get_current_account",
            method = "POST",
            headers = { ["Authorization"] = "Bearer " .. token_or_err },
        })
        if code == 200 then
            local data = Http.jsonDecode(body)
            local label = data and (data.email or (data.name and data.name.display_name)) or "Dropbox"
            return cb(true, label)
        end
        cb(false, "Dropbox connection failed (HTTP " .. tostring(code) .. ")")
    end)
end

function Dropbox.ensurePath(remote_dir, creds, cb)
    withToken(creds, function(ok, token_or_err)
        if not ok then return cb(false, token_or_err) end
        local norm = normalizePath(remote_dir)
        if norm == "" then return cb(true, "") end
        local _, code, _, _, body = Http.request({
            url = RPC_API .. "/files/create_folder_v2",
            method = "POST",
            headers = {
                ["Authorization"] = "Bearer " .. token_or_err,
                ["Content-Type"] = "application/json",
            },
            body = Http.jsonEncode({ path = norm, autorename = false }),
        })
        -- 409 folder/conflict means it already exists
        if code == 200 or code == 409 then
            return cb(true, norm)
        end
        cb(false, "Dropbox create folder failed (HTTP " .. tostring(code) .. "): " .. tostring(body))
    end)
end

function Dropbox.uploadString(remote_path, content_str, content_type, creds, cb)
    withToken(creds, function(ok, token_or_err)
        if not ok then return cb(false, token_or_err) end
        local norm = normalizePath(remote_path)
        local _, code, _, _, body = Http.request({
            url = CONTENT_API .. "/files/upload",
            method = "POST",
            headers = {
                ["Authorization"] = "Bearer " .. token_or_err,
                ["Content-Type"] = "application/octet-stream",
                ["Dropbox-API-Arg"] = Http.jsonEncode({
                    path = norm,
                    mode = "overwrite",
                    mute = true,
                }),
            },
            body = tostring(content_str or ""),
        })
        if code == 200 then return cb(true) end
        cb(false, "Dropbox upload failed (HTTP " .. tostring(code) .. "): " .. tostring(body))
    end)
end

function Dropbox.uploadFile(remote_path, local_path, creds, cb, opts)
    opts = opts or {}
    withToken(creds, function(ok, token_or_err)
        if not ok then return cb(false, token_or_err) end
        local norm = normalizePath(remote_path)
        local f = io.open(local_path, "rb")
        if not f then return cb(false, "Cannot open local file: " .. tostring(local_path)) end
        local size = f:seek("end") or 0
        f:seek("set", 0)

        if Http.shouldChunk(size) then
            local unregister = Http.onAbandon(function() f:close() end)
            local ok_up, why = uploadSession(token_or_err, norm, f, size, opts)
            unregister()
            pcall(function() f:close() end)
            if opts.is_canceled and opts.is_canceled() then return cb(false, "canceled") end
            if ok_up then return cb(true) end
            return cb(false, "Dropbox file upload failed (" .. tostring(why) .. ")")
        end

        local _, code, _, _, body = Http.request({
            url = CONTENT_API .. "/files/upload",
            method = "POST",
            headers = {
                ["Authorization"] = "Bearer " .. token_or_err,
                ["Content-Type"] = "application/octet-stream",
                ["Content-Length"] = tostring(size),
                ["Dropbox-API-Arg"] = Http.jsonEncode({
                    path = norm,
                    mode = "overwrite",
                    mute = true,
                }),
            },
            source = Http.makeFileProgressSource(f, size, opts.on_progress, opts.is_canceled),
            total_timeout = 300,
        })
        pcall(function() f:close() end)
        if opts.is_canceled and opts.is_canceled() then return cb(false, "canceled") end
        if code == 200 then return cb(true) end
        cb(false, "Dropbox file upload failed (HTTP " .. tostring(code) .. "): " .. tostring(body))
    end)
end

function Dropbox.downloadString(remote_path, creds, cb)
    withToken(creds, function(ok, token_or_err)
        if not ok then return cb(false, token_or_err) end
        local norm = normalizePath(remote_path)
        local _, code, resp_headers, _, body = Http.request({
            url = CONTENT_API .. "/files/download",
            method = "POST",
            headers = {
                ["Authorization"] = "Bearer " .. token_or_err,
                ["Dropbox-API-Arg"] = Http.jsonEncode({ path = norm }),
            },
        })
        if code == 200 then
            local meta_raw = resp_headers and (resp_headers["dropbox-api-result"] or resp_headers["Dropbox-API-Result"])
            local meta = meta_raw and Http.jsonDecode(meta_raw)
            local etag = meta and (meta.rev or meta.content_hash)
            return cb(true, body, etag and { etag = etag } or nil)
        end
        if code == 409 then return cb(false, "not_found") end
        cb(false, "Dropbox download failed (HTTP " .. tostring(code) .. ")")
    end)
end

function Dropbox.downloadStringIfChanged(remote_path, known_etag, creds, cb)
    if not known_etag or known_etag == "" then
        return Dropbox.downloadString(remote_path, creds, cb)
    end
    withToken(creds, function(ok, token_or_err)
        if not ok then return cb(false, token_or_err) end
        local norm = normalizePath(remote_path)
        local _, m_code, _, _, m_body = Http.request({
            url = RPC_API .. "/files/get_metadata",
            method = "POST",
            headers = {
                ["Authorization"] = "Bearer " .. token_or_err,
                ["Content-Type"] = "application/json",
            },
            body = Http.jsonEncode({ path = norm }),
        })
        if m_code == 409 then return cb(false, "not_found") end
        if m_code == 200 then
            local m_data = Http.jsonDecode(m_body)
            local etag = m_data and (m_data.rev or m_data.content_hash)
            if etag and etag == known_etag then
                return cb(true, nil, { not_modified = true, etag = etag })
            end
        end
        Dropbox.downloadString(remote_path, creds, cb)
    end)
end

function Dropbox.downloadFile(remote_path, local_dest_path, creds, cb, opts)
    opts = opts or {}
    withToken(creds, function(ok, token_or_err)
        if not ok then return cb(false, token_or_err) end
        local norm = normalizePath(remote_path)
        local ok_dl, result = Http.downloadToFile({
            url = CONTENT_API .. "/files/download",
            method = "POST",
            headers = {
                ["Authorization"] = "Bearer " .. token_or_err,
                ["Dropbox-API-Arg"] = Http.jsonEncode({ path = norm }),
            },
            total_timeout = 300,
        }, local_dest_path, {
            expected_size = opts.expected_size or 0,
            on_progress = opts.on_progress,
            is_canceled = opts.is_canceled,
        })
        if ok_dl then return cb(true) end
        if result == "canceled" then return cb(false, "canceled") end
        cb(false, "Dropbox download failed (HTTP " .. tostring(result) .. ")")
    end)
end

function Dropbox.listDir(remote_dir, creds, cb)
    withToken(creds, function(ok, token_or_err)
        if not ok then return cb(false, token_or_err) end
        local norm = normalizePath(remote_dir)
        local entries = {}
        local url = RPC_API .. "/files/list_folder"
        local payload = { path = norm, recursive = false }

        while true do
            local _, code, _, _, body = Http.request({
                url = url,
                method = "POST",
                headers = {
                    ["Authorization"] = "Bearer " .. token_or_err,
                    ["Content-Type"] = "application/json",
                },
                body = Http.jsonEncode(payload),
            })
            if code == 409 then return cb(true, {}) end
            if code ~= 200 then return cb(false, "Dropbox list failed (HTTP " .. tostring(code) .. ")") end
            local data = Http.jsonDecode(body) or {}
            for _, item in ipairs(data.entries or {}) do
                local rel = (item.path_display or item.path_lower or ""):gsub("^/+", "")
                table.insert(entries, {
                    name = item.name,
                    path = rel,
                    is_dir = (item[".tag"] == "folder"),
                    size = tonumber(item.size) or 0,
                    mtime = item.server_modified,
                    file_id = item.id,
                })
            end
            if not data.has_more or not data.cursor then break end
            url = RPC_API .. "/files/list_folder/continue"
            payload = { cursor = data.cursor }
        end
        cb(true, entries)
    end)
end

function Dropbox.deletePath(remote_path, creds, cb)
    withToken(creds, function(ok, token_or_err)
        if not ok then return cb(false, token_or_err) end
        local norm = normalizePath(remote_path)
        local _, code = Http.request({
            url = RPC_API .. "/files/delete_v2",
            method = "POST",
            headers = {
                ["Authorization"] = "Bearer " .. token_or_err,
                ["Content-Type"] = "application/json",
            },
            body = Http.jsonEncode({ path = norm }),
        })
        if code == 200 or code == 409 then return cb(true) end
        cb(false, "Dropbox delete failed (HTTP " .. tostring(code) .. ")")
    end)
end

return Dropbox
