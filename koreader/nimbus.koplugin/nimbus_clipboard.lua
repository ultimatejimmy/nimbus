--[[--
nimbus_clipboard.lua
Cut / copy / paste of books and folders on the device, mirroring KOReader's file manager
(same mv/cp commands, reading data, history, collections and folder shortcuts).
Holds several items at once, and stays in step with the file manager's own one-item clipboard.
No UI here: callers supply the answer to name conflicts.
--]]

local ok_lfs, lfs = pcall(require, "libs/libkoreader-lfs")
if not ok_lfs or not lfs then
    ok_lfs, lfs = pcall(require, "lfs")
end

local Clipboard = {}

-- { mode = "cut"|"copy", entries = { { path, name, is_dir } }, source_dir, native_fm, native_path }
local _state = nil

local function normalize(path)
    return (tostring(path or ""):gsub("\\", "/"):gsub("/+$", ""))
end

local function parentOf(path)
    return normalize(path):match("^(.*)/[^/]+$") or ""
end

local function nameOf(path)
    return normalize(path):match("([^/]+)$") or ""
end

Clipboard.normalize = normalize
Clipboard.parentOf = parentOf
Clipboard.nameOf = nameOf

local function modeOf(path)
    return lfs and lfs.attributes(path, "mode") or nil
end

local function fileManager()
    local ok, FileManager = pcall(require, "apps/filemanager/filemanager")
    if ok and FileManager then return FileManager, FileManager.instance end
    return nil, nil
end

