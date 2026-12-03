--[[--
nimbus_bookshelf.lua
Nimbus shelf source for the Bookshelf plugin (bookshelf.koplugin), through its
public source interface (SOURCE_API 1). Does nothing when Bookshelf is absent.

Downloaded books are listed by their real path, so Bookshelf treats them like any
other book. Cloud-only books are listed as "nimbus://book/<id>" and carry a
cloud badge drawn onto a copy of their cover.
--]]

local UIManager = require("ui/uimanager")
local ok_lfs, lfs = pcall(require, "libs/libkoreader-lfs")
if not ok_lfs then ok_lfs, lfs = pcall(require, "lfs") end
local ok_loc, Localization = pcall(require, "localization_nimbus")
local _ = (ok_loc and Localization and Localization.getHelper) and Localization:getHelper() or require("gettext")

local Settings = require("nimbus_settings")
local Logger = require("nimbus_logger")
local Cloud = require("nimbus_cloud")
local Sync = require("nimbus_sync")
local Scanner = require("nimbus_scanner")
local Covers = require("nimbus_covers")

local Bridge = {}

Bridge.SOURCE_ID = "nimbus"
Bridge.PREFIX = "nimbus://"
local SHOW_ORDER = { "all", "cloud", "device" }

local _bookshelf = nil   -- live Bookshelf plugin instance
local _generation = 0    -- bumped when something changed that file times miss
local _cache = nil       -- { key, books, by_id, progress }
local _pending_covers = {}
local _badge_queue, _badge_queued, _badge_running = {}, {}, false
local _redraw_scheduled = false
local scanInBackground

local function fileExists(path)
    return path ~= nil and lfs.attributes(path, "mode") == "file"
end

local function mtime(path)
    return tostring(lfs.attributes(path, "modification") or 0) .. ":" .. tostring(lfs.attributes(path, "size") or 0)
end

--- Redraws the Nimbus shelf if Bookshelf is showing it. Calls close together are merged.
local function scheduleRedraw()
    if _redraw_scheduled or not _bookshelf then return end
    _redraw_scheduled = true
    UIManager:scheduleIn(0.5, function()
        _redraw_scheduled = false
        _cache = nil -- files may have gone since changed() was called
        if _bookshelf and _bookshelf.sourceChanged then
            pcall(_bookshelf.sourceChanged, _bookshelf, Bridge.SOURCE_ID)
        end
    end)
end

--- Drops the cached book list and redraws. Safe to call when Bookshelf is absent.
function Bridge.changed()
    _generation = _generation + 1
    _cache = nil
    scheduleRedraw()
end

-- ---------------------------------------------------------------------------
-- Books
-- ---------------------------------------------------------------------------

local function cacheKey()
    local dir = Settings.getNimbusDir()
    return table.concat({
        _generation,
        mtime(dir .. "/catalog_cache.json"),
        mtime(dir .. "/book_links.lua"),
        mtime(dir .. "/local_state.lua"),
    }, "|")
end

local _scanning = false

--- Scans the device for books once, when no earlier scan is cached.
function scanInBackground(catalog)
    if _scanning then return end
    _scanning = true
    Sync.runInBackground(function()
        Scanner.scanLocalBooks(catalog)
        return true
    end, function(ok)
        -- A failed scan is not repeated on every redraw.
        if ok then
            _scanning = false
            Bridge.changed()
        end
    end, { priority = "interactive_bg", task = "cold_local_scan", dedupe_key = "nimbus:cold_local_scan" })
end

