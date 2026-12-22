--[[--
nimbus_cloud_gdrive.lua
Google Drive v3 hierarchical CloudFS driver for nimbus.koplugin.
--]]

local ok_ltn, ltn12 = pcall(require, "ltn12")
local _ = require("gettext")
local Constants = require("nimbus_constants")
local OAuth = require("nimbus_cloud_oauth")
local Http = require("nimbus_http")

local GDrive = {}

local DRIVE_API = "https://www.googleapis.com/drive/v3"
local DRIVE_UPLOAD = "https://www.googleapis.com/upload/drive/v3"

local _folder_cache = {} -- normalized_path -> file_id
-- Ids seen to work in this process. Others were saved by an earlier job, and their folder may have
-- been deleted since.
local _live = { root = true }
local _on_change = nil

function GDrive.clearFolderCache()
    _folder_cache, _live, _on_change = {}, { root = true }, nil
end

--- Starts from folders found by an earlier job. on_change(folders) is called when they change.
function GDrive.restoreFolders(folders, on_change)
    _folder_cache, _live, _on_change = folders, { root = true }, on_change
end

local function foldersChanged()
    if _on_change then _on_change(_folder_cache) end
end

local function rememberFolder(path, id)
    _live[id] = true
    if _folder_cache[path] == id then return end
    _folder_cache[path] = id
    foldersChanged()
end

local function normalizePath(path)
    if not path or path == "" or path == "/" then return "" end
    local p = tostring(path):gsub("\\", "/"):gsub("^/+", ""):gsub("/+$", ""):gsub("/+", "/")
    return p
end

local function splitPath(path)
    local p = normalizePath(path)
    if p == "" then return "", "" end
    local dir, name = p:match("^(.*)/([^/]+)$")
    if not dir then return "", p end
    return dir, name
end

local function escapeQuery(str)
    return tostring(str or ""):gsub("\\", "\\\\"):gsub("'", "\\'")
end

local function withToken(creds, cb)
    local slot = (creds and creds.token_slot) or Constants.CLOUD_PROVIDERS.GDRIVE
    OAuth.getValidAccessToken(slot, nil, cb)
end

-- Returns the item, nil if Drive says there is none, or nil and an error if the lookup failed.
-- A failed lookup must never pass for a missing item: the catalog would read as empty.
local function findItemInParent(token, parent_id, name, is_dir)
    local mime_clause = ""
    if is_dir == true then
        mime_clause = " and mimeType = 'application/vnd.google-apps.folder'"
    elseif is_dir == false then
        mime_clause = " and mimeType != 'application/vnd.google-apps.folder'"
    end
    local q = string.format("name = '%s' and '%s' in parents and trashed = false%s",
        escapeQuery(name), escapeQuery(parent_id), mime_clause)
    local url = DRIVE_API .. "/files?q=" .. Http.urlEncode(q) .. "&fields=files(id,name,mimeType,size,modifiedTime,md5Checksum)&pageSize=5"
    local _, code, _, _, body = Http.request({
        url = url,
        method = "GET",
        headers = { ["Authorization"] = "Bearer " .. token },
    })
    if code == 200 then
        local data = Http.jsonDecode(body)
        if type(data) == "table" and type(data.files) == "table" then
            if data.files[1] then _live[parent_id] = true end
            return data.files[1]
        end
    end
    return nil, "Lookup of '" .. name .. "' failed (HTTP " .. tostring(code) .. ")", code
end

--- Something was not found in this folder. If its id came from an earlier job, checks that the
-- folder still exists; if not, forgets all folders so the caller can look them up again.
-- @return boolean whether to try again, string|nil error when the check itself failed
local function shouldLookAgain(token, parent_id, code)
    if _live[parent_id] or (code and code ~= 404) then return false end
    local _, folder_code, _, _, body = Http.request({
        url = DRIVE_API .. "/files/" .. parent_id .. "?fields=id,trashed",
        method = "GET",
        headers = { ["Authorization"] = "Bearer " .. token },
    })
    local folder = folder_code == 200 and Http.jsonDecode(body) or nil
    if folder and not folder.trashed then
        _live[parent_id] = true
        return false
    end
    if not folder and folder_code ~= 404 then
        return false, "Folder check failed (HTTP " .. tostring(folder_code) .. ")"
    end
    _folder_cache, _live = {}, { root = true }
    foldersChanged()
    return true
end