--- Puts items on the clipboard. `paths` are files or folders that exist on the device.
function Clipboard.set(mode, paths, source_dir)
    local entries, seen = {}, {}
    for _, p in ipairs(paths or {}) do
        local path = normalize(p)
        local kind = path ~= "" and modeOf(path)
        if kind and not seen[path] then
            seen[path] = true
            table.insert(entries, { path = path, name = nameOf(path), is_dir = kind == "directory" })
        end
    end
    if #entries == 0 then return false end
    _state = {
        mode = (mode == "copy") and "copy" or "cut",
        entries = entries,
        source_dir = normalize(source_dir or parentOf(entries[1].path)),
    }
    local _, fm = fileManager()
    if fm then
        -- One item is shared with the file manager; several cannot be, so its clipboard is emptied.
        fm.clipboard = (#entries == 1) and entries[1].path or nil
        fm.cutfile = _state.mode == "cut"
        _state.native_fm = fm
        _state.native_path = fm.clipboard
    end
    return true
end

--- The current clipboard, or nil. Picks up cut/copy done in the file manager.
function Clipboard.get()
    local _, fm = fileManager()
    if fm then
        local native = fm.clipboard
        if _state and _state.native_fm == fm and native ~= _state.native_path then
            _state = nil -- changed, pasted or cleared in the file manager
        end
        -- A file manager that holds something we did not put there has the newer action.
        local newer = native and (not _state or (_state.native_fm ~= fm
            and not (#_state.entries == 1 and _state.entries[1].path == normalize(native))))
        if newer then
            local path = normalize(native)
            local kind = modeOf(path)
            if kind then
                _state = {
                    mode = fm.cutfile and "cut" or "copy",
                    entries = { { path = path, name = nameOf(path), is_dir = kind == "directory" } },
                    source_dir = parentOf(path),
                    native_fm = fm,
                    native_path = native,
                }
            end
        end
    end
    if _state then
        local alive = {}
        for _, e in ipairs(_state.entries) do
            if modeOf(e.path) then table.insert(alive, e) end
        end
        _state.entries = alive
        if #alive == 0 then _state = nil end
    end
    return _state
end

function Clipboard.clear()
    local _, fm = fileManager()
    if fm and _state and _state.native_path and fm.clipboard == _state.native_path then
        fm.clipboard = nil
    end
    _state = nil
end

--- @return number folders, number files
function Clipboard.counts(state)
    local folders, files = 0, 0
    for _, e in ipairs(state and state.entries or {}) do
        if e.is_dir then folders = folders + 1 else files = files + 1 end
    end
    return folders, files
end

--- Whether the clipboard may be pasted into `dir`.
-- @return boolean ok, string|nil reason ("none", "same" folder, or "inside" a pasted folder)
function Clipboard.canPasteInto(state, dir)
    local dest = normalize(dir)
    if not state or dest == "" then return false, "none" end
    local elsewhere = false
    for _, e in ipairs(state.entries) do
        if e.is_dir and (dest == e.path or dest:sub(1, #e.path + 1) == e.path .. "/") then
            return false, "inside"
        end
        if parentOf(e.path) ~= dest then elsewhere = true end
    end
    if not elsewhere then return false, "same" end
    return true
end

--- A path in `dir` that is free, numbering the name like "Book (2).epub".
function Clipboard.availablePath(dir, name, is_dir)
    local stem, ext = name, ""
    if not is_dir then
        local s, x = name:match("^(.+)(%.[^%.]+)$")
        if s then stem, ext = s, x end
    end
    local n = 2
    while true do
        local candidate = string.format("%s/%s (%d)%s", normalize(dir), stem, n, ext)
        if not modeOf(candidate) then return candidate end
        n = n + 1
    end
end

local function runShell(FileManager, mode, from, to)
    if mode == "cut" then
        return FileManager.moveFile(FileManager, from, to)
    end
    return FileManager.copyRecursive(FileManager, from, to)
end

--- Moves ("cut") or copies one file or folder to the exact path `to`, with KOReader's bookkeeping.
function Clipboard.transfer(mode, from, to, is_dir)
    local FileManager, fm = fileManager()
    if not FileManager or not runShell(FileManager, mode, from, to) then return false end
    if not is_dir then
        local ok_ds, DocSettings = pcall(require, "docsettings")
        if ok_ds and DocSettings and DocSettings.updateLocation then
            pcall(DocSettings.updateLocation, from, to, mode ~= "cut")
        end
    end
    if mode == "cut" then
        local ok_rh, ReadHistory = pcall(require, "readhistory")
        local ok_rc, ReadCollection = pcall(require, "readcollection")
        local method = is_dir and "updateItemsByPath" or "updateItem"
        if ok_rh and ReadHistory and ReadHistory[method] then
            pcall(ReadHistory[method], ReadHistory, from, to)
        end
        if ok_rc and ReadCollection and ReadCollection[method] then
            pcall(ReadCollection[method], ReadCollection, from, to)
        end
        if is_dir and fm and fm.folder_shortcuts and fm.folder_shortcuts.updateItemsByPath then
            pcall(fm.folder_shortcuts.updateItemsByPath, fm.folder_shortcuts, from, to)
        end
    end
    return true
end

--- Pastes the clipboard into `dir`.
-- `ask(conflict, remaining, reply)` is called for each name already taken; call
-- reply("replace"|"keep"|"skip"|"cancel", apply_to_all). conflict: { name, from, to,
-- is_dir, can_replace }. `done(result)`: { mode, ops = { {from, to, is_dir, replaced} },
-- skipped, failed, canceled }. Items skipped, failed or not reached stay on the clipboard.
-- Optional `before(info, proceed)` runs ahead of each transfer so progress can be drawn:
-- info is { index, total, name }; call proceed() to transfer, or proceed(false) to stop.
function Clipboard.paste(dir, ask, done, before)
    local state = Clipboard.get()
    local dest = normalize(dir)
    local result = { mode = state and state.mode or "cut", ops = {}, skipped = 0, failed = 0, canceled = false }
    local ok = Clipboard.canPasteInto(state, dest)
    if not ok or modeOf(dest) ~= "directory" then
        return done(result)
    end
    local queue = {}
    for _, e in ipairs(state.entries) do table.insert(queue, e) end
    local finished_paths = {}
    local standing = nil -- answer to apply to the remaining conflicts

    local function finish()
        local left = {}
        for _, e in ipairs(queue) do
            if not finished_paths[e.path] then table.insert(left, e) end
        end
        if #left == 0 then
            Clipboard.clear()
        elseif _state then
            _state.entries = left
        end
        done(result)
    end

    local step
    local function apply(index, e, to, replaced)
        local function run(go)
            if go == false then
                result.canceled = true
                return finish()
            end
            if Clipboard.transfer(result.mode, e.path, to, e.is_dir) then
                finished_paths[e.path] = true
                table.insert(result.ops, { from = e.path, to = to, is_dir = e.is_dir, replaced = replaced })
            else
                result.failed = result.failed + 1
            end
            return step(index + 1)
        end
        if before then return before({ index = index, total = #queue, name = e.name }, run) end
        return run()
    end

    step = function(index)
        local e = queue[index]
        if not e then return finish() end
        if parentOf(e.path) == dest then -- already here
            result.skipped = result.skipped + 1
            return step(index + 1)
        end
        local to = dest .. "/" .. e.name
        local taken = modeOf(to)
        if not taken then return apply(index, e, to, false) end

        local conflict = {
            name = e.name, from = e.path, to = to, is_dir = e.is_dir,
            -- Only a file may replace a file; folders are never overwritten.
            can_replace = (not e.is_dir) and taken == "file",
        }
        local function answer(choice)
            if choice == "replace" and conflict.can_replace then
                return apply(index, e, to, true)
            elseif choice == "keep" then
                return apply(index, e, Clipboard.availablePath(dest, e.name, e.is_dir), false)
            elseif choice == "cancel" then
                result.canceled = true
                return finish()
            end
            result.skipped = result.skipped + 1
            return step(index + 1)
        end
        if standing and (standing ~= "replace" or conflict.can_replace) then
            return answer(standing)
        end
        local remaining = 0
        for i = index + 1, #queue do
            if modeOf(dest .. "/" .. queue[i].name) then remaining = remaining + 1 end
        end
        ask(conflict, remaining, function(choice, apply_to_all)
            if apply_to_all and choice ~= "cancel" then standing = choice end
            answer(choice)
        end)
    end

    step(1)
end

return Clipboard
