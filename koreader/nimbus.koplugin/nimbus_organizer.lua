--[[--
nimbus_organizer.lua
Offers to move books on this device into the folders they have in the cloud library, and reads the
metadata.calibre files Calibre leaves on a device, which say which book each file is.
--]]

local ok_lfs, lfs = pcall(require, "libs/libkoreader-lfs")
if not ok_lfs or not lfs then
    ok_lfs, lfs = pcall(require, "lfs")
end

local Settings = require("nimbus_settings")
local Logger = require("nimbus_logger")
local ok_loc, Localization = pcall(require, "localization_nimbus")
local _ = (ok_loc and Localization and Localization.getHelper) and Localization:getHelper() or require("gettext")

local Organizer = {}

local CALIBRE_NAMES = { "metadata.calibre", ".metadata.calibre" }
local _calibre_cache = {}
-- Whether a folder has a metadata.calibre, remembered for a while. Every device book asks about
-- every folder above it, and on a network or Windows drive each answer takes milliseconds.
local _calibre_folders = {}
local FOLDER_MEMO_SECONDS = 60

-- rapidjson keeps nulls intact, which matters when the file is written back.
local function codec()
    local ok, rapidjson = pcall(require, "rapidjson")
    if ok and rapidjson then return rapidjson, true end
    local ok_json, json = pcall(require, "json")
    return ok_json and json or nil, false
end

local function readCalibreFile(path)
    local f = io.open(path, "rb")
    if not f then return nil end
    local body = f:read("*a")
    f:close()
    local json = codec()
    if not json then return nil end
    local ok, data = pcall(json.decode, body)
    return (ok and type(data) == "table") and data or nil
end

local function calibreFile(path, attr)
    local stamp = tostring(attr.modification) .. ":" .. tostring(attr.size)
    local cached = _calibre_cache[path]
    if not cached or cached.stamp ~= stamp then
        cached = { path = path, stamp = stamp, books = readCalibreFile(path) or {}, by_lpath = {} }
        for _, book in ipairs(cached.books) do
            if type(book) == "table" and type(book.lpath) == "string" then
                cached.by_lpath[book.lpath] = book
            end
        end
        _calibre_cache[path] = cached
    end
    return cached
end

--- The metadata.calibre of one folder: { path, books, by_lpath }, or nil. Reread when it changes.
local function calibreIn(dir)
    local memo = _calibre_folders[dir]
    local now = os.time()
    if memo and now - memo.at < FOLDER_MEMO_SECONDS then
        if not memo.path then return nil end
        -- A file that is there is checked again, so an edit by Calibre is noticed.
        local attr = lfs and lfs.attributes(memo.path)
        if attr and attr.mode == "file" then return calibreFile(memo.path, attr) end
    end
    for _, name in ipairs(CALIBRE_NAMES) do
        local path = dir .. "/" .. name
        local attr = lfs and lfs.attributes(path)
        if attr and attr.mode == "file" then
            _calibre_folders[dir] = { at = now, path = path }
            return calibreFile(path, attr)
        end
    end
    _calibre_folders[dir] = { at = now }
    return nil
end