local function ensureDirSync(token, remote_dir)
    local norm = normalizePath(remote_dir)
    if norm == "" then return "root" end
    if _folder_cache[norm] then return _folder_cache[norm] end

    local parent_id = "root"
    local acc = ""
    for part in norm:gmatch("[^/]+") do
        acc = (acc == "") and part or (acc .. "/" .. part)
        if _folder_cache[acc] then
            parent_id = _folder_cache[acc]
        else
            local existing, find_err, find_code = findItemInParent(token, parent_id, part, true)
            if not existing then
                local again, check_err = shouldLookAgain(token, parent_id, find_code)
                if again then return ensureDirSync(token, remote_dir) end
                find_err = find_err or check_err
            end
            if find_err then return nil, find_err end
            if existing and existing.id then
                parent_id = existing.id
                rememberFolder(acc, parent_id)
            else
                local meta_json = Http.jsonEncode({
                    name = part,
                    mimeType = "application/vnd.google-apps.folder",
                    parents = { parent_id },
                })
                local _, code, _, _, body = Http.request({
                    url = DRIVE_API .. "/files?fields=id",
                    method = "POST",
                    headers = {
                        ["Authorization"] = "Bearer " .. token,
                        ["Content-Type"] = "application/json; charset=UTF-8",
                    },
                    body = meta_json,
                    send_once = true,
                })
                local created = Http.jsonDecode(body)
                if (code == 200 or code == 201) and created and created.id then
                    parent_id = created.id
                    rememberFolder(acc, parent_id)
                else
                    return nil, "Failed to create folder '" .. acc .. "' (HTTP " .. tostring(code) .. ")"
                end
            end
        end
    end
    return parent_id
end

--- The folder for an upload and the file already there, if any.
-- @return string|nil parent_id, table|nil existing, string|nil error
local function findUploadTarget(token, dir, name)
    local parent_id, err = ensureDirSync(token, dir)
    if not parent_id then return nil, nil, err end
    local existing, find_err, find_code = findItemInParent(token, parent_id, name, false)
    if not existing then
        local again, check_err = shouldLookAgain(token, parent_id, find_code)
        if again then return findUploadTarget(token, dir, name) end
        find_err = find_err or check_err
    end
    if find_err then return nil, nil, find_err end
    return parent_id, existing
end

local function resolveFileSync(token, remote_path)
    local dir, name = splitPath(remote_path)
    if name == "" then return nil, "Invalid remote path" end
    local parent_id = "root"
    if dir ~= "" then
        local acc = ""
        for part in dir:gmatch("[^/]+") do
            acc = (acc == "") and part or (acc .. "/" .. part)
            if _folder_cache[acc] then
                parent_id = _folder_cache[acc]
            else
                local folder, find_err, find_code = findItemInParent(token, parent_id, part, true)
                if not folder or not folder.id then
                    local again, check_err = shouldLookAgain(token, parent_id, find_code)
                    if again then return resolveFileSync(token, remote_path) end
                    return nil, find_err or check_err or "not_found"
                end
                parent_id = folder.id
                rememberFolder(acc, parent_id)
            end
        end
    end
    local item, find_err, find_code = findItemInParent(token, parent_id, name, nil)
    if not item or not item.id then
        local again, check_err = shouldLookAgain(token, parent_id, find_code)
        if again then return resolveFileSync(token, remote_path) end
        return nil, find_err or check_err or "not_found"
    end
    return item, nil, parent_id
end

-- The next byte Drive expects, from the "Range: bytes=0-N" header of a 308 reply.
local function nextResumableOffset(headers)
    local range = headers and headers["range"]
    local last = range and tonumber(range:match("bytes=%d+%-(%d+)"))
    return last and (last + 1) or 0
end

--- Sends one chunk of a resumable upload; see Http.uploadInChunks for the return values.
local function putResumableChunk(upload_url, f, offset, length, size, opts)
    local _, code, headers = Http.request({
        url = upload_url,
        method = "PUT",
        headers = {
            ["Content-Length"] = tostring(length),
            ["Content-Range"] = string.format("bytes %d-%d/%d", offset, offset + length - 1, size),
            ["Content-Type"] = "application/octet-stream",
            -- A 308 reply may carry no length; closing avoids waiting for more on a kept-alive socket.
            ["Connection"] = "close",
        },
        source = Http.makeSliceSource(f, offset, length, size, opts.on_progress, opts.is_canceled),
        total_timeout = 300,
    })
    if code == 200 or code == 201 then return true end
    if code == 308 then return nextResumableOffset(headers) end
    if not Http.isTransientCode(code) then return nil, "HTTP " .. tostring(code), false end
    -- Ask Drive how much arrived before sending anything again.
    local _, status_code, status_headers = Http.request({
        url = upload_url,
        method = "PUT",
        headers = {
            ["Content-Length"] = "0",
            ["Content-Range"] = string.format("bytes */%d", size),
            ["Connection"] = "close",
        },
    })
    if status_code == 200 or status_code == 201 then return true end
    if status_code == 308 then return nextResumableOffset(status_headers) end
    return nil, "HTTP " .. tostring(code), true
