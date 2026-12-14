--[[--
nimbus_ui_library.lua
Full-screen Option A (Kindle-style) Library Shelf & Embeddable FileManager Home Screen.
Composes nimbus_ui_book_card.lua and nimbus_ui_upload.lua via R.Widgets.applyMixin.
--]]

local R = {} -- modules and widget classes, grouped to keep renderShelf under LuaJIT's upvalue limit
R.Blitbuffer = require("ffi/blitbuffer")
R.BottomContainer = require("ui/widget/container/bottomcontainer")
R.CenterContainer = require("ui/widget/container/centercontainer")
R.Device = require("device")
local ok_fm, FocusManager = pcall(require, "ui/widget/focusmanager")
R.Font = require("ui/font")
R.FrameContainer = require("ui/widget/container/framecontainer")
R.Geom = require("ui/geometry")
R.GestureRange = require("ui/gesturerange")
R.HorizontalGroup = require("ui/widget/horizontalgroup")
R.HorizontalSpan = require("ui/widget/horizontalspan")
R.ImageWidget = require("ui/widget/imagewidget")
R.InputContainer = require("ui/widget/container/inputcontainer")
R.LeftContainer = require("ui/widget/container/leftcontainer")
R.LineWidget = require("ui/widget/linewidget")
R.OverlapGroup = require("ui/widget/overlapgroup")
R.RightContainer = require("ui/widget/container/rightcontainer")
R.TextBoxWidget = require("ui/widget/textboxwidget")
R.TextWidget = require("ui/widget/textwidget")
R.UIManager = require("ui/uimanager")
R.time = require("ui/time")
R.VerticalGroup = require("ui/widget/verticalgroup")
R.VerticalSpan = require("ui/widget/verticalspan")
local ok_util, util = pcall(require, "util")
local ok_lfs, lfs = pcall(require, "libs/libkoreader-lfs")
local ok_loc, Localization = pcall(require, "localization_nimbus")
local _ = (ok_loc and Localization and Localization.getHelper) and Localization:getHelper() or require("gettext")

R.Settings = require("nimbus_settings")
R.Cloud = require("nimbus_cloud")
R.Accounts = require("nimbus_accounts")
R.Sync = require("nimbus_sync")
R.Merge = require("nimbus_merge")
R.Scanner = require("nimbus_scanner")
R.Logger = require("nimbus_logger")
R.Covers = require("nimbus_covers")
R.NimbusProgress = require("nimbus_progress")
R.Widgets = require("nimbus_ui_widgets")
R.theme = require("nimbus_theme")
R.UISettings = require("nimbus_ui_settings")
R.FolderMenu = require("nimbus_ui_folder")
R.PasteUI = require("nimbus_ui_paste")
R.Clipboard = require("nimbus_clipboard")
R.KO = require("gettext")

local UILibrary = {}
R.Widgets.applyMixin(UILibrary, require("nimbus_ui_book_card"))
R.Widgets.applyMixin(UILibrary, require("nimbus_ui_upload"))
R.Widgets.applyMixin(UILibrary, require("nimbus_ui_select"))

local sc = R.theme.sc
local active_shelf_overlay = nil

local FILTER_LABELS = {
    all = _("All Books"),
    reading = _("Currently Reading"),
    finished = _("Finished"),
    device = _("Downloaded"),
    cloud = _("Cloud Only"),
}

function UILibrary.formatActiveJobStatus(active_job)
    if not active_job then return nil end
    if active_job.kind == "sync" then
        return string.format(_("· Syncing (%d%%)..."), active_job.pct or 0)
    elseif active_job.kind == "download" then
        return string.format(_("· Downloading (%d%%)..."), active_job.pct or 0)
    end
    return string.format(_("· Uploading (%d/%d)..."), active_job.current or 1, active_job.total or 1)
end

--- Existence check backed by one directory listing per folder. Opening every candidate file on
-- each shelf rebuild takes seconds on slow storage. `listings` is dropped when books change.
local function fileExists(path, listings)
    if not path then return false end
    local dir, name = path:match("^(.*)/([^/]+)$")
    if listings and dir and ok_lfs and lfs and lfs.dir then
        local names = listings[dir]
        if not names then
            names = {}
            pcall(function()
                for entry in lfs.dir(dir) do
                    names[entry] = true
                    local lower = entry:lower()
                    if names[lower] == nil then names[lower] = "other case" end
                end
            end)
            listings[dir] = names
        end
        if names[name] == true then return true end
        if not names[name:lower()] then return false end
        -- Only the letter case differs: let the file system decide.
    end
    local f = io.open(path, "rb")
    if f then f:close() return true end
    return false
end

local function openKOReaderTopMenu(embedded_fm)
    if embedded_fm and embedded_fm.menu and embedded_fm.menu.onTapShowMenu then
        embedded_fm.menu:onTapShowMenu()
        return true
    end
    local ok_fm, FM = pcall(require, "apps/filemanager/filemanager")
    local inst = ok_fm and FM and FM.instance
    if inst and inst.menu and inst.menu.onTapShowMenu then
        inst.menu:onTapShowMenu()
        return true
    end
    return false
end

local function getLocalCloudBookPath(entry, device_by_cloud_id, links, download_dir, listings)
    local b = device_by_cloud_id and device_by_cloud_id[entry.id]
    if b and b.local_path then
        return b.local_path, b.all_local_paths, b
    end
    local linked = links and links.by_id and links.by_id[entry.id]
    if linked and fileExists(linked, listings) then
        return linked, { linked }, nil
    end
    local candidate = (download_dir or "") .. "/" .. (entry.filename or (entry.id .. "." .. (entry.format or "epub")))
    if candidate ~= "/" and fileExists(candidate, listings) then
        return candidate, { candidate }, nil
    end
    return nil, nil, nil
end

UILibrary.getLocalCloudBookPath = getLocalCloudBookPath

local function showSearchDialog(search_query, on_apply_query)
    R.Widgets.showInputDialog{
        title = _("Search Library"),
        description = _("Filter books by title, author, or series:"),
        input = search_query or "",
        hint = _("Enter search term..."),
        buttons = {
            {
                text = _("Clear"),
                callback = function()
                    on_apply_query("")
                end,
            },
            {
                text = _("Search"),
                is_primary = true,
                callback = function(val)
                    on_apply_query((val or ""):gsub("^%s+", ""):gsub("%s+$", ""))
                end,
            },
        },
        on_submit = function(val)
            on_apply_query((val or ""):gsub("^%s+", ""):gsub("%s+$", ""))
        end,
    }
end

local function showFilterDialog(current_filter, on_apply)
    R.Widgets.showCardDialog{
        title = _("Filter Books"),
        body_widget = function(inner_w, closeDlg)
            local vg = R.VerticalGroup:new{ align = "left" }
            local opts_list = {
                { "all", FILTER_LABELS.all },
                { "reading", FILTER_LABELS.reading },
                { "finished", FILTER_LABELS.finished },
                { "device", FILTER_LABELS.device },
                { "cloud", FILTER_LABELS.cloud },
            }
            for _, opt in ipairs(opts_list) do
                local fid, flabel = opt[1], opt[2]
                table.insert(vg, R.Widgets.createRadioRow(flabel, nil, current_filter == fid, inner_w, function()
                    closeDlg()
                    on_apply(fid)
                end))
            end
            return vg
        end,
        buttons = { { text = _("Close") } },
    }
end

function UILibrary.close()
    if active_shelf_overlay then
        local ov = active_shelf_overlay
        active_shelf_overlay = nil
        ov.onClose = nil
        R.UIManager:close(ov, "ui")
    end
end

--- Returns true when Nimbus's library overlay or embedded home screen is actively in the foreground.
function UILibrary.isOpen()
    if active_shelf_overlay ~= nil then
        return true
    end
    local ok_fm, FileManager = pcall(require, "apps/filemanager/filemanager")
    local fm = ok_fm and FileManager and FileManager.instance
    if fm and fm._nimbus_embedded_view and not fm._nimbus_browsing_files then
        local ok_ru, ReaderUI = pcall(require, "apps/reader/readerui")
        local reader_active = ok_ru and ReaderUI and ReaderUI.instance ~= nil
        if not reader_active then
            return true
        end
    end
    return false
end


