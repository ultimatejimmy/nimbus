--[[--
nimbus_folder_memory.lua
Remembers the cloud folders under _sync between sync jobs. Each job runs in its own process, and
without this it would look the same folders up again every time.
--]]

local Settings = require("nimbus_settings")

local FolderMemory = {}

-- Bounds how long a folder renamed or moved by hand can still be used under its old path.
FolderMemory.MAX_AGE = 24 * 3600

local _saved = {} -- file path -> what was last written there

local function filePath()
    return Settings.getAccountDir() .. "/cloud_folders.json"
end

--- @param library string the provider and folder these belong to
-- @return table path -> id (or true), number when the list was started
function FolderMemory.load(library)
    local data = Settings.readJsonCache(filePath())
    local now = os.time()
    local since = type(data) == "table" and tonumber(data.saved_at)
    if not since or data.library ~= library or type(data.folders) ~= "table"
        or since > now or now - since > FolderMemory.MAX_AGE then
        return {}, now
    end
    return data.folders, since
end

--- Saves the folders at, above and below `sync_dir`; book folders are not looked up often enough.
function FolderMemory.save(library, since, sync_dir, folders)
    local kept, parts = {}, { library, tostring(since) }
    for key, value in pairs(folders) do
        -- WebDAV puts the server's address and "|" in front.
        local path = key:match("^[^|]*|(.*)$") or key
        if path == sync_dir or path:sub(1, #sync_dir + 1) == sync_dir .. "/"
            or sync_dir:sub(1, #path + 1) == path .. "/" then
            kept[key] = value
            table.insert(parts, key .. "=" .. tostring(value))
        end
    end
    table.sort(parts)
    local file, content = filePath(), table.concat(parts, "\n")
    if _saved[file] == content then return true end
    _saved[file] = content
    return Settings.writeJsonCache(file, { library = library, saved_at = since, folders = kept })
end

function FolderMemory.forget()
    _saved = {}
    os.remove(filePath())
end

return FolderMemory