end

function GDrive.testConnection(creds, cb)
    withToken(creds, function(ok, token_or_err)
        if not ok then return cb(false, token_or_err) end
        local _, code, _, _, body = Http.request({
            url = DRIVE_API .. "/about?fields=user(displayName,emailAddress,permissionId)",
            method = "GET",
            headers = { ["Authorization"] = "Bearer " .. token_or_err },
        })
        if code == 200 then
            local data = Http.jsonDecode(body)
            local user = data and data.user or {}
            local email = user.emailAddress or user.displayName or "Google Drive"
            local id = user.permissionId or user.emailAddress
            return cb(true, email, id and ("gdrive:" .. id))
        end
        cb(false, "Google Drive connection failed (HTTP " .. tostring(code) .. ")")
    end)
end

function GDrive.ensurePath(remote_dir, creds, cb)
    withToken(creds, function(ok, token_or_err)
        if not ok then return cb(false, token_or_err) end
        local id, err = ensureDirSync(token_or_err, remote_dir)
        if id then cb(true, id) else cb(false, err) end
    end)
end

function GDrive.uploadString(remote_path, content_str, content_type, creds, cb)
    withToken(creds, function(ok, token_or_err)
        if not ok then return cb(false, token_or_err) end
        local dir, name = splitPath(remote_path)
        local parent_id, existing, err = findUploadTarget(token_or_err, dir, name)
        if not parent_id then return cb(false, err) end
        local payload = tostring(content_str or "")
        local ctype = content_type or "application/octet-stream"

        if existing and existing.id then
            local _, code, _, _, body = Http.request({
                url = DRIVE_UPLOAD .. "/files/" .. existing.id .. "?uploadType=media",
                method = "PATCH",
                headers = {
                    ["Authorization"] = "Bearer " .. token_or_err,
                    ["Content-Type"] = ctype,
                },
                body = payload,
            })
            if code == 200 or code == 201 then return cb(true) end
            return cb(false, "Upload failed (HTTP " .. tostring(code) .. "): " .. tostring(body))
        else
            local boundary = "nimbus_boundary_" .. tostring(os.time())
            local meta_json = Http.jsonEncode({ name = name, parents = { parent_id } })
            local multipart = "--" .. boundary .. "\r\n"
                .. "Content-Type: application/json; charset=UTF-8\r\n\r\n"
                .. meta_json .. "\r\n"
                .. "--" .. boundary .. "\r\n"
                .. "Content-Type: " .. ctype .. "\r\n\r\n"
                .. payload .. "\r\n"
                .. "--" .. boundary .. "--"
            local _, code, _, _, body = Http.request({
                url = DRIVE_UPLOAD .. "/files?uploadType=multipart",
                method = "POST",
                headers = {
                    ["Authorization"] = "Bearer " .. token_or_err,
                    ["Content-Type"] = "multipart/related; boundary=" .. boundary,
                },
                body = multipart,
                send_once = true,
            })
            if code == 200 or code == 201 then return cb(true) end
            return cb(false, "Upload failed (HTTP " .. tostring(code) .. "): " .. tostring(body))
        end
    end)
end