--- Builds an embeddable or overlay-hosted Nimbus shelf container.
function UILibrary.buildView(on_open_book, opts)
    opts = opts or {}
    local embedded_fm = opts.embedded_fm
    local is_home = (opts.is_home_screen == true) or (embedded_fm ~= nil)
    local sw, sh = R.theme.resolveHomeViewport(opts, is_home)

    local current_page = 1
    local total_pages = 1
    local current_folder = nil
    local current_cloud_dir = ""
    local shelf_cache = {
        folder_page_stack = { device = {}, cloud = {} },
        cloud_books = {},
        folder_info = nil,
        display_books = {},
        pages = nil,
        pages_key = nil,
        data_dirty = true,
    }
    local search_query = ""
    local select_state = { active = false, map = {} }
    local catalog_data, merged_progress, catalog_saved_at = R.Sync.loadCachedCatalog()
    function shelf_cache.mergeLocalProgressIntoMerged()
        merged_progress = R.Sync.mergeLocalProgress(merged_progress)
    end
    shelf_cache.mergeLocalProgressIntoMerged()

    local device_books = {}
    local sync_error = nil
    local bg_syncing = false
    local is_destroyed = false
    local render_gen = 0

    local BaseContainer = (ok_fm and FocusManager) or R.InputContainer
    local host_container = BaseContainer:new{
        dimen = R.Geom:new{ w = sw, h = sh },
        layout = {},
    }
    if BaseContainer == FocusManager then
        R.Widgets.installLazyFocus(host_container)
    end

    --- Gives every book on the device the cover from its own file. The same book then looks the
    -- same whichever account is selected, and needs no new cover when the account changes.
    function shelf_cache.labelOtherAccounts()
        for _, b in ipairs(device_books) do
            if b.local_path then
                b.cover_key = b.partial_md5 and ("file_" .. b.partial_md5) or nil
                b.cover_etag = nil
            else
                b.cover_key = nil
            end
        end
    end

    local function isAlive()
        if is_destroyed then return false end
        if embedded_fm then
            return embedded_fm[1] ~= nil and not embedded_fm._nimbus_browsing_files
        end
        return active_shelf_overlay ~= nil
    end

    local function dirtyHost()
        local target = embedded_fm or active_shelf_overlay
        if target then
            R.UIManager:setDirty(target, "ui")
        elseif isAlive() then
            R.UIManager:setDirty("all", "ui")
        end
    end

    local renderShelf

    local function refreshLocalBooks(force_rescan)
        shelf_cache.listings = nil
        if force_rescan then
            device_books = R.Scanner.scanLocalBooks(catalog_data, opts.open_doc_info)
        elseif R.Scanner.hasCachedLocalBooks and not R.Scanner.hasCachedLocalBooks() then
            device_books = {}
            R.Sync.runInBackground(function()
                R.Scanner.scanLocalBooks(catalog_data, opts.open_doc_info and {
                    filepath = opts.open_doc_info.filepath,
                    props = opts.open_doc_info.props,
                } or nil)
                return true
            end, function(ok_sc)
                if ok_sc and isAlive() then
                    device_books = R.Scanner.getCachedLocalBooks(catalog_data, opts.open_doc_info)
                    if not R.Cloud.isConfigured() then
                        for _, b in ipairs(device_books) do b.is_in_cloud = false end
                    end
                    shelf_cache.data_dirty = true
                    if renderShelf then renderShelf() end
                end
            end, {
                priority = "interactive_bg",
                task = "cold_local_scan",
                dedupe_key = "nimbus:cold_local_scan",
            })
        else
            device_books = R.Scanner.getCachedLocalBooks(catalog_data, opts.open_doc_info)
        end
        if not R.Cloud.isConfigured() then
            for _, b in ipairs(device_books) do
                b.is_in_cloud = false
            end
        end
        shelf_cache.data_dirty = true
    end


    --- Deletes local files for an offload, then refreshes the shelf from the cache.
    local function offloadLocalFiles(paths, success_msg)
        local _removed, failed = R.Scanner.deleteLocalFiles(paths)
        refreshLocalBooks(false)
        if isAlive() then renderShelf() end
        if #failed > 0 then
            R.Logger.warn("Offload could not remove: " .. table.concat(failed, ", "))
            R.Widgets.showToast(string.format(_("Could not remove %d file(s)."), #failed), 4)
        else
            R.Widgets.showToast(success_msg, 2.5)
        end
    end

    --- The device folder the shelf is showing.
    function shelf_cache.deviceDir()
        return current_folder or R.Scanner.getEffectiveBooksDirs()[1]
    end

    --- Opens the parent folder; false when already at the top.
    function shelf_cache.goUp()
        local info = shelf_cache.folder_info
        if not (info and info.can_go_up) then return false end
        local tab = R.Settings.load().library_active_tab or "device"
        if tab == "device" then
            current_folder = info.parent_dir
        else
            current_cloud_dir = info.parent_dir or ""
        end
        current_page = table.remove(shelf_cache.folder_page_stack[tab]) or 1
        shelf_cache.data_dirty = true
        renderShelf()
        return true
    end

    function shelf_cache.startSelect(item)
        select_state.active = true
        select_state.map = {}
        local key = UILibrary.getSelectionKey(item)
        if key then select_state.map[key] = item end
        renderShelf()
    end

    --- Cuts or copies books and folders, then leaves select mode so the paste bar shows.
    function shelf_cache.copyToClipboard(mode, items)
        local paths = {}
        for _, item in ipairs(items) do
            local path = item.local_path
            if item.is_folder then path = item.path end
            if path then table.insert(paths, path) end
        end
        if not R.Clipboard.set(mode, paths) then
            R.Widgets.showToast(_("No books selected."), 2)
            return
        end
        UILibrary.exitSelectMode(select_state)
        renderShelf()
    end

    function shelf_cache.pasteInto(dir)
        R.PasteUI.run(dir, function()
            refreshLocalBooks(false)
            if isAlive() then renderShelf() end
        end)
    end

    function shelf_cache.newFolder(parent)
        R.PasteUI.newFolder(parent, function()
            shelf_cache.data_dirty = true
            if isAlive() then renderShelf() end
        end)
    end

    --- Every book inside a folder tile on the current tab, including sub-folders.
    function shelf_cache.booksInFolder(folder)
        local out = {}
        if (R.Settings.load().library_active_tab or "device") == "device" then
            return R.Scanner.booksInDir(device_books, folder.path)
        else
            local prefix = tostring(folder.path or ""):gsub("\\", "/"):gsub("^/+", ""):gsub("/+$", "")
            for _, b in ipairs(shelf_cache.cloud_books or {}) do
                local rel = tostring(b.relative_dir or ""):gsub("\\", "/"):gsub("^/+", ""):gsub("/+$", "")
                if prefix ~= "" and (rel == prefix or rel:sub(1, #prefix + 1) == prefix .. "/") then
                    table.insert(out, b)
                end
            end
        end
        return out
    end

    local function fetchCloudSilently(force)
        if not R.Cloud.isConfigured() then return end
        if bg_syncing and not force then return end
        bg_syncing = false
        local started = R.Sync.startBackgroundCatalogSync(function(ok, info)
            bg_syncing = false
            if ok then
                catalog_data, merged_progress = R.Sync.loadCachedCatalog()
                shelf_cache.mergeLocalProgressIntoMerged()
                sync_error = nil
                refreshLocalBooks(false)
            elseif info == "low_memory" or info == "suspended" or info == "canceled" then
                sync_error = nil
            else
                sync_error = tostring(info or "sync_error")
            end
            if isAlive() and renderShelf then renderShelf() end
        end, force)
        if started then
            bg_syncing = true
            if isAlive() and renderShelf then renderShelf() end
        end
    end

    local function fetchCloudWithBar(run_extra_sync, post_toast_msg)
        if not R.Cloud.isConfigured() then
            catalog_data = { books = {} }
            merged_progress = {}
            sync_error = nil
            refreshLocalBooks()
            if isAlive() then renderShelf() end
            if post_toast_msg then R.Widgets.showToast(post_toast_msg, 3) end
            return
        end

        local existing_job = R.NimbusProgress.getActiveJob()
        if existing_job then
            if existing_job.reopen then existing_job.reopen() end
            return
        end

        local active_cancel_fn = nil
        local finished = false
        local is_canceled = false
        local prog_dlg
        local provider_label = R.Cloud.getProviderLabel(R.Settings.load().provider)

        local job = {
            kind = "sync",
            pct = 5,
            subtitle = _("Connecting to cloud storage..."),
            detail = provider_label,
            is_background = false,
        }
        R.NimbusProgress.setActiveJob(job)

        local function cleanupAndClose()
            if prog_dlg and not prog_dlg.is_closed then
                prog_dlg:close()
            end
            R.NimbusProgress.clearActiveJob(job)
        end

        local function cancelSync()
            if finished then return end
            finished = true
            is_canceled = true
            if active_cancel_fn then
                local c_fn = active_cancel_fn
                active_cancel_fn = nil
                pcall(c_fn)
            end
            cleanupAndClose()
            R.Widgets.showToast(_("Sync canceled."), 2)
        end

        local function openProgressDialog()
            if finished then return end
            if prog_dlg and not prog_dlg.is_closed then return end
            job.is_background = false
            prog_dlg = R.NimbusProgress:new{
                title = _("Syncing Library"),
                subtitle = job.subtitle,
                detail = job.detail,
                progress = job.pct,
                background_text = _("Background"),
                on_background = function()
                    if finished then return end
                    job.is_background = true
                    R.NimbusProgress.notifyStatus(false)
                    R.Widgets.showToast(_("Syncing library in background..."), 2.5)
                end,
                on_cancel = cancelSync,
            }
            prog_dlg:show()
            R.NimbusProgress.notifyStatus(false)
        end

        job.reopen = openProgressDialog
        job.cancel = cancelSync

        openProgressDialog()

        local function updateJobProgress(pct, subtitle, detail)
            if pct ~= nil then job.pct = pct end
            if subtitle ~= nil then job.subtitle = subtitle end
            if detail ~= nil then job.detail = detail end
            if prog_dlg and not prog_dlg.is_closed then
                prog_dlg:setProgress(job.pct, job.subtitle, job.detail)
            end
            if job.is_background then
                R.NimbusProgress.notifyStatus(true)
            end
        end

        local open_doc_meta = opts.open_doc_info and {
            filepath = opts.open_doc_info.filepath,
            props = opts.open_doc_info.props,
        } or nil

        local function startBackgroundSync()
            if finished or is_canceled then return end
            local _started, cancel_fn = R.Sync.runInBackground(function(report_progress)
                if report_progress then report_progress(25, _("Scanning local books..."), provider_label) end
                R.Sync.yield()
                local local_snapshot = R.Scanner.scanLocalBooks(nil, open_doc_meta)
                R.Sync.yield()

                if report_progress then report_progress(40, _("Loading library catalog..."), provider_label) end
                R.Sync.yield()
                local ok_cat, cat_or_err, cat_meta = false, nil, nil
                R.Sync.loadCatalog(function(ok, res, meta)
                    ok_cat = ok
                    cat_or_err = res
                    cat_meta = meta
                end)
                if not ok_cat or type(cat_or_err) ~= "table" then
                    return { ok = false, err = tostring(cat_or_err or "sync_error") }
                end
                R.Sync.yield()
                -- Re-scan/re-link cached local books against the fresh catalog
                local_snapshot = R.Scanner.getCachedLocalBooks(cat_or_err, open_doc_meta)
                if R.Covers and R.Covers.pruneStaleCovers then
                    pcall(R.Covers.pruneStaleCovers, cat_or_err.books)
                end
                R.Sync.yield()

                if run_extra_sync and R.Sync.syncStats then
                    if report_progress then report_progress(55, _("Syncing reading stats..."), provider_label) end
                    R.Sync.yield()
                    pcall(R.Sync.syncStats, nil, cat_or_err)
                    R.Sync.yield()
                end

                if report_progress then report_progress(70, _("Merging reading progress..."), provider_label) end
                R.Sync.yield()
                local merged = {}
                R.Sync.fetchAllDeviceShards("progress.json", function(ok_p, shards)
                    if ok_p then
                        merged = R.Merge.mergeProgress(shards)
                    end
                end)
                R.Sync.yield()

                merged = R.Sync.collectAndUploadLocalProgress(cat_or_err, local_snapshot, merged)
                R.Sync.yield()
                if R.Sync.reuploadFixedCovers and R.Covers and R.Covers.hasPendingCloudCoverReupload and R.Covers.hasPendingCloudCoverReupload() then
                    pcall(R.Sync.reuploadFixedCovers, cat_or_err, local_snapshot, function(idx, total)
                        if report_progress then
                            local p = math.min(96, 82 + math.floor((idx / math.max(1, total)) * 14))
                            report_progress(p, string.format(_("Upgrading cloud covers (%d/%d)..."), idx, total), provider_label)
                        end
                        R.Sync.yieldIfNeeded()
                    end)
                    R.Sync.yield()
                end
                if R.Sync.backfillRelativeDirs(cat_or_err, local_snapshot) then
                    R.Sync.saveCatalog(cat_or_err, function() end)
                    R.Sync.yield()
                end
                R.Sync.saveCachedCatalog(cat_or_err, merged)
                if R.Sync.cleanupCloudBookFolders and type(cat_meta) == "table" and (cat_meta.removed or 0) > 0 then
                    pcall(R.Sync.cleanupCloudBookFolders, cat_or_err)
                    R.Sync.yield()
                end
                if report_progress then report_progress(100, _("Sync complete"), provider_label) end
                R.Sync.yield()
                return { ok = true }
            end, function(ok_bg, res)
                active_cancel_fn = nil
                if finished or is_canceled then return end
                finished = true
                cleanupAndClose()
                if ok_bg and type(res) == "table" and res.ok then
                    catalog_data, merged_progress = R.Sync.loadCachedCatalog()
                    shelf_cache.mergeLocalProgressIntoMerged()
                    sync_error = nil
                    refreshLocalBooks(false)
                    local cloud_copies = R.Scanner.getCachedLocalBooks(catalog_data)
                    require("nimbus_annotations").publishExisting(cloud_copies)
                    require("nimbus_bookinfo").publishExisting(cloud_copies)
                else
                    sync_error = tostring((type(res) == "table" and res.err) or res or "sync_error")
                end
                if isAlive() then renderShelf() end
                local stats_notice = R.Sync.consumeStatsNotice()
                if post_toast_msg then
                    R.Widgets.showToast(post_toast_msg, 3)
                elseif sync_error then
                    R.Widgets.showToast(_("Sync failed: ") .. tostring(sync_error), 3.5)
                elseif stats_notice then
                    R.Widgets.showToast(stats_notice, 4)
                end
                -- Last, so the question is on top of the shelf.
                if ok_bg and type(res) == "table" and res.ok then
                    require("nimbus_organizer").runAfterSync(catalog_data, function(_moved, notice)
                        refreshLocalBooks(false)
                        if isAlive() then renderShelf() end
                        if notice then R.Widgets.showToast(notice, 4) end
                    end)
                end
            end, {
                user_initiated = true,
                priority = "foreground",
                task = "sync_library",
                lease_s = 90,
                on_progress = function(pct, sub, det)
                    if not finished and not is_canceled then
                        updateJobProgress(pct, sub, det)
                    end
                end,
            })
            active_cancel_fn = cancel_fn
        end

        R.UIManager:nextTick(function()
            if finished or is_canceled then return end
            startBackgroundSync()
        end)
    end

    function shelf_cache.rebuildDisplayData(cfg_param, links_param)
        local cfg = cfg_param or R.Settings.load()
        local active_tab = cfg.library_active_tab or "device"
        local current_filter = cfg.library_filter or "all"
        local q_lower = tostring(search_query or ""):lower()
        local links = links_param or R.Settings.loadBookLinks()
        local download_dir = cfg.download_dir

        local device_by_cloud_id = {}
        for _, b in ipairs(device_books or {}) do
            if b.cloud_id and b.local_path and not device_by_cloud_id[b.cloud_id] then
                device_by_cloud_id[b.cloud_id] = b
            end
        end

        -- Build Cloud list in O(N)
        local root_dirs = R.Scanner.getEffectiveBooksDirs()
        shelf_cache.labelOtherAccounts()
        shelf_cache.cloud_books = {}
        for _, entry in pairs((catalog_data and catalog_data.books) or {}) do
            if not entry.deleted then
                shelf_cache.listings = shelf_cache.listings or {}
                local lp, all_lp, dev_b = getLocalCloudBookPath(entry, device_by_cloud_id, links, download_dir,
                    shelf_cache.listings)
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
                copy.relative_dir = R.Scanner.cloudRelativeDir(copy, lp, root_dirs)
                table.insert(shelf_cache.cloud_books, copy)
            end
        end

        shelf_cache.folder_info = nil
        shelf_cache.display_books = {}
        local use_folders = (q_lower == "" and current_filter == "all")

        if use_folders then
            if active_tab == "device" then
                -- A folder move can remove the folder being shown.
                current_folder = current_folder and require("nimbus_organizer").existingDir(current_folder)
                shelf_cache.folder_info = R.Scanner.listFolderContents(current_folder, device_books, nil, merged_progress)
                current_folder = shelf_cache.folder_info.current_dir
            else
                shelf_cache.folder_info = R.Scanner.listCloudFolderContents(current_cloud_dir, shelf_cache.cloud_books, merged_progress)
                current_cloud_dir = shelf_cache.folder_info.current_dir
            end
            for _, entry in ipairs(shelf_cache.folder_info.items or {}) do
                table.insert(shelf_cache.display_books, entry)
            end
        else
            local matching_folders = {}
            if q_lower ~= "" and current_filter == "all" then
                local fi = (active_tab == "device")
                    and R.Scanner.listFolderContents(current_folder, device_books, nil, merged_progress)
                    or R.Scanner.listCloudFolderContents(current_cloud_dir, shelf_cache.cloud_books, merged_progress)
                for _, f in ipairs((fi and fi.folders) or {}) do
                    local fname = tostring(f.title or f.name or ""):lower()
                    if fname:find(q_lower, 1, true) ~= nil then
                        table.insert(matching_folders, f)
                    end
                end
            end

            local source_list = (active_tab == "device") and device_books or shelf_cache.cloud_books
            for _, item in ipairs(source_list) do
                local prog = merged_progress[item.cloud_id or item.id]
                local status = (prog and prog.status) or item.status or "unread"
                local pass_filter = (current_filter == "all")
                    or (current_filter == "device" and item.local_path ~= nil)
                    or (current_filter == "cloud" and item.local_path == nil)
                    or (current_filter == "reading" and status == "reading")
                    or (current_filter == "finished" and (status == "finished" or status == "complete"))

                local authors_str = type(item.authors) == "table" and table.concat(item.authors, ", ") or tostring(item.authors or "")
                local folder_str = tostring(item.relative_dir or "")
                if folder_str == "" and item.local_path and R.Scanner.getRelativeDir then
                    folder_str = R.Scanner.getRelativeDir(item.local_path, root_dirs) or ""
                end
                local hay = (tostring(item.title or "") .. " " .. authors_str .. " " .. tostring(item.series or "") .. " " .. folder_str):lower()
                local pass_search = (q_lower == "") or hay:find(q_lower, 1, true) ~= nil
                if pass_filter and pass_search then
                    table.insert(shelf_cache.display_books, item)
                end
            end

            R.Scanner.sortItems(shelf_cache.display_books, merged_progress)
            for i = #matching_folders, 1, -1 do
                table.insert(shelf_cache.display_books, 1, matching_folders[i])
            end
        end
        shelf_cache.pages = nil
        shelf_cache.pages_key = nil
        shelf_cache.data_dirty = false
    end

    -- After a render: record how long a page turn took, then get its neighbours ready.
    function shelf_cache.afterRender(info)
        local turned = shelf_cache.last_view == info.view and shelf_cache.last_page ~= info.page
        shelf_cache.last_view, shelf_cache.last_page = info.view, info.page
        if turned then
            local stats = R.Covers.stats or {}
            R.Logger.info(string.format(
                "page_turn page=%d/%d build_ms=%d covers_decoded=%d covers_from_thumbnails=%d covers_in_memory=%d",
                info.page, #info.pages, math.floor(R.time.to_ms(R.time.now() - info.started)),
                stats.decoded or 0, stats.loaded or 0, stats.reused or 0))
        end
        local ahead = {}
        for _, index in ipairs({ info.page + 1, info.page - 1 }) do
            for _, item in ipairs(info.pages[index] or {}) do table.insert(ahead, item) end
        end
        if #ahead > 0 and R.Covers.decodeAhead then
            R.Covers.decodeAhead(ahead, info.book_w, info.book_h, info.folder_w, info.folder_h)
        end
        if #info.pages > 0 and R.Covers.prepareThumbnails then
            -- Later pages first: they are the likeliest to be turned to.
            local rest = {}
            for offset = 0, #info.pages - 1 do
                for _, item in ipairs(info.pages[(info.page - 1 + offset) % #info.pages + 1]) do
                    table.insert(rest, item)
                end
            end
            R.Covers.prepareThumbnails(rest, info.book_w, info.book_h, info.folder_w, info.folder_h)
        end
    end

    renderShelf = function()
        if not isAlive() then return end
        local started = R.time.now()
        render_gen = render_gen + 1
        local my_gen = render_gen
        R.Covers.clearFetchQueue()
        if R.Covers.beginRenderPass then R.Covers.beginRenderPass() end
        sw, sh = R.theme.resolveHomeViewport(opts, is_home)
        if host_container.dimen then
            host_container.dimen.w = sw
            host_container.dimen.h = sh
        end
        local cfg = R.Settings.load()
        if shelf_cache.data_dirty then
            shelf_cache.rebuildDisplayData(cfg)
        end
        local active_tab = cfg.library_active_tab or "device"
        local view_mode = cfg.library_view_mode or "cover"
        local current_filter = cfg.library_filter or "all"
        local configured = R.Cloud.isConfigured()
        local q_lower = tostring(search_query or ""):lower()
        local use_folders = (q_lower == "" and current_filter == "all")
        local cloud_books = shelf_cache.cloud_books
        local folder_info = shelf_cache.folder_info
        local display_books = shelf_cache.display_books

        --- Opens Import Books from Your Cloud, and shows the new books once it is closed.
        local function openImport()
            require("nimbus_ui_import").show(function()
                catalog_data, merged_progress = R.Sync.loadCachedCatalog()
                shelf_cache.data_dirty = true
                refreshLocalBooks(false)
                if isAlive() then renderShelf() end
            end)
        end

        local function showMoreMenu()
            R.Widgets.showCardDialog{
                title = is_home and _("Library Menu") or _("Nimbus Menu"),
                body_widget = function(inner_w, closeDlg)
                    local chevron = function()
                        return R.TextWidget:new{ text = "›", face = R.Font:getFace("cfont", 18), fgcolor = R.theme.color_label_dim }
                    end
                    local rows = {
                        R.Widgets.createMenuRow(_("Accounts..."), chevron(), inner_w, function()
                            closeDlg()
                            R.UIManager:nextTick(function() require("nimbus_ui_accounts").showSwitcher() end)
                        end),
                        R.Widgets.createMenuRow(_("Upload Books..."), chevron(), inner_w, function()
                            closeDlg()
                            UILibrary.showUploadDialog(device_books, opts.open_doc_info, function(uploaded, _, toast_msg)
                                if uploaded then
                                    catalog_data, merged_progress = R.Sync.loadCachedCatalog()
                                    refreshLocalBooks(false)
                                    if isAlive() then renderShelf() end
                                end
                                if toast_msg then
                                    R.Widgets.showToast(toast_msg, 3)
                                end
                            end)
                        end),
                        R.Widgets.createMenuRow(_("Import from Cloud Folder..."), chevron(), inner_w, function()
                            closeDlg()
                            R.UIManager:nextTick(openImport)
                        end),
                        R.Widgets.createMenuRow(_("Sync Now"), chevron(), inner_w, function()
                            closeDlg()
                            fetchCloudWithBar(true)
                        end),
                        R.Widgets.createMenuRow(_("Nimbus Settings..."), chevron(), inner_w, function()
                            closeDlg()
                            local before_cfg = R.Settings.load()
                            local prev_account = R.Accounts.activeId()
                            local prev_root = before_cfg.remote_root or ""
                            local prev_prov = before_cfg.provider or ""
                            local prev_conn = R.Cloud.isConfigured()
                            local prev_dl = before_cfg.download_dir or ""
                            local prev_scan = table.concat(before_cfg.scan_dirs or {}, "\0")
                            R.UISettings.showSettingsDialog(function()
                                local after_cfg = R.Settings.load()
                                local now_conn = R.Cloud.isConfigured()
                                local local_dirs_changed = (after_cfg.download_dir or "") ~= prev_dl
                                    or table.concat(after_cfg.scan_dirs or {}, "\0") ~= prev_scan
                                local cloud_changed = (after_cfg.remote_root or "") ~= prev_root
                                    or R.Accounts.activeId() ~= prev_account
                                    or (after_cfg.provider or "") ~= prev_prov
                                    or now_conn ~= prev_conn
                                    -- Signing in again or editing WebDAV drops the cached catalog.
                                    or R.Sync.loadCachedCatalogMeta().saved_at == 0
                                if cloud_changed then
                                    catalog_data = { books = {} }
                                    merged_progress = {}
                                    sync_error = nil
                                    current_cloud_dir = ""
                                    shelf_cache.folder_page_stack.cloud = {}
                                end
                                shelf_cache.data_dirty = true
                                refreshLocalBooks(local_dirs_changed)
                                if isAlive() then renderShelf() end
                                if cloud_changed and now_conn then
                                    fetchCloudSilently(true)
                                end
                                -- Just connected: offer once to bring in books already in that cloud.
                                -- Switching between accounts is not connecting one.
                                if now_conn and (not prev_conn or (after_cfg.provider or "") ~= prev_prov)
                                        and R.Accounts.count() == 1 then
                                    require("nimbus_ui_import").offerAfterConnect(openImport)
                                end
                            end)
                        end),
                    }
                    if is_home then
                        table.insert(rows, R.Widgets.createMenuRow(_("Open File Browser"), chevron(), inner_w, function()
                            closeDlg()
                            if embedded_fm and embedded_fm._nimbus_orig_fc then
                                local slot = (embedded_fm._navbar_inner and embedded_fm._navbar_inner[1])
                                    and embedded_fm._navbar_inner or embedded_fm[1]
                                embedded_fm._nimbus_browsing_files = true
                                slot[1] = embedded_fm._nimbus_orig_fc
                                embedded_fm.layout = embedded_fm._nimbus_orig_fc.layout
                                R.UIManager:setDirty(embedded_fm, "ui")
                            else
                                UILibrary.close()
                            end
                        end))
                    end
                    return R.Widgets.createMenuList(rows, inner_w)
                end,
                buttons = { { text = _("Close") } },
            }
        end

        -- Option A Header with deterministic OverlapGroup (LeftContainer / CenterContainer / RightContainer)
        local is_sui = R.theme.isSimpleUIActive and R.theme.isSimpleUIActive()
        local icon_sz = R.theme.icon and R.theme.icon(24) or sc(24)
        local icon_pad = sc(5)
        local left_btn = is_home
            and R.Widgets.createIconButton{
                icon = "menu.svg",
                size = icon_sz,
                padding = icon_pad,
                callback = function()
                    openKOReaderTopMenu(embedded_fm)
                end,
            }
            or R.ImageWidget:new{
                file = R.Widgets.getAssetPath("cloud-lightning.svg"),
                width = sc(26),
                height = sc(26),
                scale_factor = 0,
                is_icon = true,
                alpha = true,
            }

        local right_buttons = {
            R.Widgets.createIconButton{
                icon = "more-vertical.svg",
                size = icon_sz,
                padding = icon_pad,
                callback = showMoreMenu,
            },
        }
        if not is_home then
            table.insert(right_buttons, R.HorizontalSpan:new{ width = sc(4) })
            table.insert(right_buttons, R.Widgets.createIconButton{
                icon = "x.svg",
                size = icon_sz,
                padding = icon_pad,
                callback = function()
                    UILibrary.close()
                end,
            })
        end
        local right_group = R.HorizontalGroup:new(right_buttons)

        local header_pad_h = sc(10)
        local header_inner_w = sw - (header_pad_h * 2)
        local left_w = left_btn:getSize().w
        local right_w = right_group:getSize().w
        local gap_w = sc(10)
        local side_reserve = math.max(left_w, right_w)
        local search_bar_w = math.max(sc(140), header_inner_w - (side_reserve * 2) - (gap_w * 2))

        local search_icon_sz = R.theme.icon and R.theme.icon(16) or sc(16)
        local search_icon = R.ImageWidget:new{
            file = R.Widgets.getAssetPath("search.svg"),
            width = search_icon_sz,
            height = search_icon_sz,
            scale_factor = 0,
            is_icon = true,
            alpha = true,
        }
        local has_query = (q_lower ~= "")
        local clear_btn_w = has_query and (search_icon_sz + sc(8)) or 0
        local search_inner_w = search_bar_w - sc(20)
        local search_text_w = math.max(sc(60), search_inner_w - search_icon_sz - sc(8) - clear_btn_w)
        local search_label = R.TextWidget:new{
            text = has_query and search_query or _("Search library..."),
            face = R.Font:getFace("cfont", is_sui and R.theme.fs("body") or 15),
            bold = has_query,
            fgcolor = has_query and R.Blitbuffer.COLOR_BLACK or R.theme.color_label_dim,
            max_width = search_text_w,
        }
        local search_inner_h = math.max(sc(24), search_label:getSize().h + sc(2))
        local search_content = R.OverlapGroup:new{
            dimen = R.Geom:new{ w = search_inner_w, h = search_inner_h },
            R.LeftContainer:new{
                dimen = R.Geom:new{ w = search_inner_w, h = search_inner_h },
                R.HorizontalGroup:new{
                    align = "center",
                    search_icon,
                    R.HorizontalSpan:new{ width = sc(8) },
                    search_label,
                },
            },
        }
        if has_query then
            table.insert(search_content, R.RightContainer:new{
                dimen = R.Geom:new{ w = search_inner_w, h = search_inner_h },
                R.Widgets.createIconButton{
                    icon = "x.svg",
                    size = search_icon_sz,
                    padding = sc(3),
                    callback = function()
                        UILibrary.exitSelectMode(select_state)
                        search_query = ""
                        current_page = 1
                        shelf_cache.folder_page_stack[active_tab] = {}
                        shelf_cache.data_dirty = true
                        renderShelf()
                    end,
                },
            })
        end
        local search_bar = R.Widgets.makeTapItem(
            R.FrameContainer:new{
                padding = sc(5),
                padding_left = sc(9),
                padding_right = sc(9),
                bordersize = sc(1),
                color = has_query and R.Blitbuffer.COLOR_BLACK or R.Blitbuffer.COLOR_DARK_GRAY,
                radius = R.theme.radius_btn or sc(4),
                background = R.Blitbuffer.COLOR_WHITE,
                width = search_bar_w,
                search_content,
            },
            function()
                showSearchDialog(search_query, function(next_q)
                    UILibrary.exitSelectMode(select_state)
                    search_query = next_q
                    current_page = 1
                    shelf_cache.folder_page_stack[active_tab] = {}
                    shelf_cache.data_dirty = true
                    renderShelf()
                end)
            end
        )

        local header_row_h = math.max(left_btn:getSize().h, search_bar:getSize().h, right_group:getSize().h)
        local header_row = R.OverlapGroup:new{
            dimen = R.Geom:new{ w = header_inner_w, h = header_row_h },
            R.LeftContainer:new{
                dimen = R.Geom:new{ w = header_inner_w, h = header_row_h },
                left_btn,
            },
            R.CenterContainer:new{
                dimen = R.Geom:new{ w = header_inner_w, h = header_row_h },
                search_bar,
            },
            R.RightContainer:new{
                dimen = R.Geom:new{ w = header_inner_w, h = header_row_h },
                right_group,
            },
        }
        local header_frame = R.FrameContainer:new{
            padding = sc(8),
            padding_left = header_pad_h,
            padding_right = header_pad_h,
            bordersize = 0,
            background = R.Blitbuffer.COLOR_WHITE,
            width = sw,
            header_row,
        }
        local header_divider = R.LineWidget:new{
            dimen = R.Geom:new{ w = sw, h = sc(1) },
            background = R.Blitbuffer.COLOR_BLACK,
        }

        -- Kindle-Style Two-Tab Switcher (On Device | Cloud)
        local tab_bar = R.Widgets.createTwoTabBar({
            { id = "device", label = string.format(_("On Device (%d)"), #device_books) },
            { id = "cloud", label = string.format(_("Cloud (%d)"), #cloud_books) },
        }, active_tab, sw, function(next_tab)
            local c = R.Settings.load()
            c.library_active_tab = next_tab
            R.Settings.save(c)
            UILibrary.exitSelectMode(select_state)
            current_page = 1
            shelf_cache.data_dirty = true
            renderShelf()
        end)

        -- Sub-toolbar: Selection bar (when select_mode) or Filter/Folder Up + Grid/List + Sync
        local sub_icon_sz = R.theme.icon and R.theme.icon(20) or sc(20)
        local sub_tools
        local sub_left_items = { align = "center" }

        if select_state.active then
            local can_go_up = use_folders and folder_info and folder_info.can_go_up
            if can_go_up then
                table.insert(sub_left_items, R.Widgets.createIconButton{
                    icon = "chevron-left.svg",
                    size = sub_icon_sz,
                    padding = sc(4),
                    callback = function()
                        -- Selection covers one folder level, so leaving the folder ends it.
                        UILibrary.exitSelectMode(select_state)
                        shelf_cache.goUp()
                    end,
                })
            end
            table.insert(sub_left_items, R.TextWidget:new{
                text = can_go_up and tostring(folder_info.current_label or "")
                    or (FILTER_LABELS[current_filter] or _("All Books")),
                face = R.Font:getFace("cfont", is_sui and R.theme.fs("body") or 15),
                bold = true,
                fgcolor = R.Blitbuffer.COLOR_BLACK,
                max_width = math.floor(sw * 0.55),
            })
            sub_tools = R.HorizontalGroup:new{
                align = "center",
                R.Widgets.createButton{
                    text = _("Select all"),
                    padding = sc(3),
                    padding_h = sc(8),
                    text_font_size = R.theme.fs and R.theme.fs("detail") or 14,
                    callback = function()
                        for _, it in ipairs(display_books) do
                            local k = UILibrary.getSelectionKey(it)
                            if k then select_state.map[k] = it end
                        end
                        renderShelf()
                    end,
                },
            }
        else
        sub_tools = R.HorizontalGroup:new{
            align = "center",
            (active_tab == "device" and use_folders) and R.Widgets.createIconButton{
                icon = "folder-plus.svg",
                size = sub_icon_sz,
                padding = sc(4),
                callback = function()
                    shelf_cache.newFolder(folder_info and folder_info.current_dir or shelf_cache.deviceDir())
                end,
            } or R.HorizontalSpan:new{ width = 0 },
            R.HorizontalSpan:new{ width = sc(6) },
            R.Widgets.createIconButton{
                icon = (view_mode == "cover") and "list.svg" or "grid.svg",
                size = sub_icon_sz,
                padding = sc(4),
                callback = function()
                    local c = R.Settings.load()
                    c.library_view_mode = (view_mode == "cover") and "list" or "cover"
                    R.Settings.save(c)
                    current_page = 1
                    shelf_cache.pages = nil
                    shelf_cache.pages_key = nil
                    renderShelf()
                end,
            },
            R.HorizontalSpan:new{ width = sc(6) },
            R.Widgets.createIconButton{
                icon = "refresh-cw.svg",
                size = sub_icon_sz,
                padding = sc(4),
                callback = function()
                    fetchCloudWithBar(true)
                end,
            },
        }
        if use_folders and folder_info and folder_info.can_go_up then
            -- A real back button: a large arrow and a roomy tap area, first on the row.
            local up_icon = R.theme.icon and R.theme.icon(28) or sc(28)
            local up_btn = R.Widgets.makeTapItem(
                R.FrameContainer:new{
                    padding = sc(6),
                    padding_left = 0,
                    padding_right = sc(14),
                    bordersize = 0,
                    R.HorizontalGroup:new{
                        align = "center",
                        R.ImageWidget:new{
                            file = R.Widgets.getAssetPath("chevron-left.svg"),
                            width = up_icon,
                            height = up_icon,
                            scale_factor = 0,
                            is_icon = true,
                            alpha = true,
                        },
                        R.HorizontalSpan:new{ width = sc(4) },
                        R.TextWidget:new{
                            text = tostring(folder_info.current_label or ""),
                            face = R.Font:getFace("cfont", is_sui and R.theme.fs("body") or 17),
                            bold = true,
                            fgcolor = R.Blitbuffer.COLOR_BLACK,
                            max_width = math.floor(sw * 0.5),
                        },
                    },
                },
                function() shelf_cache.goUp() end
            )
            table.insert(sub_left_items, up_btn)
        else
            local filter_lbl_text = (FILTER_LABELS[current_filter] or _("All Books")) .. " ▾"
            local filter_btn = R.Widgets.makeTapItem(
                R.FrameContainer:new{
                    padding = sc(3),
                    padding_left = sc(2),
                    padding_right = sc(6),
                    bordersize = 0,
                    R.TextWidget:new{
                        text = filter_lbl_text,
                        face = R.Font:getFace("cfont", is_sui and (R.theme.fs("detail") + 1) or 14),
                        bold = (current_filter ~= "all"),
                        fgcolor = R.Blitbuffer.COLOR_BLACK,
                    },
                },
                function()
                    showFilterDialog(current_filter, function(next_f)
                        local c = R.Settings.load()
                        c.library_filter = next_f
                        R.Settings.save(c)
                        current_page = 1
                        shelf_cache.folder_page_stack[active_tab] = {}
                        shelf_cache.data_dirty = true
                        renderShelf()
                    end)
                end
            )
            table.insert(sub_left_items, filter_btn)
        end

        shelf_cache.active_status_widget = nil
        if not select_state.active then
            local status_suffix
            local active_job = R.NimbusProgress.getActiveJob and R.NimbusProgress.getActiveJob()
            if active_job then
                status_suffix = UILibrary.formatActiveJobStatus(active_job)
            elseif bg_syncing then
                status_suffix = _("· Syncing...")
            elseif not configured then
                status_suffix = _("· Offline")
            elseif sync_error then
                status_suffix = _("· Sync error")
            else
                status_suffix = string.format("· %d %s", #display_books, #display_books == 1 and _("item") or _("items"))
            end
            -- Which cloud this tab shows, in front of the filter on the same line: only on the Cloud
            -- tab, and only once there is more than one account. The Device tab has no account.
            -- Inside a folder the row belongs to the back button, so the account waits at the top.
            local in_folder = use_folders and folder_info and folder_info.can_go_up
            local account = active_tab == "cloud" and not in_folder and R.Accounts.count() > 1
                and R.Accounts.get(R.Accounts.activeId()) or nil
            if account then
                local face = R.Font:getFace("cfont", is_sui and R.theme.fs("detail") or 14)
                table.insert(sub_left_items, 1, R.HorizontalGroup:new{
                    align = "center",
                    R.Widgets.makeTapItem(R.FrameContainer:new{
                        padding = sc(3),
                        padding_left = 0,
                        padding_right = sc(2),
                        bordersize = 0,
                        R.TextWidget:new{
                            text = account.name .. " ▾",
                            face = face,
                            fgcolor = R.theme.color_label_dim,
                            max_width = math.floor(sw * 0.34),
                        },
                    }, function() require("nimbus_ui_accounts").showSwitcher() end),
                    R.TextWidget:new{ text = " ·  ", face = face, fgcolor = R.theme.color_label_dim },
                })
            end
            local left_fixed_w = 0
            for _i, item in ipairs(sub_left_items) do left_fixed_w = left_fixed_w + item:getSize().w end
            local status_max_w = math.max(sc(60), sw - sc(24) - left_fixed_w - sub_tools:getSize().w - sc(8))
            local is_tappable = (active_job ~= nil and type(active_job.reopen) == "function") or sync_error ~= nil
            local status_lbl = R.TextWidget:new{
                text = status_suffix,
                face = R.Font:getFace("cfont", is_sui and R.theme.fs("detail") or 13),
                bold = active_job ~= nil,
                fgcolor = (active_job ~= nil) and R.Blitbuffer.COLOR_BLACK or R.theme.color_label_dim,
                max_width = status_max_w,
            }
            shelf_cache.active_status_widget = status_lbl
            if is_tappable then
                table.insert(sub_left_items, R.Widgets.makeTapItem(
                    R.FrameContainer:new{
                        padding = sc(3),
                        padding_left = sc(4),
                        padding_right = sc(4),
                        bordersize = 0,
                        status_lbl,
                    },
                    function()
                        local cur_job = R.NimbusProgress.getActiveJob and R.NimbusProgress.getActiveJob()
                        if cur_job and cur_job.reopen then
                            cur_job.reopen()
                        elseif sync_error then
                            fetchCloudWithBar(true)
                        end
                    end
                ))
            else
                table.insert(sub_left_items, status_lbl)
            end
        end
        end
        local sub_left = R.HorizontalGroup:new(sub_left_items)

        local sub_toolbar = R.FrameContainer:new{
            padding = sc(4),
            padding_left = sc(12),
            padding_right = sc(10),
            bordersize = 0,
            width = sw,
            background = R.Blitbuffer.COLOR_WHITE,
            R.OverlapGroup:new{
                dimen = R.Geom:new{ w = sw - sc(22), h = math.max(sub_left:getSize().h, sub_tools:getSize().h) },
                R.LeftContainer:new{
                    dimen = R.Geom:new{ w = sw - sc(22), h = math.max(sub_left:getSize().h, sub_tools:getSize().h) },
                    sub_left,
                },
                R.RightContainer:new{
                    dimen = R.Geom:new{ w = sw - sc(22), h = math.max(sub_left:getSize().h, sub_tools:getSize().h) },
                    sub_tools,
                },
            },
        }
        local sub_divider = R.LineWidget:new{
            dimen = R.Geom:new{ w = sw, h = sc(1) },
            background = R.theme.color_bg_dim,
        }

        local prev_btn = R.Widgets.createButton{
            text = _("‹ Prev"),
            padding = sc(8),
            padding_h = sc(14),
            consume_hold = true,
            callback = function()
                if current_page > 1 then current_page = current_page - 1; renderShelf() end
            end,
        }
        local next_btn = R.Widgets.createButton{
            text = _("Next ›"),
            padding = sc(8),
            padding_h = sc(14),
            consume_hold = true,
            callback = function()
                if current_page < total_pages then current_page = current_page + 1; renderShelf() end
            end,
        }
        local page_label_fs = is_sui and R.theme.fs("body") or 16
        local page_label_probe = R.TextWidget:new{
            text = string.format("%d / %d", 1, 1),
            face = R.Font:getFace("cfont", page_label_fs),
            fgcolor = R.theme.color_label_dim,
        }
        local header_h = header_frame:getSize().h + sc(1) + tab_bar:getSize().h + sub_toolbar:getSize().h + sc(1)
        local footer_h = math.max(sc(48), prev_btn:getSize().h + sc(10), next_btn:getSize().h + sc(10), page_label_probe:getSize().h + sc(10))
        local pager_h = footer_h
        local function selectionFooter(page, total)
            local picked = function() return UILibrary.getSelectedList(select_state) end
            local actions = {}
            if active_tab == "device" then
                table.insert(actions, { icon = "scissors.svg", label = R.KO("Cut"),
                    callback = function() shelf_cache.copyToClipboard("cut", picked()) end })
                table.insert(actions, { icon = "copy.svg", label = R.KO("Copy"),
                    callback = function() shelf_cache.copyToClipboard("copy", picked()) end })
            end
            table.insert(actions, { icon = "more-horizontal.svg", label = _("More"),
                callback = function() shelf_cache.showSelectionActions() end })
            table.insert(actions, { icon = "check.svg", label = _("Done"),
                callback = function()
                    UILibrary.exitSelectMode(select_state)
                    renderShelf()
                end })
            return UILibrary.buildSelectionFooter{
                width = sw,
                count = UILibrary.countSelected(select_state),
                page = page,
                total = total,
                on_prev = function() if current_page > 1 then current_page = current_page - 1; renderShelf() end end,
                on_next = function() if current_page < total_pages then current_page = current_page + 1; renderShelf() end end,
                actions = actions,
            }
        end
        local dock = nil
        if select_state.active then
            footer_h = selectionFooter(1, 1):getSize().h
        elseif active_tab == "device" and use_folders then
            local clip = R.Clipboard.get()
            if clip then
                local dest = folder_info and folder_info.current_dir or shelf_cache.deviceDir()
                dock = R.PasteUI.buildDock{
                    state = clip,
                    dest = dest,
                    width = sw,
                    on_paste = function() shelf_cache.pasteInto(dest) end,
                    on_clear = function()
                        R.Clipboard.clear()
                        renderShelf()
                    end,
                }
                footer_h = pager_h + dock:getSize().h
            end
        end
        local avail_h = sh - header_h - footer_h

        local title_fs = R.theme.fs and R.theme.fs("detail") or 14
        local grid = R.theme.computeCoverGrid{
            avail_h = avail_h,
            sw = sw,
            cols = 3,
            margin_h = is_sui and sc(10) or sc(14),
            grid_gap = is_sui and sc(10) or sc(12),
            title_slot_h = 0,
            title_gap = 0,
            min_gap_v = sc(8),
            max_gap_v = sc(24),
        }
        local COLS = grid.cols
        local grid_gap = grid.grid_gap
        local margin_h = grid.margin_h
        local cell_w = grid.cell_w
        local content_w = grid.row_total_w
        local content_inner = content_w - sc(12)
        local grid_gap_v = grid.grid_gap_v
        local cover_slot_w = grid.cover_slot_w
        local cover_slot_h = grid.cover_slot_h
        local cover_row_h = grid.cover_row_h

        local per_page = (view_mode == "cover")
            and grid.per_page
            -- A list row is its thumbnail, padding and divider; a short estimate clips the last row.
            or math.max(1, math.floor(avail_h / (is_sui and sc(100) or (sc(8) * 2 + sc(76) + sc(1)))))
        local cur_page_key = tostring(view_mode) .. ":" .. tostring(per_page)

        if not shelf_cache.pages or shelf_cache.pages_key ~= cur_page_key then
            local p_list = {}
            if #display_books > 0 then
                for i = 1, #display_books, per_page do
                    local chunk = {}
                    for k = i, math.min(#display_books, i + per_page - 1) do
                        table.insert(chunk, display_books[k])
                    end
                    table.insert(p_list, chunk)
                end
            end
            shelf_cache.pages = p_list
            shelf_cache.pages_key = cur_page_key
        end

        local pages = shelf_cache.pages or {}
        total_pages = math.max(1, #pages)
        if current_page > total_pages then current_page = total_pages end
        local cur_page_books = pages[current_page] or {}
        local page_content_vg = R.VerticalGroup:new{ align = "left" }

        local function getProgressBadge(item)
            if item.is_folder then return nil end
            local prog = merged_progress[item.cloud_id or item.id]
            local pct = (prog and prog.percent) or item.percent or 0
            local status = (prog and prog.status) or item.status
            if status == "finished" or status == "complete" then
                return _("Done"), true
            elseif pct > 0 then
                return string.format("%d%%", math.floor(pct * 100 + 0.5)), false
            end
            return nil
        end

        local function getStatusBadge(item)
            if item.is_folder then
                return string.format("%d", item.book_count or 0), false
            end
            if configured and item.is_in_cloud and item.local_path then
                return _("Synced"), true
            elseif item.local_path then
                return _("Local"), false
            end
            return _("Cloud"), false
        end

        local function makeBookActionOpts()
            return {
                on_open_book = function(path)
                    if not embedded_fm then UILibrary.close() end
                    if on_open_book then on_open_book(path) end
                end,
                on_upload_single = function(single)
                    UILibrary.uploadBookBatch({ single }, opts.open_doc_info and opts.open_doc_info.open_doc, function(ok, _, toast_msg)
                        if ok then
                            catalog_data, merged_progress = R.Sync.loadCachedCatalog()
                            refreshLocalBooks(false)
                            if isAlive() then renderShelf() end
                        end
                        if toast_msg then
                            R.Widgets.showToast(toast_msg, 3)
                        end
                    end)
                end,
                on_downloaded = function(dl_item, dest)
                    dl_item.local_path = dest
                    dl_item.all_local_paths = { dest }
                    local reg_item = R.Scanner.registerDownloadedBook and R.Scanner.registerDownloadedBook(dest, dl_item)
                    if reg_item then
                        local found = false
                        for idx, b in ipairs(device_books) do
                            if b.local_path == dest or (dl_item.id and b.cloud_id == dl_item.id) then
                                device_books[idx] = reg_item
                                found = true
                                break
                            end
                        end
                        if not found then
                            table.insert(device_books, reg_item)
                            table.sort(device_books, function(a, b)
                                return tostring(a.title or ""):lower() < tostring(b.title or ""):lower()
                            end)
                        end
                    else
                        refreshLocalBooks(false)
                    end
                    shelf_cache.data_dirty = true
                    if isAlive() then renderShelf() end
                end,
                on_offload_local = function(offloaded)
                    offloadLocalFiles(R.Scanner.localPathsOf(offloaded), _("Offloaded from device."))
                end,
                on_delete_cloud = function(target_item)
                    local target_id = target_item.cloud_id or target_item.id
                    local prog_dlg = R.NimbusProgress:new{
                        title = _("Delete from Cloud"),
                        subtitle = tostring(target_item.title or _("Book")),
                        detail = _("Updating cloud catalog..."),
                        progress = 30,
                    }
                    prog_dlg:show()
                    R.UIManager:nextTick(function()
                        R.Sync.deleteCloudBook(target_id, target_item, function(ok, res)
                            prog_dlg:close()
                            if ok then
                                if type(res) == "table" and res.books then
                                    catalog_data = res
                                elseif catalog_data and catalog_data.books and catalog_data.books[target_id] then
                                    catalog_data.books[target_id].deleted = true
                                end
                                R.Sync.saveCachedCatalog(catalog_data, merged_progress)
                                refreshLocalBooks(false)
                                if isAlive() then renderShelf() end
                                R.Widgets.showToast(_("Deleted from Nimbus Cloud."), 2)
                            else
                                R.Widgets.showToast(_("Failed to delete from cloud: ") .. tostring(res), 4)
                            end
                        end)
                    end)
                end,
                on_progress_changed = function()
                    shelf_cache.mergeLocalProgressIntoMerged()
                    shelf_cache.data_dirty = true
                    if isAlive() then renderShelf() end
                end,
                current_folder = (active_tab == "device") and (current_folder or (R.Scanner.getEffectiveBooksDirs()[1])) or nil,
                on_start_select = function(start_item) shelf_cache.startSelect(start_item) end,
                on_clip = (active_tab == "device") and function(mode, clip_item)
                    shelf_cache.copyToClipboard(mode, { clip_item })
                end or nil,
                on_paste = (active_tab == "device") and function()
                    shelf_cache.pasteInto(shelf_cache.deviceDir())
                end or nil,
                can_paste = active_tab == "device"
                    and R.Clipboard.canPasteInto(R.Clipboard.get(), shelf_cache.deviceDir()) == true,
                on_show_folder = function(target_path)
                    if embedded_fm and embedded_fm._nimbus_orig_fc then
                        local slot = (embedded_fm._navbar_inner and embedded_fm._navbar_inner[1])
                            and embedded_fm._navbar_inner or embedded_fm[1]
                        embedded_fm._nimbus_browsing_files = true
                        slot[1] = embedded_fm._nimbus_orig_fc
                        embedded_fm.layout = embedded_fm._nimbus_orig_fc.layout
                        if embedded_fm.file_chooser and embedded_fm.file_chooser.changeToPath then
                            local dir = target_path:match("^(.*)[/\\][^/\\]+$") or target_path
                            embedded_fm.file_chooser:changeToPath(dir, target_path)
                        end
                        R.UIManager:setDirty(embedded_fm, "ui")
                    else
                        UILibrary.close()
                        local ok_fm_mod, FM = pcall(require, "apps/filemanager/filemanager")
                        local inst = ok_fm_mod and FM and FM.instance
                        if inst and inst.file_chooser and inst.file_chooser.changeToPath then
                            local dir = target_path:match("^(.*)[/\\][^/\\]+$") or target_path
                            inst.file_chooser:changeToPath(dir, target_path)
                        end
                    end
                end,
                on_refresh = function(force_rescan)
                    refreshLocalBooks(force_rescan)
                    if isAlive() then renderShelf() end
                end,
            }
        end

        local function handlePrimaryTap(item)
            if select_state.active then
                UILibrary.toggleItemSelection(select_state, item)
                renderShelf()
                return
            end
            if item.is_folder then
                table.insert(shelf_cache.folder_page_stack[active_tab], current_page)
                if active_tab == "device" then
                    current_folder = item.path
                else
                    current_cloud_dir = item.path
                end
                search_query = ""
                current_page = 1
                shelf_cache.data_dirty = true
                renderShelf()
                return
            end
            if item.local_path then
                if not embedded_fm then UILibrary.close() end
                if on_open_book then on_open_book(item.local_path) end
            else
                UILibrary.showBookDetailModal(item, merged_progress[item.cloud_id or item.id], makeBookActionOpts())
            end
        end

        local function folderMenuCtx()
            return {
                active_tab = active_tab,
                shelf_cache = shelf_cache,
                embedded_fm = embedded_fm,
                select_state = select_state,
                getDeviceBooks = function() return device_books end,
                getCatalog = function() return catalog_data end,
                setCatalog = function(c) catalog_data = c end,
                getMerged = function() return merged_progress end,
                getSelectionKey = UILibrary.getSelectionKey,
                closeLibrary = UILibrary.close,
                handlePrimaryTap = handlePrimaryTap,
                startSelect = shelf_cache.startSelect,
                copyToClipboard = shelf_cache.copyToClipboard,
                pasteInto = shelf_cache.pasteInto,
                newFolder = shelf_cache.newFolder,
                booksInFolder = shelf_cache.booksInFolder,
                uploadBooks = function(list, already_in_cloud)
                    UILibrary.uploadBookBatch(list, opts.open_doc_info and opts.open_doc_info.open_doc, function(ok, _, toast_msg)
                        if ok then
                            catalog_data, merged_progress = R.Sync.loadCachedCatalog()
                            refreshLocalBooks(false)
                            if isAlive() then renderShelf() end
                        end
                        if toast_msg then R.Widgets.showToast(toast_msg, 3) end
                    end, already_in_cloud)
                end,
                refreshLocalBooks = refreshLocalBooks,
                renderShelf = function() renderShelf() end,
                isAlive = function() return isAlive() end,
            }
        end

        shelf_cache.showSelectionActions = function()
            UILibrary.showBatchActionsDialog(UILibrary.getSelectedList(select_state), {
                books_in_folder = shelf_cache.booksInFolder,
                on_delete_folders = (active_tab == "device") and function(folders, books)
                    R.FolderMenu.confirmDelete(folders, books, folderMenuCtx(), function()
                        UILibrary.exitSelectMode(select_state)
                    end)
                end or nil,
                on_exit_select = function() UILibrary.exitSelectMode(select_state) end,
                on_refresh = function(force_rescan)
                    refreshLocalBooks(force_rescan)
                    if isAlive() then renderShelf() end
                end,
                on_upload_batch = function(batch_list, already_in_cloud)
                    UILibrary.uploadBookBatch(batch_list, opts.open_doc_info and opts.open_doc_info.open_doc, function(ok, _, toast_msg)
                        if ok then
                            catalog_data, merged_progress = R.Sync.loadCachedCatalog()
                            shelf_cache.mergeLocalProgressIntoMerged()
                            refreshLocalBooks(false)
                            if isAlive() then renderShelf() end
                        end
                        if toast_msg then R.Widgets.showToast(toast_msg, 3) end
                    end, already_in_cloud)
                end,
                on_offload_batch = function(off_list)
                    local paths = {}
                    for _, book in ipairs(off_list) do
                        for _, p in ipairs(R.Scanner.localPathsOf(book, book.offload_scope)) do
                            table.insert(paths, p)
                        end
                    end
                    offloadLocalFiles(paths, string.format(_("Offloaded %d book(s)."), #off_list))
                end,
                on_delete_cloud_batch = function(cloud_list)
                    R.Sync.deleteCloudBooksBatch(cloud_list, function(ok_bg, res)
                        if ok_bg and type(res) == "table" and res.ok then
                            if res.catalog then catalog_data = res.catalog end
                            refreshLocalBooks(false)
                            if isAlive() then renderShelf() end
                            R.Widgets.showToast(string.format(_("Deleted %d book(s) from Cloud."), res.count or #cloud_list), 2.5)
                        else
                            R.Widgets.showToast(_("Failed to delete from cloud: ") .. tostring((type(res) == "table" and res.err) or res), 4)
                        end
                    end)
                end,
            })
        end

        local function openActionsMenu(item)
            if select_state.active then
                if not UILibrary.isItemSelected(select_state, item) then
                    UILibrary.toggleItemSelection(select_state, item)
                    renderShelf()
                end
                shelf_cache.showSelectionActions()
                return
            end
            if item.is_folder then
                R.FolderMenu.show(item, folderMenuCtx())
                return
            end
            UILibrary.showBookActionsMenu(item, merged_progress[item.cloud_id or item.id], makeBookActionOpts())
        end

        if #display_books == 0 then
            local empty_msg
            if has_query or current_filter ~= "all" then
                empty_msg = _("No books match your search or filter.\n\nTap ✕ in the search bar or change the filter above.")
            elseif active_tab == "device" and folder_info and folder_info.can_go_up then
                empty_msg = _("This folder is empty.\n\nPaste what you cut, or make a folder inside it.")
            elseif active_tab == "device" then
                empty_msg = _("No books found in this folder.\n\nSet your Book Folder in Settings or open a book in KOReader.")
            elseif not configured then
                empty_msg = _("Cloud storage is not connected yet.\n\nTap ⋯ → Nimbus Settings to connect Google Drive, OneDrive, Dropbox, or WebDAV.")
            else
                empty_msg = _("No books in Cloud yet.\n\nSwitch to On Device or tap ⋯ → Upload Books to add books.")
            end
            local empty_content = R.TextBoxWidget:new{
                text = empty_msg,
                face = R.Font:getFace("cfont", R.theme.fs and R.theme.fs("body") or 16),
                fgcolor = R.Blitbuffer.COLOR_BLACK,
                width = sw - sc(48),
                alignment = "center",
            }
            -- An empty cloud library: offer to bring in books that are already in the cloud.
            if active_tab ~= "device" and configured and not has_query and current_filter == "all"
                and require("nimbus_ui_import").isSupported() then
                empty_content = R.VerticalGroup:new{
                    align = "center",
                    R.TextBoxWidget:new{
                        text = _("No books in Cloud yet.\n\nUpload books from this device with ⋯ → Upload Books, or import books that are already in your cloud storage, such as a Calibre library."),
                        face = R.Font:getFace("cfont", R.theme.fs and R.theme.fs("body") or 16),
                        fgcolor = R.Blitbuffer.COLOR_BLACK,
                        width = sw - sc(48),
                        alignment = "center",
                    },
                    R.VerticalSpan:new{ width = sc(16) },
                    R.Widgets.createButton{
                        text = _("Import from Cloud Folder"),
                        is_primary = true,
                        callback = openImport,
                    },
                }
            end
            table.insert(page_content_vg, R.FrameContainer:new{
                padding = sc(30),
                bordersize = 0,
                width = sw,
                R.CenterContainer:new{
                    dimen = R.Geom:new{ w = sw - sc(48), h = math.max(sc(80), avail_h - sc(70)) },
                    empty_content,
                },
            })
        elseif view_mode == "list" then
            for idx, item in ipairs(cur_page_books) do
                local p_text, p_hl = getProgressBadge(item)
                local prog_w = p_text and R.Widgets.createBadge(p_text, p_hl) or nil
                local s_text, s_hl = getStatusBadge(item)
                local status_w = R.Widgets.createBadge(s_text, s_hl)
                local dots_w = (not item.is_folder) and R.Widgets.createIconButton{
                    icon = "more-vertical.svg",
                    size = R.theme.icon and R.theme.icon(18) or sc(18),
                    padding = sc(4),
                    callback = function() openActionsMenu(item) end,
                } or nil
                local right_cluster = R.HorizontalGroup:new{
                    align = "center",
                    status_w or R.HorizontalSpan:new{ width = 0 },
                    (status_w and prog_w) and R.HorizontalSpan:new{ width = sc(4) } or R.HorizontalSpan:new{ width = 0 },
                    prog_w or R.HorizontalSpan:new{ width = 0 },
                    dots_w and R.HorizontalSpan:new{ width = sc(4) } or R.HorizontalSpan:new{ width = 0 },
                    dots_w or R.HorizontalSpan:new{ width = 0 },
                }
                if select_state.active then
                    right_cluster = R.HorizontalGroup:new{ R.HorizontalSpan:new{ width = 0 } }
                end
                local right_reserve = right_cluster:getSize().w + sc(8)
                local thumb_w, thumb_h = sc(54), sc(76)
                local text_w = content_inner - right_reserve - thumb_w - sc(10)

                local thumb_frame
                if item.is_folder then
                    thumb_frame = R.FrameContainer:new{
                        bordersize = sc(1),
                        color = R.Blitbuffer.COLOR_DARK_GRAY,
                        background = R.Blitbuffer.COLOR_LIGHT_GRAY,
                        padding = 0,
                        width = thumb_w,
                        height = thumb_h,
                        R.CenterContainer:new{
                            dimen = R.Geom:new{ w = thumb_w, h = thumb_h },
                            R.ImageWidget:new{
                                file = R.Widgets.getAssetPath("folder.svg"),
                                width = sc(28),
                                height = sc(28),
                                scale_factor = 0,
                                is_icon = true,
                                alpha = true,
                            },
                        },
                    }
                else
                    local cached_cover = R.Covers.getCachedCoverPath(item)
                    local thumb_widget = cached_cover and R.Covers.createCoverImageWidget(cached_cover, thumb_w, thumb_h)
                    if not thumb_widget then
                        thumb_widget = R.Covers.createPlaceholderWidget(thumb_w, thumb_h, item.title)
                    end
                    thumb_frame = R.FrameContainer:new{
                        bordersize = 0,
                        padding = 0,
                        width = thumb_w,
                        height = thumb_h,
                        R.CenterContainer:new{
                            dimen = R.Geom:new{ w = thumb_w, h = thumb_h },
                            thumb_widget,
                        },
                    }
                    local function applyListThumb(new_img)
                        if my_gen ~= render_gen or not new_img or not isAlive() or not thumb_frame or not thumb_frame[1] then return end
                        thumb_frame[1][1] = new_img
                        dirtyHost()
                    end
                    if not cached_cover then
                        R.Covers.enqueueFetchCover(item, function(loaded_path)
                            if my_gen ~= render_gen or not loaded_path or not isAlive() then return end
                            R.Covers.enqueueDecodeCover(loaded_path, thumb_w, thumb_h, applyListThumb)
                        end, opts.open_doc_info and opts.open_doc_info.open_doc)
                    end
                end

                local sub_line
                if item.is_folder then
                    sub_line = string.format(_("Folder · %d %s"), item.book_count or 0, (item.book_count == 1) and _("book") or _("books"))
                else
                    local authors_str = type(item.authors) == "table" and table.concat(item.authors, ", ") or tostring(item.authors or "")
                    sub_line = (authors_str ~= "" and (authors_str .. "  ·  ") or "") .. tostring(item.format or ""):upper()
                end
                local sel_cb_w = select_state.active and R.ImageWidget:new{
                    file = R.Widgets.getAssetPath(UILibrary.isItemSelected(select_state, item) and "check-square.svg" or "square.svg"),
                    width = R.theme.icon and R.theme.icon(20) or sc(20),
                    height = R.theme.icon and R.theme.icon(20) or sc(20),
                    scale_factor = 0,
                    is_icon = true,
                    alpha = true,
                } or nil
                local sel_extra_w = sel_cb_w and (sel_cb_w:getSize().w + sc(8)) or 0
                local row_left_items = { align = "center" }
                if sel_cb_w then
                    table.insert(row_left_items, sel_cb_w)
                    table.insert(row_left_items, R.HorizontalSpan:new{ width = sc(8) })
                end
                table.insert(row_left_items, thumb_frame)
                table.insert(row_left_items, R.HorizontalSpan:new{ width = sc(10) })
                table.insert(row_left_items, R.VerticalGroup:new{
                    align = "left",
                    R.TextWidget:new{
                        text = tostring(item.title or _("Untitled")),
                        face = R.Font:getFace("cfont", is_sui and R.theme.fs("subtitle") or 18),
                        bold = true,
                        fgcolor = R.Blitbuffer.COLOR_BLACK,
                        max_width = math.max(sc(60), text_w - sel_extra_w),
                    },
                    R.VerticalSpan:new{ width = sc(2) },
                    R.TextWidget:new{
                        text = sub_line,
                        face = R.Font:getFace("cfont", is_sui and (R.theme.fs("detail") + 1) or 15),
                        fgcolor = R.theme.color_label_dim,
                        max_width = math.max(sc(60), text_w - sel_extra_w),
                    },
                })
                local row_left = R.HorizontalGroup:new(row_left_items)
                local total_h = math.max(row_left:getSize().h, right_cluster:getSize().h)
                local tap_left = R.Widgets.makeTapItem(
                    R.FrameContainer:new{ padding = 0, bordersize = 0, width = content_inner - right_reserve, row_left },
                    function() handlePrimaryTap(item) end,
                    function() openActionsMenu(item) end
                )
                local row_overlap = R.OverlapGroup:new{
                    dimen = R.Geom:new{ w = content_inner, h = total_h },
                    R.LeftContainer:new{ dimen = R.Geom:new{ w = content_inner, h = total_h }, tap_left },
                    R.RightContainer:new{ dimen = R.Geom:new{ w = content_inner, h = total_h }, right_cluster },
                }

                table.insert(page_content_vg, R.HorizontalGroup:new{
                    R.HorizontalSpan:new{ width = margin_h },
                    R.FrameContainer:new{ padding = sc(8), bordersize = 0, width = content_w, row_overlap },
                    R.HorizontalSpan:new{ width = margin_h },
                })
                table.insert(page_content_vg, R.HorizontalGroup:new{
                    R.HorizontalSpan:new{ width = margin_h },
                    R.LineWidget:new{ dimen = R.Geom:new{ w = content_w, h = sc(1) }, background = R.theme.color_bg_dim },
                    R.HorizontalSpan:new{ width = margin_h },
                })
            end
        else
            table.insert(page_content_vg, R.VerticalSpan:new{ width = grid_gap_v })
            local current_row_widgets = {}
            for i, item in ipairs(cur_page_books) do
                local cover_slot
                if item.is_folder then
                    local mosaic = R.Covers.createFolderMosaicWidget(
                        item.sample_books,
                        cover_slot_w,
                        cover_slot_h,
                        function()
                            if my_gen == render_gen and isAlive() then dirtyHost() end
                        end,
                        opts.open_doc_info and opts.open_doc_info.open_doc,
                        function()
                            return my_gen == render_gen and isAlive()
                        end
                    )
                    cover_slot = R.BottomContainer:new{
                        dimen = R.Geom:new{ w = cover_slot_w, h = cover_slot_h },
                        mosaic,
                    }
                else
                    local cached_cover = R.Covers.getCachedCoverPath(item)
                    local cover_img = cached_cover and R.Covers.createCoverImageWidget(cached_cover, cover_slot_w, cover_slot_h)
                    if not cover_img then
                        cover_img = R.Covers.createPlaceholderWidget(cover_slot_w, cover_slot_h, item.title)
                    end
                    cover_slot = R.BottomContainer:new{
                        dimen = R.Geom:new{ w = cover_slot_w, h = cover_slot_h },
                        cover_img,
                    }
                    local function applyGridCover(new_img)
                        if my_gen ~= render_gen or not new_img or not isAlive() or not cover_slot then return end
                        cover_slot[1] = new_img
                        dirtyHost()
                    end
                    if not cached_cover then
                        R.Covers.enqueueFetchCover(item, function(loaded_path)
                            if my_gen ~= render_gen or not loaded_path or not isAlive() then return end
                            R.Covers.enqueueDecodeCover(loaded_path, cover_slot_w, cover_slot_h, applyGridCover)
                        end, opts.open_doc_info and opts.open_doc_info.open_doc)
                    end
                end

                local cover_with_badge = R.OverlapGroup:new{
                    dimen = R.Geom:new{ w = cover_slot_w, h = cover_slot_h },
                    cover_slot,
                }
                if item.is_folder then
                    local folder_lbl = R.FrameContainer:new{
                        padding = sc(2),
                        padding_left = sc(5),
                        padding_right = sc(5),
                        bordersize = sc(1),
                        color = R.Blitbuffer.COLOR_BLACK,
                        background = R.Blitbuffer.COLOR_WHITE,
                        R.TextWidget:new{
                            text = tostring(item.title or _("Untitled")),
                            face = R.Font:getFace("cfont", R.theme.fs and R.theme.fs("caption") or 12),
                            bold = true,
                            fgcolor = R.Blitbuffer.COLOR_BLACK,
                            max_width = cover_slot_w - sc(18),
                        },
                    }
                    table.insert(cover_with_badge, R.CenterContainer:new{
                        dimen = R.Geom:new{ w = cover_slot_w, h = folder_lbl:getSize().h + sc(8) },
                        R.FrameContainer:new{
                            padding = sc(4),
                            bordersize = 0,
                            folder_lbl,
                        },
                    })
                    local count_badge = R.Widgets.createCircleBadge{
                        text = string.format("%d", item.book_count or 0),
                    }
                    table.insert(cover_with_badge, R.BottomContainer:new{
                        dimen = R.Geom:new{ w = cover_slot_w, h = cover_slot_h },
                        R.LeftContainer:new{
                            dimen = R.Geom:new{ w = cover_slot_w, h = count_badge:getSize().h + sc(12) },
                            R.FrameContainer:new{
                                padding = sc(6),
                                bordersize = 0,
                                count_badge,
                            },
                        },
                    })
                else
                    local p_text, p_hl = getProgressBadge(item)
                    if p_text then
                        local tag_w = R.Widgets.createCornerTag(p_hl and string.upper(p_text) or p_text)
                        table.insert(cover_with_badge, R.RightContainer:new{
                            dimen = R.Geom:new{ w = cover_slot_w, h = tag_w:getSize().h },
                            R.FrameContainer:new{
                                padding = 0,
                                padding_right = sc(6),
                                bordersize = 0,
                                tag_w,
                            },
                        })
                    end
                    if active_tab == "cloud" and item.local_path then
                        local check_badge = R.Widgets.createCircleBadge{ icon = "check-white.svg" }
                        table.insert(cover_with_badge, R.BottomContainer:new{
                            dimen = R.Geom:new{ w = cover_slot_w, h = cover_slot_h },
                            R.LeftContainer:new{
                                dimen = R.Geom:new{ w = cover_slot_w, h = check_badge:getSize().h + sc(12) },
                                R.FrameContainer:new{
                                    padding = sc(6),
                                    bordersize = 0,
                                    check_badge,
                                },
                            },
                        })
                    end
                end

                if select_state.active then
                    local chosen = UILibrary.isItemSelected(select_state, item)
                    if chosen then
                        table.insert(cover_with_badge, R.Widgets.createSelectionFrame(cover_slot_w, cover_slot_h))
                    end
                    local badge = R.Widgets.createCircleBadge(chosen and { icon = "check-white.svg" } or { empty = true })
                    table.insert(cover_with_badge, R.LeftContainer:new{
                        dimen = R.Geom:new{ w = cover_slot_w, h = badge:getSize().h + sc(12) },
                        R.FrameContainer:new{ padding = sc(6), bordersize = 0, badge },
                    })
                end

                local cell_content = R.Widgets.makeTapItem(
                    cover_with_badge,
                    function() handlePrimaryTap(item) end,
                    function() openActionsMenu(item) end
                )
                table.insert(current_row_widgets, R.FrameContainer:new{
                    padding = 0,
                    bordersize = 0,
                    width = cell_w,
                    cell_content,
                })

                if #current_row_widgets == COLS or i == #cur_page_books then
                    local row_items = { R.HorizontalSpan:new{ width = margin_h } }
                    for col_i, cell in ipairs(current_row_widgets) do
                        if col_i > 1 then table.insert(row_items, R.HorizontalSpan:new{ width = grid_gap }) end
                        table.insert(row_items, cell)
                    end
                    table.insert(row_items, R.HorizontalSpan:new{ width = margin_h })
                    local row_group = R.HorizontalGroup:new(row_items)
                    row_group.align = "top"
                    table.insert(page_content_vg, row_group)
                    table.insert(page_content_vg, R.VerticalSpan:new{ width = grid_gap_v })
                    current_row_widgets = {}
                end
            end
        end

        local page_label = R.TextWidget:new{
            text = string.format("%d / %d", current_page, total_pages),
            face = R.Font:getFace("cfont", page_label_fs),
            fgcolor = R.theme.color_label_dim,
        }
        local prev_w, next_w = prev_btn:getSize().w, next_btn:getSize().w
        local nav_gap = sc(20)
        local footer_frame = R.FrameContainer:new{
            padding_top = sc(4),
            padding_bottom = sc(6),
            padding_left = sc(10),
            padding_right = sc(10),
            bordersize = 0,
            background = R.Blitbuffer.COLOR_WHITE,
            width = sw,
            height = pager_h,
            R.CenterContainer:new{
                dimen = R.Geom:new{ w = sw - sc(20), h = pager_h - sc(10) },
                R.HorizontalGroup:new{
                    align = "center",
                    current_page > 1 and prev_btn or R.HorizontalSpan:new{ width = prev_w },
                    R.HorizontalSpan:new{ width = nav_gap },
                    page_label,
                    R.HorizontalSpan:new{ width = nav_gap },
                    current_page < total_pages and next_btn or R.HorizontalSpan:new{ width = next_w },
                },
            },
        }

        if select_state.active then
            footer_frame = R.FrameContainer:new{
                bordersize = 0,
                padding = 0,
                background = R.Blitbuffer.COLOR_WHITE,
                selectionFooter(current_page, total_pages),
            }
        elseif dock then
            footer_frame = R.VerticalGroup:new{ align = "left", dock, footer_frame }
        end

        local top_margin = 0
        local shelf_bg = R.FrameContainer:new{
            padding = 0,
            bordersize = 0,
            background = R.Blitbuffer.COLOR_WHITE,
            width = sw,
            height = sh,
            R.OverlapGroup:new{
                dimen = R.Geom:new{ w = sw, h = sh },
                R.VerticalGroup:new{
                    align = "left",
                    header_frame,
                    header_divider,
                    tab_bar,
                    sub_toolbar,
                    sub_divider,
                    R.VerticalSpan:new{ width = top_margin },
                    R.FrameContainer:new{ bordersize = 0, padding = 0, width = sw, page_content_vg },
                },
                R.BottomContainer:new{
                    dimen = R.Geom:new{ w = sw, h = sh },
                    footer_frame,
                },
            },
        }

        local old_shelf = host_container[1]
        host_container[1] = shelf_bg
        if old_shelf or R.Covers.pruneMemoryCache then
            R.UIManager:nextTick(function()
                if old_shelf and old_shelf.free then
                    pcall(function() old_shelf:free() end)
                end
                if R.Covers.pruneMemoryCache then
                    R.Covers.pruneMemoryCache()
                end
            end)
        end
        host_container.layout = R.Widgets.collectFocusableLayout(shelf_bg)
        if #host_container.layout > 0 then
            local sel = host_container.selected or { x = 1, y = 1 }
            local y = math.max(1, math.min(sel.y or 1, #host_container.layout))
            local row = host_container.layout[y]
            local x = math.max(1, math.min(sel.x or 1, #row))
            host_container.selected = { x = x, y = y }
            if host_container._nimbus_focus_active and row[x] and row[x].onFocus then
                row[x]:onFocus()
            end
        end
        dirtyHost()
        local grid_view = view_mode == "cover"
        shelf_cache.afterRender{
            started = started,
            page = current_page,
            pages = pages,
            view = active_tab .. ":" .. tostring(shelf_cache.pages_key) .. ":" .. tostring(folder_info and folder_info.current_label),
            book_w = grid_view and cover_slot_w or sc(54),
            book_h = grid_view and cover_slot_h or sc(76),
            folder_w = grid_view and cover_slot_w or nil,
            folder_h = grid_view and cover_slot_h or nil,
        }
    end

    host_container.key_events = host_container.key_events or {}
    host_container.key_events.FocusUp = host_container.key_events.FocusUp or { { "Up" }, event = "FocusMove", args = { 0, -1 } }
    host_container.key_events.FocusDown = host_container.key_events.FocusDown or { { "Down" }, event = "FocusMove", args = { 0, 1 } }
    host_container.key_events.FocusLeft = host_container.key_events.FocusLeft or { { "Left" }, event = "FocusMove", args = { -1, 0 } }
    host_container.key_events.FocusRight = host_container.key_events.FocusRight or { { "Right" }, event = "FocusMove", args = { 1, 0 } }
    host_container.key_events.Press = host_container.key_events.Press or { { "Press" }, event = "Press" }
    table.insert(host_container.key_events.Press, { "Return" })
    table.insert(host_container.key_events.Press, { "KP_Enter" })
    host_container.key_events.PrevPage = { { "PgUp" }, { "Prev" }, { "LPgBack" }, { "RPgBack" } }
    host_container.key_events.NextPage = { { "PgDn" }, { "Next" }, { "LPgFwd" }, { "RPgFwd" } }
    host_container.key_events.OpenMenu = { { "Menu" } }
    -- On the home screen Back only matters while selecting, so it gets its own handler.
    local back_event = is_home and "EndSelect" or "Close"
    host_container.key_events[back_event] = { { "Back" }, { "Escape" } }
    if R.Device and R.Device.input and R.Device.input.group then
        if R.Device.input.group.Back then
            table.insert(host_container.key_events[back_event], { R.Device.input.group.Back })
        end
        if R.Device.input.group.PgBack then table.insert(host_container.key_events.PrevPage, { R.Device.input.group.PgBack }) end
        if R.Device.input.group.PgFwd then table.insert(host_container.key_events.NextPage, { R.Device.input.group.PgFwd }) end
    end
    host_container.ges_events = {
        Swipe = {
            R.GestureRange:new{
                ges = "swipe",
                range = function()
                    local d = host_container.dimen
                    if d then
                        return R.Geom:new{ x = d.x or 0, y = d.y or 0, w = d.w or sw, h = d.h or sh }
                    end
                    return R.Geom:new{ x = 0, y = 0, w = sw, h = sh }
                end,
            },
        },
    }
    host_container.onOpenMenu = function()
        openKOReaderTopMenu(embedded_fm)
        return true
    end
    host_container.onPrevPage = function()
        if current_page > 1 then current_page = current_page - 1; renderShelf(); return true end
    end
    host_container.onNextPage = function()
        if current_page < total_pages then current_page = current_page + 1; renderShelf(); return true end
    end
    host_container.onSwipe = function(self, arg, ges)
        local g = ges or arg
        if type(g) ~= "table" then return false end
        if g == self._last_handled_ges then
            self._last_handled_ges = nil
            return true
        end
        if g.direction == "south" and g.pos and g.pos.y <= math.floor(sh * 0.15) then
            return openKOReaderTopMenu(embedded_fm)
        elseif g.direction == "west" then
            host_container:onNextPage()
            return true
        elseif g.direction == "east" then
            host_container:onPrevPage()
            return true
        end
    end
    host_container.onClose = function()
        if select_state.active then
            UILibrary.exitSelectMode(select_state)
            if not shelf_cache.goUp() then renderShelf() end
            return true
        end
        if is_home then return true end
        UILibrary.close()
        return true
    end
    host_container.onEndSelect = function()
        -- Unhandled when not selecting, so Back keeps its usual KOReader meaning.
        if not select_state.active then return false end
        return host_container.onClose()
    end
    host_container.onCloseWidget = function()
        is_destroyed = true
        R.Covers.clearFetchQueue()
        if host_container[1] and host_container[1].free then
            pcall(function() host_container[1]:free() end)
        end
        R.Covers.clearMemoryCache()
        if UILibrary.setStatusListener then
            UILibrary.setStatusListener(nil)
        end
        collectgarbage("step", 200)
    end

    -- Shows the newly selected account: its cached library at once, then a sync.
    R.Accounts.onSwitch("library", function()
        R.UIManager:nextTick(function()
            if not isAlive() then return end
            UILibrary.exitSelectMode(select_state)
            catalog_data, merged_progress, catalog_saved_at = R.Sync.loadCachedCatalog()
            shelf_cache.mergeLocalProgressIntoMerged()
            sync_error = nil
            bg_syncing = false
            current_page = 1
            current_cloud_dir = ""
            shelf_cache.folder_page_stack = { device = {}, cloud = {} }
            shelf_cache.listings = nil
            shelf_cache.data_dirty = true
            refreshLocalBooks(false)
            renderShelf()
            if R.Cloud.isConfigured() then
                fetchCloudSilently(true)
            end
        end)
    end)

    R.NimbusProgress.setStatusListener(function(is_progress_only)
        if not isAlive() then return end
        if is_progress_only and shelf_cache.active_status_widget then
            local active_job = R.NimbusProgress.getActiveJob()
            if active_job then
                shelf_cache.active_status_widget:setText(UILibrary.formatActiveJobStatus(active_job))
                dirtyHost()
                return
            end
        end
        if renderShelf then
            renderShelf()
        end
    end)
    refreshLocalBooks(false)
    renderShelf()

    local sync_notice = R.Settings.consumeSyncImportNotice()
    if sync_notice then
        R.UIManager:scheduleIn(0.1, function()
            if isAlive() then
                R.Widgets.showToast(sync_notice, 3)
            end
        end)
    end
    if R.Cloud.isConfigured() then
        R.UIManager:scheduleIn(0.2, function()
            if isAlive() then
                fetchCloudSilently(not catalog_saved_at or catalog_saved_at == 0)
            end
        end)
    end

    host_container.refreshView = function()
        if isAlive() then
            shelf_cache.listings = nil
            shelf_cache.data_dirty = true
            renderShelf()
        end
    end

    return host_container
end

function UILibrary.show(on_open_book, opts)
    UILibrary.close()
    opts = opts or {}
    local view = UILibrary.buildView(on_open_book, opts)
    active_shelf_overlay = view
    view.refreshView()
    R.UIManager:show(active_shelf_overlay, "ui")
end

return UILibrary