--- Calibre's record of a file, from the nearest metadata.calibre above it.
-- @return table|nil book record, table|nil the file it came from, string|nil its folder
function Organizer.calibreRecord(filepath)
    local dir = tostring(filepath or ""):match("^(.*)/[^/]+$")
    while dir and dir ~= "" do
        local found = calibreIn(dir)
        if found then
            local record = found.by_lpath[filepath:sub(#dir + 2)]
            if record then return record, found, dir end
        end
        dir = dir:match("^(.*)/[^/]+$")
    end
    return nil
end

--- Tells Calibre's record where a file went, so Calibre doesn't think it was deleted.
local function moveCalibreRecord(from, to)
    local record, found, dir = Organizer.calibreRecord(from)
    local json, keeps_nulls = codec()
    if not record or not keeps_nulls or to:sub(1, #dir + 1) ~= dir .. "/" then return end
    record.lpath = to:sub(#dir + 2)
    local ok, body = pcall(json.encode, found.books)
    if ok and body then Settings.writeAtomicFile(found.path, body) end
    _calibre_cache[found.path] = nil
    _calibre_folders = {}
end

local function statePath()
    return Settings.getAccountDir() .. "/organized.lua"
end

-- Cloud folders the user answered "Not now" to: { [book_id] = relative_dir }
local function declinedPath()
    return Settings.getAccountDir() .. "/organize_declined.lua"
end

local function openDocument()
    local reader = package.loaded["apps/reader/readerui"]
    local document = reader and reader.instance and reader.instance.document
    return document and document.file
end

local function rootOf(path, roots)
    local best
    for _, root in ipairs(roots) do
        local r = tostring(root):gsub("/+$", "")
        if r ~= "" and path:sub(1, #r + 1) == r .. "/" and (not best or #r > #best) then best = r end
    end
    return best
end

local function move(from, to)
    local ok_util, util = pcall(require, "util")
    if ok_util and util.makePath then util.makePath(to:match("^(.*)/[^/]+$")) end
    local Clipboard = require("nimbus_clipboard")
    return Clipboard.transfer("cut", from, to, false)
end

local function parentOf(path)
    return tostring(path):match("^(.*)/[^/]+$")
end

--- The folder itself, or the nearest one above it that still exists.
function Organizer.existingDir(dir)
    while dir and dir ~= "" and lfs.attributes(dir, "mode") ~= "directory" do
        dir = parentOf(dir)
    end
    return dir
end

local function isShortcut(dir)
    local files = package.loaded["apps/filemanager/filemanager"]
    local shortcuts = files and files.instance and files.instance.folder_shortcuts
    return shortcuts and shortcuts.folder_shortcuts and shortcuts.folder_shortcuts[dir] ~= nil
end

local function modeOf(path)
    return (lfs.symlinkattributes or lfs.attributes)(path, "mode")
end

local function entriesOf(dir)
    local names = {}
    for name in lfs.dir(dir) do
        if name ~= "." and name ~= ".." then table.insert(names, name) end
    end
    table.sort(names)
    return names
end

-- KOReader's own move takes the reading data it knows about. Anything else in the book's sidecar
-- folder goes along too, unless another format of the book still shares that folder.
local function moveSidecarRest(from, to)
    local stem = from:gsub("%.[^%./]+$", "")
    local old, new = stem .. ".sdr", to:gsub("%.[^%./]+$", "") .. ".sdr"
    if modeOf(old) ~= "directory" then return end
    local Scanner = require("nimbus_scanner")
    local dir = parentOf(from)
    for _, name in ipairs(entriesOf(dir)) do
        local path = dir .. "/" .. name
        if path:gsub("%.[^%./]+$", "") == stem and Scanner.isBookFile(name) and modeOf(path) == "file" then
            return
        end
    end
    lfs.mkdir(new)
    for _, name in ipairs(entriesOf(old)) do
        -- Never over a file already at the destination.
        if not modeOf(new .. "/" .. name) then os.rename(old .. "/" .. name, new .. "/" .. name) end
    end
    lfs.rmdir(old)
end

-- What keeps a folder when all that is left in it is out of sight: hidden files and sidecar
-- folders. Returns their names, or nil when there is anything else. `going` are subfolders that
-- are being removed as well.
local function leftoversIn(dir, going)
    local names = {}
    for _, name in ipairs(entriesOf(dir)) do
        local path = dir .. "/" .. name
        local mode = modeOf(path)
        if mode == "file" and name:sub(1, 1) == "." then
            table.insert(names, name)
        elseif mode == "directory" and name:match("%.sdr$") then
            table.insert(names, name)
        elseif not (mode == "directory" and going[path]) then
            return nil
        end
    end
    return names
end

-- Removes the folders these moves left empty, and then their parents. rmdir only succeeds on a
-- folder with nothing at all in it, so hidden files and the user's own subfolders keep it.
-- @return table folders only leftovers keep: { { dir, root, names } }
local function removeEmptied(moved)
    local Scanner = require("nimbus_scanner")
    local roots = {}
    for _, root in ipairs(Scanner.getEffectiveBooksDirs()) do roots[(tostring(root):gsub("/+$", ""))] = true end
    local going, leftovers = {}, {}
    for _, m in ipairs(moved) do
        local root = m.root
        local dir = parentOf(m.from)
        while dir and root and dir:sub(1, #root + 1) == root .. "/" and not roots[dir]
                and not Scanner.isProtectedDir(dir) and not isShortcut(dir) do
            if modeOf(dir) == "directory" then
                if lfs.rmdir(dir) then
                    Logger.info("Removed the empty folder " .. dir)
                elseif not going[dir] then
                    local names = leftoversIn(dir, going)
                    if not names then break end
                    going[dir] = true
                    table.insert(leftovers, { dir = dir, root = root, names = names })
                end
            end
            dir = parentOf(dir)
        end
    end
    return leftovers
end

local function purge(path)
    if modeOf(path) == "directory" then
        for _, name in ipairs(entriesOf(path)) do purge(path .. "/" .. name) end
        lfs.rmdir(path)
    else
        os.remove(path)
    end
end

--- Removes folders the user agreed to, with the hidden files and sidecar folders in them.
-- One that has since gained anything else is left alone.
function Organizer.removeLeftovers(leftovers)
    local ordered = {}
    for _, item in ipairs(leftovers) do table.insert(ordered, item) end
    table.sort(ordered, function(x, y) return #x.dir > #y.dir end)
    for _, item in ipairs(ordered) do
        local names = modeOf(item.dir) == "directory" and leftoversIn(item.dir, {})
        if names then
            for _, name in ipairs(names) do purge(item.dir .. "/" .. name) end
            if lfs.rmdir(item.dir) then Logger.info("Removed the leftover folder " .. item.dir) end
        end
    end
end

--- Finds the linked books that are not in their cloud folder. A book is handled once per cloud
-- folder, so moving it by hand or answering "Not now" sticks until its cloud folder changes.
-- @return table moves: { { id, rel, from, to, root } }
function Organizer.plan(catalog)
    if not Settings.load().match_cloud_folders then return {} end
    if type(catalog) ~= "table" or type(catalog.books) ~= "table" then return {} end
    local Scanner = require("nimbus_scanner")
    local books = Scanner.getCachedLocalBooks(catalog)

    local copies = {}
    for _, book in ipairs(books) do
        if book.cloud_id then
            copies[book.cloud_id] = (copies[book.cloud_id] or 0) + #Scanner.localPathsOf(book)
        end
    end

    local state = Settings.readLuaTable(statePath()) or {}
    local declined = Settings.readLuaTable(declinedPath()) or {}
    local roots = Scanner.getEffectiveBooksDirs()
    local open_file = openDocument()
    -- Books from another account stay where that account put them.
    local elsewhere = require("nimbus_accounts").otherLinks()
    local moves, changed = {}, false

    for _, book in ipairs(books) do
        local id, from = book.cloud_id, book.local_path
        local entry = id and catalog.books[id]
        if entry and not entry.deleted and from and from ~= open_file and copies[id] == 1
                and not elsewhere[from] then
            local rel = Scanner.safeRelativeDir(entry.relative_dir)
            local root = rootOf(from, roots)
            -- An empty folder only counts when someone chose the top level on purpose.
            if root and (rel ~= "" or entry.relative_dir_set_at) and state[id] ~= rel
                    and lfs.attributes(from, "mode") == "file" then
                local to = root .. (rel ~= "" and ("/" .. rel) or "") .. "/" .. from:match("([^/]+)$")
                if to == from then
                    state[id], changed = rel, true
                elseif declined[id] ~= rel and not lfs.attributes(to, "mode") then
                    table.insert(moves, { id = id, rel = rel, from = from, to = to, root = root })
                end
            end
        end
    end

    if changed then Settings.writeLuaTable(statePath(), state) end
    return moves
end

-- KOReader's file list would otherwise keep showing the old places.
local function refreshFileList()
    local files = package.loaded["apps/filemanager/filemanager"]
    local chooser = files and files.instance and files.instance.file_chooser
    if chooser and chooser.path and lfs.attributes(chooser.path, "mode") ~= "directory" then
        pcall(chooser.changeToPath, chooser, Organizer.existingDir(chooser.path))
    elseif files and files.instance and files.instance.onRefresh then
        pcall(files.instance.onRefresh, files.instance)
    end
end

--- Moves the planned books, keeping their file names, and removes folders that leaves empty.
-- Reading data goes with the books. Must run in the main process: reading history and collections are held in memory there.
-- @return number of books moved, table folders that only leftovers keep (see offerCleanup)
function Organizer.apply(moves)
    local Scanner = require("nimbus_scanner")
    local state = Settings.readLuaTable(statePath()) or {}
    local open_file = openDocument()
    local ops, moved, leftovers = {}, {}, {}

    for _, m in ipairs(moves or {}) do
        -- Files may have changed while the question was on screen.
        if m.from ~= open_file and lfs.attributes(m.from, "mode") == "file" and not lfs.attributes(m.to, "mode") then
            if move(m.from, m.to) then
                moveSidecarRest(m.from, m.to)
                moveCalibreRecord(m.from, m.to)
                table.insert(ops, { from = m.from, to = m.to })
                table.insert(moved, m)
                state[m.id] = m.rel
            else
                Logger.warn("Could not move book into its cloud folder: " .. m.from)
            end
        end
    end

    if #ops > 0 then
        Settings.writeLuaTable(statePath(), state)
        Scanner.applyPaste(ops, "cut")
        leftovers = removeEmptied(moved)
        refreshFileList()
        Logger.info("Moved " .. #ops .. " book(s) into their cloud folders")
    end
    return #ops, leftovers
end

--- Remembers a "Not now", so these books are not offered again for the same cloud folder.
function Organizer.decline(moves)
    local declined = Settings.readLuaTable(declinedPath()) or {}
    for _, m in ipairs(moves or {}) do declined[m.id] = m.rel end
    Settings.writeLuaTable(declinedPath(), declined)
end

--- Offers declined books again.
function Organizer.forgetDeclined()
    os.remove(declinedPath())
end

local MAX_FOLDER_LINES = 6

--- The question shown before moving: how many books, and into which folders.
function Organizer.describe(moves)
    local counts, folders = {}, {}
    for _, m in ipairs(moves) do
        if not counts[m.rel] then table.insert(folders, m.rel) end
        counts[m.rel] = (counts[m.rel] or 0) + 1
    end
    table.sort(folders)
    local lines = {
        string.format(_("Books to move into their cloud library folders: %d"), #moves),
        "",
    }
    for i, rel in ipairs(folders) do
        if i > MAX_FOLDER_LINES then
            table.insert(lines, string.format(_("More folders: %d"), #folders - MAX_FOLDER_LINES))
            break
        end
        table.insert(lines, string.format("%s: %d", rel ~= "" and rel or _("Top level"), counts[rel]))
    end
    table.insert(lines, "")
    table.insert(lines, _("Reading progress and highlights move with them."))
    table.insert(lines, _("Folders left empty by the move are removed."))
    return table.concat(lines, "\n")
end

local MAX_NAMES = 3

--- The question about folders only leftovers keep. `full` lists every folder and name.
-- @return string text, boolean whether anything was left out
function Organizer.describeLeftovers(leftovers, full)
    local lines = { _("These folders only have hidden files or leftover reading data in them:"), "" }
    local shortened = false
    for i, item in ipairs(leftovers) do
        if not full and i > MAX_FOLDER_LINES then
            table.insert(lines, string.format(_("More folders: %d"), #leftovers - MAX_FOLDER_LINES))
            shortened = true
            break
        end
        local names = {}
        for n = 1, full and #item.names or math.min(#item.names, MAX_NAMES) do table.insert(names, item.names[n]) end
        if #names < #item.names then
            table.insert(names, "…")
            shortened = true
        end
        local folder = item.dir:sub(#item.root + 2)
        table.insert(lines, #names > 0 and (folder .. ": " .. table.concat(names, ", ")) or folder)
    end
    table.insert(lines, "")
    table.insert(lines, _("Removing them can't be undone."))
    return table.concat(lines, "\n"), shortened
end

--- Asks before deleting anything hidden, whether or not moves are automatic.
function Organizer.offerCleanup(leftovers, on_removed)
    if not leftovers or #leftovers == 0 or openDocument() then return end
    local text, shortened = Organizer.describeLeftovers(leftovers)
    local buttons = {
        { text = _("Keep"), is_primary = true },
        {
            text = _("Remove"),
            callback = function()
                Organizer.removeLeftovers(leftovers)
                refreshFileList()
                if on_removed then on_removed() end
            end,
        },
    }
    if shortened then
        table.insert(buttons, 2, {
            text = _("Show all"),
            -- The question stays open under the list.
            keep_open = true,
            callback = function()
                require("ui/uimanager"):show(require("ui/widget/textviewer"):new{
                    title = _("Remove leftover folders?"),
                    text = (Organizer.describeLeftovers(leftovers, true)),
                })
            end,
        })
    end
    require("nimbus_ui_widgets").showCardDialog{
        title = _("Remove leftover folders?"),
        body_text = text,
        buttons = buttons,
    }
end

local function movedNotice(moved)
    if moved == 0 then return nil end
    return string.format(_("Moved %d book(s) into your cloud folders"), moved)
end

local _asking = false

local function moveAndReport(moves, on_done)
    local moved, leftovers = Organizer.apply(moves)
    if on_done then on_done(moved, movedNotice(moved)) end
    -- Last, so the question is on top; on_done again redraws after a removal.
    Organizer.offerCleanup(leftovers, on_done and function() on_done(0) end)
end

local function ask(moves, on_done)
    -- One question at a time, and never over an open book: a later sync asks instead.
    if _asking or openDocument() then return end
    _asking = true
    local function answered()
        _asking = false
    end
    -- The question can be answered after another account was selected.
    local Accounts = require("nimbus_accounts")
    local moveNow = Accounts.bind(function()
        answered()
        moveAndReport(moves, on_done)
    end)
    require("nimbus_ui_widgets").showCardDialog{
        title = _("Move books?"),
        body_text = Organizer.describe(moves),
        -- Closing the card is not an answer.
        on_close = answered,
        buttons = {
            {
                text = _("Not now"),
                callback = Accounts.bind(function()
                    answered()
                    Organizer.decline(moves)
                end),
            },
            {
                text = _("Always move"),
                callback = Accounts.bind(function()
                    local cfg = Settings.load()
                    cfg.match_cloud_folders_auto = true
                    Settings.save(cfg)
                    moveNow()
                end),
            },
            { text = _("Move"), is_primary = true, callback = moveNow },
        },
    }
end

--- Runs after a sync: asks before moving anything, unless the user chose "Always move".
-- on_done(moved, notice) follows a move. Never lets an error reach the sync.
function Organizer.runAfterSync(catalog, on_done)
    local ok, err = pcall(function()
        local moves = Organizer.plan(catalog)
        if #moves == 0 then return end
        if not Settings.load().match_cloud_folders_auto then return ask(moves, on_done) end
        moveAndReport(moves, on_done)
    end)
    if not ok then
        _asking = false
        Logger.warn("Matching cloud folders failed: " .. tostring(err))
    end
end

return Organizer