function GDrive.uploadFile(remote_path, local_path, creds, cb, opts)
    withToken(creds, function(ok, token_or_err)
        if not ok then return cb(false, token_or_err) end
        local dir, name = splitPath(remote_path)
        local parent_id, existing, err = findUploadTarget(token_or_err, dir, name)
        if not parent_id then return cb(false, err) end

        local f = io.open(local_path, "rb")
        if not f then return cb(false, "Cannot open local file: " .. tostring(local_path)) end
        local size = f:seek("end") or 0
        f:seek("set", 0)

        local init_url, init_method, meta_tbl
        if existing and existing.id then
            init_url = DRIVE_UPLOAD .. "/files/" .. existing.id .. "?uploadType=resumable"
            init_method = "PATCH"
            meta_tbl = { name = name }
        else
            init_url = DRIVE_UPLOAD .. "/files?uploadType=resumable"
            init_method = "POST"
            meta_tbl = { name = name, parents = { parent_id } }
        end

        local _, code, resp_headers, _, body = Http.request({
            url = init_url,
            method = init_method,
            headers = {
                ["Authorization"] = "Bearer " .. token_or_err,
                ["Content-Type"] = "application/json; charset=UTF-8",
                ["X-Upload-Content-Length"] = tostring(size),
            },
            body = Http.jsonEncode(meta_tbl),
        })

        local upload_url = resp_headers and (resp_headers["location"] or resp_headers["Location"])
        if (code ~= 200 and code ~= 201) or not upload_url then
            f:close()
            return cb(false, "Failed to initiate resumable upload (HTTP " .. tostring(code) .. "): " .. tostring(body))
        end

        opts = opts or {}
        if Http.shouldChunk(size) then
            local unregister = Http.onAbandon(function() f:close() end)
            local ok_up, why = Http.uploadInChunks(size, function(offset, length)
                return putResumableChunk(upload_url, f, offset, length, size, opts)
            end, opts.is_canceled)
            unregister()
            pcall(function() f:close() end)
            if opts.is_canceled and opts.is_canceled() then return cb(false, "canceled") end
            if ok_up then return cb(true) end
            return cb(false, "File upload failed (" .. tostring(why) .. ")")
        end

        local source = Http.makeFileProgressSource(f, size, opts.on_progress, opts.is_canceled)
        local _, up_code, _, _, up_body = Http.request({
            url = upload_url,
            method = "PUT",
            headers = {
                ["Content-Length"] = tostring(size),
                ["Content-Type"] = "application/octet-stream",
            },
            source = source,
            total_timeout = 300,
        })
        pcall(function() f:close() end)
        if opts.is_canceled and opts.is_canceled() then
            return cb(false, "canceled")
        end
        if up_code == 200 or up_code == 201 then
            return cb(true)
        end
        cb(false, "File upload failed (HTTP " .. tostring(up_code) .. "): " .. tostring(up_body))
    end)
end

function GDrive.downloadString(remote_path, creds, cb)
    withToken(creds, function(ok, token_or_err)
        if not ok then return cb(false, token_or_err) end
        local item, err = resolveFileSync(token_or_err, remote_path)
        if not item then return cb(false, err) end
        local etag = tostring(item.modifiedTime or "") .. ":" .. tostring(item.md5Checksum or item.size or "")
        local _, code, _, _, body = Http.request({
            url = DRIVE_API .. "/files/" .. item.id .. "?alt=media",
            method = "GET",
            headers = { ["Authorization"] = "Bearer " .. token_or_err },
        })
        if code == 200 then
            return cb(true, body, { modifiedTime = item.modifiedTime, size = tonumber(item.size), etag = etag })
        end
        cb(false, "Download failed (HTTP " .. tostring(code) .. ")")
    end)
end

function GDrive.downloadStringIfChanged(remote_path, known_etag, creds, cb)
    withToken(creds, function(ok, token_or_err)
        if not ok then return cb(false, token_or_err) end
        local item, err = resolveFileSync(token_or_err, remote_path)
        if not item then return cb(false, err) end
        local etag = tostring(item.modifiedTime or "") .. ":" .. tostring(item.md5Checksum or item.size or "")
        if known_etag and known_etag ~= "" and etag ~= ":" and etag == known_etag then
            return cb(true, nil, { not_modified = true, etag = etag, modifiedTime = item.modifiedTime, size = tonumber(item.size) })
        end
        local _, code, _, _, body = Http.request({
            url = DRIVE_API .. "/files/" .. item.id .. "?alt=media",
            method = "GET",
            headers = { ["Authorization"] = "Bearer " .. token_or_err },
        })
        if code == 200 then
            return cb(true, body, { modifiedTime = item.modifiedTime, size = tonumber(item.size), etag = etag })
        end
        cb(false, "Download failed (HTTP " .. tostring(code) .. ")")
    end)
end

function GDrive.downloadFile(remote_path, local_dest_path, creds, cb, opts)
    opts = opts or {}
    withToken(creds, function(ok, token_or_err)
        if not ok then return cb(false, token_or_err) end
        local item, err = resolveFileSync(token_or_err, remote_path)
        if not item then return cb(false, err) end
        local ok_dl, result = Http.downloadToFile({
            url = DRIVE_API .. "/files/" .. item.id .. "?alt=media",
            method = "GET",
            headers = { ["Authorization"] = "Bearer " .. token_or_err },
            total_timeout = opts.total_timeout or 300,
        }, local_dest_path, {
            expected_size = tonumber(item.size) or opts.expected_size or 0,
            on_progress = opts.on_progress,
            is_canceled = opts.is_canceled,
        })
        if ok_dl then return cb(true) end
        if result == "canceled" then return cb(false, "canceled") end
        cb(false, "Download failed (HTTP " .. tostring(result) .. ")")
    end)