--- Every cloud book and every book on the device, with folders. Cached until something changes.
function Bridge.loadBooks()
    local key = cacheKey()
    if _cache and _cache.key == key then return _cache end

    local UILibrary = require("nimbus_ui_library")
    local catalog, progress = Sync.loadCachedCatalog()
    progress = Sync.mergeLocalProgress(progress)
    local links = Settings.loadBookLinks()
    local cfg = Settings.load()
    local root_dirs = Scanner.getEffectiveBooksDirs()

    -- Only a scan that has already been done: this runs while the shelf is drawn.
    local device_books = {}
    if Scanner.hasCachedLocalBooks() then
        device_books = Scanner.getCachedLocalBooks(catalog) or {}
    else
        scanInBackground(catalog)
    end
    local device_by_cloud_id = {}
    for _i, b in ipairs(device_books) do
        if b.cloud_id and b.local_path and not device_by_cloud_id[b.cloud_id] then
            device_by_cloud_id[b.cloud_id] = b
        end
    end

    local books, by_id, listings, used_paths = {}, {}, {}, {}
    for _k, entry in pairs((catalog and catalog.books) or {}) do
        if not entry.deleted then
            local lp, all_lp, dev_b = UILibrary.getLocalCloudBookPath(entry, device_by_cloud_id, links,
                cfg.download_dir, listings)
            -- A scan can be older than an offload.
            if lp and not fileExists(lp) then lp, all_lp, dev_b = nil, nil, nil end
            local copy = {}
            for k, v in pairs(entry) do copy[k] = v end
            copy.local_path = lp
            copy.all_local_paths = all_lp
            copy.is_in_cloud = true
            copy.cloud_id = entry.id
            if dev_b then
                if not copy.percent or copy.percent == 0 then copy.percent = dev_b.percent end
                if not copy.status or copy.status == "unread" then copy.status = dev_b.status end
                if not copy.last_read_ts then copy.last_read_ts = dev_b.last_read_ts end
            end
            copy.relative_dir = Scanner.cloudRelativeDir(copy, lp, root_dirs)
            books[#books + 1] = copy
            by_id[entry.id] = copy
            if lp then used_paths[lp] = true end
            for _i, p in ipairs(all_lp or {}) do used_paths[p] = true end
        end
    end

    for _i, b in ipairs(device_books) do
        local path = b.local_path
        if path and not used_paths[path] and not by_id[b.cloud_id or ""] and fileExists(path) then
            local copy = {}
            for k, v in pairs(b) do copy[k] = v end
            copy.cloud_id = nil
            copy.is_in_cloud = false
            copy.id = path
            copy.relative_dir = Scanner.getRelativeDir(path, root_dirs)
            books[#books + 1] = copy
        end
    end

    _cache = { key = key, books = books, by_id = by_id, progress = progress or {} }
    return _cache
end

local function showMode(source)
    local mode = source and source.show
    if mode == "cloud" or mode == "device" then return mode end
    return "all"
end

local function filterBooks(books, mode)
    if mode == "all" then return books end
    local out = {}
    for _i, b in ipairs(books) do
        if (mode == "device") == (b.local_path ~= nil) then out[#out + 1] = b end
    end
    return out
end

-- ---------------------------------------------------------------------------
-- Covers
-- ---------------------------------------------------------------------------

local function badgedPath(cover_path)
    return (cover_path:gsub("%.jpg$", "")) .. "_cloud.jpg"
end

--- True when the badged copy exists and is not older than the cover it was made from.
local function badgeIsCurrent(cover_path)
    local made = lfs.attributes(badgedPath(cover_path), "modification")
    return made ~= nil and made >= (lfs.attributes(cover_path, "modification") or 0)
end

--- Writes a copy of the cover with a Feather cloud badge in its top right corner.
function Bridge.writeBadgedCover(cover_path, icon_path)
    local RenderImage = require("ui/renderimage")
    local Blitbuffer = require("ffi/blitbuffer")
    local bb = RenderImage:renderImageFile(cover_path, false)
    if not bb then return false end
    local w = bb:getWidth()
    local box = math.max(24, math.floor(w * 0.24))
    local margin = math.max(2, math.floor(w * 0.04))
    local border = math.max(1, math.floor(box / 16))
    local x, y = w - box - margin, margin
    -- The icon is transparent, and alpha blitting it onto a JPEG's 24-bit buffer
    -- aborts KOReader. So build the badge in a 32-bit tile and copy that across.
    local tile = Blitbuffer.new(box, box, Blitbuffer.TYPE_BBRGB32)
    tile:paintRect(0, 0, box, box, Blitbuffer.COLOR_BLACK)
    tile:paintRect(border, border, box - 2 * border, box - 2 * border, Blitbuffer.COLOR_WHITE)
    local size = math.floor(box * 0.76)
    local icon = RenderImage:renderSVGImageFile(icon_path, size, size)
    if icon then
        local off = math.floor((box - size) / 2)
        tile:alphablitFrom(icon, off, off, 0, 0, size, size)
        icon:free()
    end
    bb:blitFrom(tile, x, y, 0, 0, box, box)
    tile:free()
    local ok = bb:writeToFile(badgedPath(cover_path), "jpg", 90)
    bb:free()
    return ok ~= false
end

local function iconPath()
    local dir = debug.getinfo(1, "S").source:match("^@(.*[/\\])") or "plugins/nimbus.koplugin/"
    return dir .. "assets/cloud.svg"
end

--- Makes one badged cover per tick so that drawing the shelf never waits for them.
local function runBadgeQueue()
    local cover_path = table.remove(_badge_queue, 1)
    if not cover_path then
        _badge_running = false
        return
    end
    local ok, made = pcall(Bridge.writeBadgedCover, cover_path, iconPath())
    if ok and made then
        -- Allow it to be made again after the cover changes.
        _badge_queued[cover_path] = nil
        scheduleRedraw()
    else
        Logger.warn("Bookshelf: could not badge a cover: " .. tostring(made))
    end
    UIManager:scheduleIn(0.05, runBadgeQueue)
end

local function queueBadge(cover_path)
    if _badge_queued[cover_path] then return end
    _badge_queued[cover_path] = true
    _badge_queue[#_badge_queue + 1] = cover_path
    if not _badge_running then
        _badge_running = true
        UIManager:scheduleIn(0.05, runBadgeQueue)
    end
end

--- The cover to show for a book now. Missing covers are fetched, then the shelf redraws.
local function coverFor(book, badge)
    local path = Covers.getCachedCoverPath(book)
    if not path then
        local id = book.cloud_id or book.id
        local now = os.time()
        -- A queued fetch can be dropped without a callback, so ask again after a while.
        if id and (not _pending_covers[id] or now - _pending_covers[id] > 60) then
            _pending_covers[id] = now
            Covers.enqueueFetchCover(book, function(fetched)
                if fetched then
                    _pending_covers[id] = nil
                    scheduleRedraw()
                end
            end)
        end
        return nil
    end
    if not badge then return path end
    if badgeIsCurrent(path) then return badgedPath(path) end
    queueBadge(path)
    return path
end

-- ---------------------------------------------------------------------------
-- Records
-- ---------------------------------------------------------------------------

local function authorList(authors)
    if type(authors) == "table" then return authors end
    if type(authors) == "string" and authors ~= "" then return { authors } end
    return {}
end

function Bridge.bookRecord(book, progress)
    local id = book.cloud_id or book.id
    local prog = progress and progress[id]
    local pct = tonumber(prog and prog.percent) or tonumber(book.percent) or 0
    local status = (prog and prog.status) or book.status
    if status == "complete" or status == "finished" or pct >= 0.99 then
        status = "finished"
    elseif pct > 0 or status == "reading" then
        status = "reading"
    else
        status = "unread"
    end
    local authors = authorList(book.authors or book.author)
    local title = book.title or book.filename or _("Untitled")
    return {
        filepath = book.local_path or (Bridge.PREFIX .. "book/" .. id),
        title = title,
        display_title = title,
        author = authors[1],
        authors = authors,
        series_name = (type(book.series) == "string" and book.series ~= "") and book.series or nil,
        series_num = tonumber(book.series_index) and tostring(book.series_index) or nil,
        cover_image_path = coverFor(book, book.local_path == nil),
        book_pct = pct,
        percent_finished = pct,
        status = status,
        read_status = status,
        format = tostring(book.format or ""):upper(),
        added_time = tonumber(book.added_at),
        last_read_time = tonumber(prog and prog.updated_at) or tonumber(book.last_read_ts),
        nimbus_id = book.cloud_id,
    }
end

local function folderRecord(folder)
    local sample = folder.sample_books and folder.sample_books[1]
    return {
        is_folder = true,
        title = folder.name,
        filepath = Bridge.PREFIX .. "nav/" .. folder.path,
        cover_image_path = sample and coverFor(sample, false) or nil,
        book_count = folder.book_count,
        nimbus_dir = folder.path,
    }
end

--- One page of the shelf: records, total. Answers from the cached catalog only.
function Bridge.fetch(source, drill, offset, limit)
    local data = Bridge.loadBooks()
    local books = filterBooks(data.books, showMode(source))
    local listing = Scanner.listCloudFolderContents(drill and drill.dir or "", books, data.progress)
    local items = listing.items or {}
    local out = {}
    offset = offset or 0
    local last = limit and math.min(#items, offset + limit) or #items
    for i = offset + 1, last do
        local item = items[i]
        if item.is_folder then
            out[#out + 1] = folderRecord(item)
        else
            out[#out + 1] = Bridge.bookRecord(item, data.progress)
        end
    end
    return out, #items
end

--- The cloud book behind a record or a file path, or nil.
function Bridge.findBook(record_or_path)
    local data = Bridge.loadBooks()
    if type(record_or_path) == "table" then
        if record_or_path.nimbus_id then return data.by_id[record_or_path.nimbus_id], data end
        record_or_path = record_or_path.filepath
    end
    if type(record_or_path) ~= "string" then return nil, data end
    local remote_id = record_or_path:match("^nimbus://book/(.+)$")
    if remote_id then return data.by_id[remote_id], data end
    local linked = Settings.loadBookLinks().by_path[record_or_path]
    if linked and data.by_id[linked] then return data.by_id[linked], data end
    for _i, b in ipairs(data.books) do
        if b.is_in_cloud and b.local_path == record_or_path then return b, data end
    end
    return nil, data
end

-- ---------------------------------------------------------------------------
-- Actions
-- ---------------------------------------------------------------------------

local function actionOpts(ctx)
    return {
        on_open_book = ctx and ctx.open,
        on_downloaded = Bridge.changed,
        on_refresh = Bridge.changed,
    }
end

function Bridge.open(record, ctx)
    local book, data = Bridge.findBook(record)
    if not book then return false end
    if book.local_path then return book.local_path end
    local opts = actionOpts(ctx)
    opts.merged_prog = data.progress[book.cloud_id]
    local open = opts.on_open_book
    opts.on_open_book = function(path)
        Bridge.changed()
        if open then open(path) end
    end
    require("nimbus_ui_book_card").downloadBook(book, true, opts)
    return true
end

function Bridge.info(record, ctx)
    local book, data = Bridge.findBook(record)
    if not book then return end
    require("nimbus_ui_book_card").showBookDetailModal(book, data.progress[book.cloud_id], actionOpts(ctx))
end

--- Swipe down: sync the catalog from the cloud.
function Bridge.refresh(_source, _drill, done)
    local function finish()
        Bridge.changed()
        if done then done() end
    end
    local Widgets = require("nimbus_ui_widgets")
    local started = Sync.startBackgroundCatalogSync(function(ok, info)
        if ok and type(info) == "table" and #info > 0 then
            Sync.startBackgroundAutoDownloads(info, function() Bridge.changed() end)
        elseif not ok then
            Widgets.showToast(_("Sync failed: ") .. tostring(info), 3.5)
        end
        finish()
    end, true)
    if started then
        Widgets.showToast(_("Syncing library in background..."), 2.5)
    else
        finish()
    end
end

local function showLabel(source)
    local labels = {
        all = _("All Books"),
        cloud = _("Cloud Only"),
        device = _("On Device"),
    }
    return string.format(_("Show: %s"), labels[showMode(source)])
end

function Bridge.editorRows()
    return {
        { {
            text = function(draft) return showLabel(draft.source) end,
            callback = function(draft, done)
                local current = showMode(draft.source)
                for i, mode in ipairs(SHOW_ORDER) do
                    if mode == current then
                        draft.source.show = SHOW_ORDER[i % #SHOW_ORDER + 1]
                        break
                    end
                end
                done()
            end,
        } },
    }
end

Bridge.spec = {
    api = 1,
    label = function() return "Nimbus" end,
    available = function() return Cloud.isConfigured() end,
    remote_prefix = Bridge.PREFIX,
    fetch = Bridge.fetch,
    open_folder = function(folder)
        return { label = folder.title, dir = folder.nimbus_dir }
    end,
    open = Bridge.open,
    info = Bridge.info,
    refresh = Bridge.refresh,
    editor_rows = Bridge.editorRows,
}

-- ---------------------------------------------------------------------------
-- Buttons in Bookshelf's menu for books that are on the device
-- ---------------------------------------------------------------------------

--- Closes the stock file browser's long-press dialog, when the button was used there.
local function closeFileDialog()
    local ok_fm, FileManager = pcall(require, "apps/filemanager/filemanager")
    local chooser = ok_fm and FileManager.instance and FileManager.instance.file_chooser
    if chooser and chooser.file_dialog then UIManager:close(chooser.file_dialog) end
end

-- Bookshelf draws `bookshelf_icon`, one glyph of KOReader's symbol font, on the
-- button's card. Without it every plugin button gets the same puzzle piece.
local ICON_OFFLOAD = "\xEE\xA1\x9F" -- U+E85F cloud-check
local ICON_DELETE = "\xEE\xA1\xA3"  -- U+E863 cloud-off-outline
local ICON_UPLOAD = "\xEE\xA1\xA6"  -- U+E866 cloud-upload

local function button(text, icon, callback)
    return { {
        text = text,
        bookshelf_icon = icon,
        callback = function()
            closeFileDialog()
            callback()
        end,
    } }
end

local function addFileButtons()
    local ok_fm, FileManager = pcall(require, "apps/filemanager/filemanager")
    if not ok_fm or not FileManager.addFileDialogButtons then return end

    local function linkedBook(file, is_file)
        if not is_file or not _bookshelf or not Cloud.isConfigured() then return nil end
        local book = Bridge.findBook(file)
        return book
    end

    FileManager.addFileDialogButtons(FileManager, "nimbus_offload", function(file, is_file)
        local book = linkedBook(file, is_file)
        if not book then return nil end
        return button(_("Offload to Nimbus"), ICON_OFFLOAD, function()
            require("nimbus_ui_book_card").promptOffloadLocal(book, actionOpts())
        end)
    end)

    FileManager.addFileDialogButtons(FileManager, "nimbus_delete_cloud", function(file, is_file)
        local book = linkedBook(file, is_file)
        if not book then return nil end
        return button(_("Delete from Nimbus"), ICON_DELETE, function()
            require("nimbus_ui_book_card").promptDeleteFromCloud(book, actionOpts())
        end)
    end)

    FileManager.addFileDialogButtons(FileManager, "nimbus_upload", function(file, is_file)
        if not is_file or not _bookshelf or not Cloud.isConfigured() then return nil end
        if not Scanner.isBookFile(file) or Bridge.findBook(file) then return nil end
        return button(_("Upload to Nimbus"), ICON_UPLOAD, function()
            local meta = Scanner.readSidecarMeta(file) or {}
            require("nimbus_ui_upload").uploadBookBatch({ {
                local_path = file,
                title = meta.title or file:match("([^/]+)%.[^%.]+$"),
                authors = meta.authors,
                series = meta.series,
                series_index = meta.series_index,
            } }, nil, function() Bridge.changed() end)
        end)
    end)
end

-- ---------------------------------------------------------------------------
-- Start menu entry that opens the full Nimbus library
-- ---------------------------------------------------------------------------

--- The Feather cloud as a menu icon. KOReader only finds named icons in its own
--- icon folders, so a copy is put there; without one the symbol font's cloud is used.
local function menuIcon()
    local fallback = "\xEF\x83\x82" -- U+F0C2 cloud
    local dir = require("datastorage"):getDataDir() .. "/icons"
    -- A folder made now would not be searched until KOReader restarts.
    if lfs.attributes(dir, "mode") ~= "directory" then return fallback end
    local src = io.open(iconPath(), "rb")
    if not src then return fallback end
    local svg = src:read("*a")
    src:close()
    local dest = io.open(dir .. "/nimbus-cloud.svg", "wb")
    if not dest then return fallback end
    dest:write(svg)
    dest:close()
    return "[icon=nimbus-cloud]"
end

local function opensNimbus(items)
    for _i, item in ipairs(items) do
        if (item.action and item.action.nimbus_open_library) or (item.plugin and item.plugin.key == "nimbus")
                or (item.children and opensNimbus(item.children)) then
            return true
        end
    end
    return false
end

--- Adds "Nimbus" to Bookshelf's start menu, once: removing it there is final.
--- Bookshelf has no interface for this, so its menu model is used if it is there.
function Bridge.addStartMenuEntry()
    local cfg = Settings.load()
    if cfg.bookshelf_start_menu_added then return false end
    local ok, Model = pcall(require, "lib/bookshelf_start_menu_model")
    if not ok or type(Model) ~= "table" or not (Model.load and Model.save) then return false end
    local items = Model.load()
    if not opensNimbus(items) then
        local position = #items + 1
        for i, item in ipairs(items) do
            if item.type == "divider" then
                position = i
                break
            end
        end
        local updated = {}
        for i, item in ipairs(items) do updated[i] = item end
        table.insert(updated, position, {
            id = "nimbus_library",
            type = "action",
            label = "Nimbus",
            icon = menuIcon(),
            action = { nimbus_open_library = true },
        })
        Model.save(updated)
    end
    cfg.bookshelf_start_menu_added = true
    Settings.save(cfg)
    return true
end

--- Registers the shelf source with Bookshelf. `ui` is the file manager or reader.
--- Returns false when there is no Bookshelf, or one without the source interface.
function Bridge.register(ui)
    local bs = ui and ui.bookshelf
    if not (bs and bs.registerSource and (bs.SOURCE_API or 0) >= 1) then
        return false
    end
    local ok, why = bs:registerSource(Bridge.SOURCE_ID, Bridge.spec)
    if not ok then
        Logger.warn("Bookshelf refused the Nimbus shelf: " .. tostring(why))
        return false
    end
    _bookshelf = bs
    addFileButtons()
    local ok_menu, err = pcall(Bridge.addStartMenuEntry)
    if not ok_menu then Logger.warn("Bookshelf start menu entry not added: " .. tostring(err)) end
    return true
end

return Bridge