end

function GDrive.listDir(remote_dir, creds, cb)
    withToken(creds, function(ok, token_or_err)
        if not ok then return cb(false, token_or_err) end
        local norm = normalizePath(remote_dir)
        local parent_id = "root"
        if norm ~= "" then
            parent_id = _folder_cache[norm]
            if not parent_id then
                local cur = "root"
                local acc = ""
                for part in norm:gmatch("[^/]+") do
                    acc = (acc == "") and part or (acc .. "/" .. part)
                    if _folder_cache[acc] then
                        cur = _folder_cache[acc]
                    else
                        local f, find_err, find_code = findItemInParent(token_or_err, cur, part, true)
                        if not f then
                            local again, check_err = shouldLookAgain(token_or_err, cur, find_code)
                            if again then return GDrive.listDir(remote_dir, creds, cb) end
                            find_err = find_err or check_err
                        end
                        if find_err then return cb(false, find_err) end
                        if not f or not f.id then
                            return cb(true, {}) -- Non-existent directory returns empty list cleanly
                        end
                        cur = f.id
                        rememberFolder(acc, cur)
                    end
                end
                parent_id = cur
            end
        end

        local entries, found_folders = {}, false
        local page_token = nil
        repeat
            local q = string.format("'%s' in parents and trashed = false", escapeQuery(parent_id))
            local url = DRIVE_API .. "/files?q=" .. Http.urlEncode(q)
                .. "&fields=nextPageToken,files(id,name,mimeType,size,modifiedTime)&pageSize=200"
            if page_token then
                url = url .. "&pageToken=" .. Http.urlEncode(page_token)
            end
            local _, code, _, _, body = Http.request({
                url = url,
                method = "GET",
                headers = { ["Authorization"] = "Bearer " .. token_or_err },
            })
            local data = code == 200 and Http.jsonDecode(body) or {}
            if #(data.files or {}) > 0 then
                _live[parent_id] = true
            else
                local again, check_err = shouldLookAgain(token_or_err, parent_id, code ~= 200 and code or nil)
                if again then return GDrive.listDir(remote_dir, creds, cb) end
                if check_err then return cb(false, check_err) end
            end
            if code ~= 200 then
                return cb(false, "List failed (HTTP " .. tostring(code) .. ")")
            end
            for _, f in ipairs(data.files or {}) do
                local is_dir = (f.mimeType == "application/vnd.google-apps.folder")
                local full_path = (norm == "") and f.name or (norm .. "/" .. f.name)
                if is_dir and not _folder_cache[full_path] then
                    _folder_cache[full_path], _live[f.id], found_folders = f.id, true, true
                end
                table.insert(entries, {
                    name = f.name,
                    path = full_path,
                    is_dir = is_dir,
                    size = tonumber(f.size) or 0,
                    mtime = f.modifiedTime,
                    file_id = f.id,
                })
            end
            page_token = data.nextPageToken
        until not page_token
        if found_folders then foldersChanged() end

        cb(true, entries)
    end)
end

function GDrive.deletePath(remote_path, creds, cb)
    withToken(creds, function(ok, token_or_err)
        if not ok then return cb(false, token_or_err) end
        local item, err = resolveFileSync(token_or_err, remote_path)
        if not item then
            if err == "not_found" then return cb(true) end
            return cb(false, err)
        end
        local _, code = Http.request({
            url = DRIVE_API .. "/files/" .. item.id,
            method = "DELETE",
            headers = { ["Authorization"] = "Bearer " .. token_or_err },
        })
        if code == 200 or code == 204 or code == 404 then
            local norm = normalizePath(remote_path)
            if norm ~= "" then
                _folder_cache[norm] = nil
                local prefix = norm .. "/"
                for k in pairs(_folder_cache) do
                    if k:sub(1, #prefix) == prefix then
                        _folder_cache[k] = nil
                    end
                end
                foldersChanged()
            end
            return cb(true)
        end
        cb(false, "Delete failed (HTTP " .. tostring(code) .. ")")
    end)
end

return GDrive
