--[[--
nimbus_ui_folder.lua
Folder actions card and "Download All" for the Nimbus library shelf.
Split out of nimbus_ui_library.lua so the shelf's renderShelf closure stays under
LuaJIT's 60-upvalue limit. Live view state is reached only through the `ctx` table
passed to FolderMenu.show (getters for values that are reassigned over time).
--]]

local Font = require("ui/font")
local FrameContainer = require("ui/widget/container/framecontainer")
local HorizontalGroup = require("ui/widget/horizontalgroup")
local HorizontalSpan = require("ui/widget/horizontalspan")
local TextWidget = require("ui/widget/textwidget")
local UIManager = require("ui/uimanager")
local VerticalGroup = require("ui/widget/verticalgroup")
local VerticalSpan = require("ui/widget/verticalspan")
local ko = require("gettext")
local ok_lfs, lfs = pcall(require, "libs/libkoreader-lfs")
local ok_util, util = pcall(require, "util")
local ok_loc, Localization = pcall(require, "localization_nimbus")
local _ = (ok_loc and Localization and Localization.getHelper) and Localization:getHelper() or require("gettext")

local Clipboard = require("nimbus_clipboard")
local Cloud = require("nimbus_cloud")
local Covers = require("nimbus_covers")
local Logger = require("nimbus_logger")
local NimbusProgress = require("nimbus_progress")
local PasteUI = require("nimbus_ui_paste")
local Scanner = require("nimbus_scanner")
local Settings = require("nimbus_settings")
local Sync = require("nimbus_sync")
local Widgets = require("nimbus_ui_widgets")
local theme = require("nimbus_theme")

local FolderMenu = {}
local sc = theme.sc

local function downloadFolderBooks(folder_name, books, ctx)
    local existing_job = NimbusProgress.getActiveJob()
    if existing_job then
        if existing_job.reopen then existing_job.reopen() end
        return
    end
    local specs = {}
    local cur_cfg = Settings.load()
    local dirs = (Scanner.getEffectiveBooksDirs and Scanner.getEffectiveBooksDirs()) or {}
    local base_dir = (dirs[1] and dirs[1] ~= "") and dirs[1] or cur_cfg.download_dir
    for _, b in ipairs(books or {}) do
        local fname = b.filename or ((b.cloud_id or b.id) and (tostring(b.cloud_id or b.id) .. "." .. tostring(b.format or "epub")))
        fname = fname and tostring(fname):match("([^/\\]+)$")
        if not b.local_path and b.folder and fname then
            local rel = Scanner.safeRelativeDir(b.relative_dir)
            local target_dir = (rel ~= "") and (base_dir .. "/" .. rel) or base_dir
            local dest = require("nimbus_accounts").downloadPath(target_dir .. "/" .. fname, b.cloud_id or b.id,
                b.hashes and b.hashes.partial_md5)
            table.insert(specs, {
                book = b,
                id = b.cloud_id or b.id,
                folder = b.folder,
                filename = fname,
                target_dir = target_dir,
                dest = dest,
                size_bytes = b.size_bytes,
                title = b.title,
                authors = b.authors,
                series = b.series,
                series_index = b.series_index,
                relative_dir = b.relative_dir,
                hashes = b.hashes,
                has_cover = b.has_cover,
                cover_etag = b.cover_etag,
            })
        end
    end
    if #specs == 0 then
        Widgets.showToast(_("All books in this folder are already downloaded."), 2.5)
        return
    end

    local total_specs = #specs
    local active_cancel_fn = nil
    local finished = false
    local is_canceled = false
    local prog_dlg
    local job = {
        kind = "download",
        pct = 0,
        subtitle = string.format(_("Downloading 0 of %d..."), total_specs),
        detail = folder_name,
        is_background = false,
    }
    NimbusProgress.setActiveJob(job)

    local function cleanupAndClose()
        if prog_dlg and not prog_dlg.is_closed then
            prog_dlg:close()
        end
        NimbusProgress.clearActiveJob(job)
    end

    local function cancelDownloadAll()
        if finished then return end
        finished = true
        is_canceled = true
        if active_cancel_fn then
            local c_fn = active_cancel_fn
            active_cancel_fn = nil
            pcall(c_fn)
        end
        cleanupAndClose()
        Widgets.showToast(_("Download canceled."), 2)
    end

    local function openProgressDialog()
        if finished then return end
        if prog_dlg and not prog_dlg.is_closed then return end
        job.is_background = false
        prog_dlg = NimbusProgress:new{
            title = _("Downloading Folder"),
            subtitle = job.subtitle,
            detail = job.detail,
            progress = job.pct,
            background_text = _("Background"),
            on_background = function()
                if finished then return end
                job.is_background = true
                NimbusProgress.notifyStatus(false)
                Widgets.showToast(string.format(_("Downloading %d book(s) in background…"), total_specs), 2.5)
            end,
            on_cancel = cancelDownloadAll,
        }
        prog_dlg:show()
        NimbusProgress.notifyStatus(false)
    end

    job.reopen = openProgressDialog
    job.cancel = cancelDownloadAll
    openProgressDialog()

    UIManager:nextTick(function()
        if finished or is_canceled then return end
        local _started, cancel_fn = Sync.runInBackground(function(report_progress)
            local downloaded_specs = {}
            local last_err = nil
            for idx, spec in ipairs(specs) do
                if is_canceled then break end
                if spec.target_dir and ok_util and util and util.makePath then
                    util.makePath(spec.target_dir)
                end
                local base_pct = math.floor(((idx - 1) / total_specs) * 100)
                if report_progress then
                    report_progress(base_pct, string.format(_("Downloading %d of %d..."), idx, total_specs), tostring(spec.title or spec.filename))
                end
                local ok_dl, err_dl = false, nil
                Cloud.downloadFile(spec.folder .. "/" .. spec.filename, spec.dest, function(ok, err)
                    ok_dl = ok
                    err_dl = err
                end, {
                    expected_size = spec.size_bytes,
                    on_progress = function(rec, total)
                        if report_progress and total and total > 0 then
                            local item_frac = rec / total
                            local p = math.min(99, math.floor((((idx - 1) + item_frac) / total_specs) * 100))
                            report_progress(p, string.format(_("Downloading %d of %d..."), idx, total_specs), tostring(spec.title or spec.filename))
                        end
                    end,
                })
                if ok_dl then
                    table.insert(downloaded_specs, spec)
                else
                    last_err = err_dl
                end
                Sync.yield()
            end
            return { ok = (#downloaded_specs > 0), downloaded = downloaded_specs, err = last_err and tostring(last_err) or nil }
        end, function(ok_bg, res)
            active_cancel_fn = nil
            if finished or is_canceled then return end
            finished = true
            cleanupAndClose()
            local dl_list = (ok_bg and type(res) == "table" and type(res.downloaded) == "table") and res.downloaded or {}
            if #dl_list > 0 then
                local entries = {}
                for _, spec in ipairs(dl_list) do
                    table.insert(entries, { path = spec.dest, entry = spec })
                end
                Scanner.registerDownloadedBooks(entries)
                ctx.refreshLocalBooks(false)
                if ctx.isAlive() then ctx.renderShelf() end
                Widgets.showToast(string.format(_("Downloaded %d of %d book(s)."), #dl_list, total_specs), 3)
            else
                local err_msg = (type(res) == "table" and res.err) or res or _("Unknown error")
                if err_msg ~= "canceled" then
                    local diag_id = Logger.diagnosticId("download_folder")
                    Logger.err(string.format("download_folder_failed diag=%s folder=%s err=%s",
                        diag_id, tostring(folder_name), tostring(err_msg)))
                    Widgets.showToast(string.format(_("Download failed (%s): %s"), diag_id, tostring(err_msg)), 4)
                end
            end
        end, {
            user_initiated = true,
            priority = "foreground",
            task = "download_folder",
            lease_s = 180,
            on_progress = function(pct, sub, det)
                if finished or is_canceled then return end
                if pct then job.pct = pct end
                if sub then job.subtitle = sub end
                if det then job.detail = det end
                if prog_dlg and not prog_dlg.is_closed then
                    prog_dlg:setProgress(job.pct, job.subtitle, job.detail)
                end
                if job.is_background then
                    NimbusProgress.notifyStatus(true)
                end
            end,
        })
        active_cancel_fn = cancel_fn
    end)
end

local function trimmedRel(path)
    return (tostring(path or ""):gsub("\\", "/"):gsub("^/+", ""):gsub("/+$", ""))
end

-- KOReader's own cleanup after deleting a folder. Paths end in "/" so that a folder
-- named like a sibling's prefix ("Foo" and "Foobar") leaves the sibling alone.
local function forgetFolder(dir)
    local prefix = dir .. "/"
    local ok_rh, ReadHistory = pcall(require, "readhistory")
    if ok_rh and ReadHistory and ReadHistory.folderDeleted then
        pcall(ReadHistory.folderDeleted, ReadHistory, prefix)
    end
    local ok_rc, ReadCollection = pcall(require, "readcollection")
    if ok_rc and ReadCollection and ReadCollection.removeItemsByPath then
        pcall(ReadCollection.removeItemsByPath, ReadCollection, prefix)
    end
    local ok_fm, FileManager = pcall(require, "apps/filemanager/filemanager")
    local shortcuts = ok_fm and FileManager and FileManager.instance and FileManager.instance.folder_shortcuts
    for path in pairs(shortcuts and shortcuts.folder_shortcuts or {}) do
        if path == dir or path:sub(1, #prefix) == prefix then shortcuts.folder_shortcuts[path] = nil end
    end
end

--- Confirms, then deletes folders (and any separately chosen books) from the device.
-- A folder goes with everything in it; the card says when that is more than its books.
function FolderMenu.confirmDelete(folders, books, ctx, before)
    local folder_books, loose, seen = {}, {}, {}
    local function add(list, path)
        if path and not seen[path] then
            seen[path] = true
            table.insert(list, path)
        end
    end
    local extras = 0
    for _, folder in ipairs(folders) do
        local inside = {}
        for _, b in ipairs(ctx.booksInFolder(folder)) do
            for _, p in ipairs(Scanner.localPathsOf(b, folder.path or "")) do
                add(folder_books, p)
                table.insert(inside, p)
            end
        end
        extras = extras + Scanner.countFolderExtras(folder.path, inside)
    end
    local chosen_alone = 0
    for _, b in ipairs(books or {}) do
        -- Books reached through a folder are already covered above.
        if not b.offload_scope then
            chosen_alone = chosen_alone + 1
            add(loose, b.local_path)
        end
    end
    local total = #folder_books + #loose
    local first = tostring(folders[1] and (folders[1].title or folders[1].name) or "")
    local text
    if #folders == 1 and chosen_alone == 0 then
        text = string.format(_("Delete folder '%s' and all %d book(s) inside it from this device?"), first, total)
    else
        text = string.format(_("Delete %d folder(s) and %d book(s) from this device?"), #folders, total)
    end
    if extras > 0 then
        text = text .. "\n\n" .. string.format(
            _("Also inside: %d other item(s), such as reading data, hidden files or files Nimbus does not list. They will be deleted too."),
            extras)
    end
    Widgets.showConfirmDialog{
        title = _("Delete Folder from Device"),
        text = text,
        ok_text = _("Delete"),
        cancel_text = _("Cancel"),
        ok_callback = function()
            if before then before() end
            local _removed, failed = Scanner.deleteLocalFiles(loose)
            local stuck = {}
            for _, folder in ipairs(folders) do
                local dir = Clipboard.normalize(folder.path)
                if Scanner.deleteFolderTree(dir) then
                    forgetFolder(dir)
                else
                    table.insert(stuck, tostring(folder.title or folder.name))
                end
            end
            ctx.refreshLocalBooks(false)
            if ctx.isAlive() then ctx.renderShelf() end
            if #stuck > 0 then
                Widgets.showToast(string.format(_("Could not delete folder '%s'."), table.concat(stuck, ", ")), 4)
            elseif #failed > 0 then
                Widgets.showToast(string.format(_("Could not remove %d file(s)."), #failed), 4)
            elseif #folders == 1 and chosen_alone == 0 then
                Widgets.showToast(string.format(_("Deleted folder '%s' from device."), first), 2.5)
            else
                Widgets.showToast(string.format(_("Deleted %d file(s)."), total), 2.5)
            end
        end,
    }
end

local function renameDeviceFolder(item, new_name, ctx)
    local old_path = Clipboard.normalize(item.path)
    local new_path = Clipboard.parentOf(old_path) .. "/" .. new_name
    local taken = ok_lfs and lfs and lfs.attributes(new_path, "mode")
    -- A move keeps reading history, collections, shortcuts and cloud links with the folder.
    if taken or not Clipboard.transfer("cut", old_path, new_path, true) then
        Widgets.showToast(_("Rename failed: ") .. new_name, 3.5)
        return
    end
    Scanner.applyPaste({ { from = old_path, to = new_path, is_dir = true } }, "cut")
    ctx.refreshLocalBooks(false)
    if ctx.isAlive() then ctx.renderShelf() end
    Widgets.showToast(string.format(_("Renamed to '%s'."), new_name), 2.5)
end

local function renameCloudFolder(item, new_name, ctx)
    local old_prefix = trimmedRel(item.path)
    local parent_prefix = old_prefix:match("^(.*)/[^/]+$") or ""
    local new_prefix = (parent_prefix ~= "") and (parent_prefix .. "/" .. new_name) or new_name
    local id_to_dir, affected = {}, 0
    for _, b in ipairs(ctx.booksInFolder(item)) do
        local book_id = b.cloud_id or b.id
        if book_id then
            id_to_dir[book_id] = new_prefix .. trimmedRel(b.relative_dir):sub(#old_prefix + 1)
            affected = affected + 1
        end
    end
    if affected == 0 then
        Widgets.showToast(_("No cloud books to rename."), 2)
        return
    end
    Sync.setCloudRelativeDirs(id_to_dir, function(ok_bg, res)
        if ok_bg and type(res) == "table" and res.ok then
            if res.catalog then ctx.setCatalog(res.catalog) end
            ctx.shelf_cache.data_dirty = true
            if ctx.isAlive() then ctx.renderShelf() end
            Widgets.showToast(string.format(_("Renamed to '%s' in Cloud."), new_name), 2.5)
        else
            local why = (type(res) == "table" and res.err) or res
            Widgets.showToast(_("Failed to update cloud catalog: ") .. tostring(why), 3.5)
        end
    end)
end

local function askNewName(item, folder_name, ctx)
    Widgets.showInputDialog{
        title = _("Rename Folder"),
        description = _("Enter new folder name:"),
        input = folder_name,
        buttons = {
            { text = _("Cancel") },
            {
                text = ko("Rename"),
                is_primary = true,
                callback = function(value)
                    local new_name = value and value:gsub("^%s+", ""):gsub("%s+$", "") or ""
                    if new_name == "" or new_name == folder_name then return end
                    if new_name:find('[\\/:*?"<>|]') or new_name:match("^%.") then
                        Widgets.showToast(_("Folder name contains invalid characters."), 3)
                        return
                    end
                    if ctx.active_tab == "device" then
                        renameDeviceFolder(item, new_name, ctx)
                    else
                        renameCloudFolder(item, new_name, ctx)
                    end
                end,
            },
        },
    }
end

local function showInFiles(item, ctx)
    local fm = ctx.embedded_fm
    if fm and fm._nimbus_orig_fc then
        local slot = (fm._navbar_inner and fm._navbar_inner[1]) and fm._navbar_inner or fm[1]
        fm._nimbus_browsing_files = true
        slot[1] = fm._nimbus_orig_fc
        fm.layout = fm._nimbus_orig_fc.layout
        if fm.file_chooser and fm.file_chooser.changeToPath then
            fm.file_chooser:changeToPath(item.path)
        end
        UIManager:setDirty(fm, "ui")
    else
        ctx.closeLibrary()
        local ok_fm, FileManager = pcall(require, "apps/filemanager/filemanager")
        local inst = ok_fm and FileManager and FileManager.instance
        if inst and inst.file_chooser and inst.file_chooser.changeToPath then
            inst.file_chooser:changeToPath(item.path)
        end
    end
end

local function offloadAll(item, books, ctx, folder_name)
    Widgets.showConfirmDialog{
        title = _("Offload Folder"),
        text = string.format(_("Remove local files for %d book(s) in '%s'? They remain safe in Nimbus Cloud."),
            #books, folder_name),
        ok_text = _("Offload"),
        cancel_text = _("Cancel"),
        ok_callback = function()
            -- On the Device tab only copies inside this folder are removed.
            local scope = nil
            if ctx.active_tab == "device" then scope = item.path or "" end
            local paths = {}
            for _, b in ipairs(books) do
                for _, p in ipairs(Scanner.localPathsOf(b, scope)) do table.insert(paths, p) end
            end
            local _removed, failed = Scanner.deleteLocalFiles(paths)
            ctx.refreshLocalBooks(false)
            if ctx.isAlive() then ctx.renderShelf() end
            if #failed > 0 then
                Widgets.showToast(string.format(_("Could not remove %d file(s)."), #failed), 4)
            else
                Widgets.showToast(string.format(_("Offloaded %d book(s)."), #books), 2.5)
            end
        end,
    }
end

local function deleteFromCloud(books, ctx, folder_name)
    if #books == 0 then
        Widgets.showToast(_("Folder is empty."), 2)
        return
    end
    Widgets.showConfirmDialog{
        title = _("Delete Folder from Cloud"),
        text = string.format(
            _("Permanently delete %d book(s) in '%s' from Nimbus Cloud? Local copies will stay on device."),
            #books, folder_name),
        ok_text = _("Delete"),
        cancel_text = _("Cancel"),
        ok_callback = function()
            Sync.deleteCloudBooksBatch(books, function(ok_bg, res)
                if ok_bg and type(res) == "table" and res.ok then
                    if res.catalog then ctx.setCatalog(res.catalog) end
                    Sync.saveCachedCatalog(ctx.getCatalog(), ctx.getMerged())
                    ctx.refreshLocalBooks(false)
                    if ctx.isAlive() then ctx.renderShelf() end
                    Widgets.showToast(string.format(_("Deleted %d book(s) from Cloud."), res.count or #books), 2.5)
                else
                    Widgets.showToast(_("Failed to delete from cloud: ") .. tostring((type(res) == "table" and res.err) or res), 4)
                end
            end)
        end,
    }
end

--- Thumbnail, name, contents and cloud status at the top of the card.
local function buildHeading(item, folder_name, subtitle, status, max_w)
    local thumb_w, thumb_h = sc(46), sc(64)
    local thumb = Covers.createFolderMosaicWidget(item.sample_books, thumb_w, thumb_h, nil, nil,
        function() return false end)
    local text_w = max_w - thumb_w - sc(12)
    local text = VerticalGroup:new{
        align = "left",
        TextWidget:new{ text = folder_name, face = Font:getFace("cfont", 20), bold = true, max_width = text_w },
        TextWidget:new{ text = subtitle, face = Font:getFace("cfont", 14), max_width = text_w },
    }
    if status then
        table.insert(text, VerticalSpan:new{ width = sc(3) })
        table.insert(text, FrameContainer:new{
            bordersize = sc(1),
            radius = sc(8),
            padding = 0,
            padding_left = sc(8),
            padding_right = sc(8),
            TextWidget:new{ text = status, face = Font:getFace("cfont", 12), max_width = text_w - sc(18) },
        })
    end
    return HorizontalGroup:new{ align = "center", thumb, HorizontalSpan:new{ width = sc(12) }, text }
end

--- Opens the folder actions card for `item`.
-- ctx: active_tab, shelf_cache, embedded_fm (values); getDeviceBooks/getCatalog/setCatalog/getMerged;
-- callbacks renderShelf, refreshLocalBooks, isAlive, closeLibrary, startSelect, copyToClipboard,
-- pasteInto, newFolder, uploadBooks and booksInFolder.
function FolderMenu.show(item, ctx)
    local folder_name = tostring(item.title or item.name or _("Folder"))
    local on_device = ctx.active_tab == "device"
    local books = ctx.booksInFolder(item)
    local configured = Cloud.isConfigured()

    local unsynced, offloadable, missing, in_cloud_books, synced = {}, {}, {}, {}, 0
    for _, b in ipairs(books) do
        local in_cloud = b.is_in_cloud or (b.folder ~= nil)
        if in_cloud then
            synced = synced + 1
            table.insert(in_cloud_books, b)
        end
        if b.local_path then
            if in_cloud then
                table.insert(offloadable, b)
            else
                table.insert(unsynced, b)
            end
        elseif in_cloud then
            table.insert(missing, b)
        end
    end

    local listing = on_device
        and Scanner.listFolderContents(item.path, ctx.getDeviceBooks(), nil, ctx.getMerged())
        or Scanner.listCloudFolderContents(item.path, ctx.shelf_cache.cloud_books, ctx.getMerged())
    local subtitle = PasteUI.describe(#(listing.folders or {}), #books)
    local status = nil
    if configured and #books > 0 then
        if on_device then
            status = string.format(_("%d of %d in cloud"), synced, #books)
        else
            status = string.format(_("%d of %d on this device"), #books - #missing, #books)
        end
    end

    Widgets.showCardDialog{
        header_widget = function(max_w)
            return buildHeading(item, folder_name, subtitle, status, max_w)
        end,
        body_widget = function(inner_w, closeDlg)
            local function act(fn)
                return function()
                    closeDlg()
                    fn()
                end
            end
            local function count(list)
                return string.format(_("%d book(s)"), #list)
            end
            local body = VerticalGroup:new{ align = "left" }
            local function section(heading, rows)
                if #rows == 0 then return end
                table.insert(body, VerticalSpan:new{ width = sc(8) })
                table.insert(body, TextWidget:new{ text = heading, face = Font:getFace("cfont", 12), bold = true })
                table.insert(body, VerticalSpan:new{ width = sc(3) })
                table.insert(body, Widgets.createMenuList(rows, inner_w))
            end
            local row_w = inner_w - sc(2)
            local function row(icon, label, note, fn)
                return Widgets.createIconMenuRow(icon, label, note, row_w, act(fn))
            end

            local quick = {
                { icon = "select.svg", label = ko("Select"), callback = act(function() ctx.startSelect(item) end) },
            }
            if on_device then
                table.insert(quick, { icon = "scissors.svg", label = ko("Cut"),
                    callback = act(function() ctx.copyToClipboard("cut", { item }) end) })
                table.insert(quick, { icon = "copy.svg", label = ko("Copy"),
                    callback = act(function() ctx.copyToClipboard("copy", { item }) end) })
                table.insert(quick, { icon = "clipboard.svg", label = ko("Paste"),
                    enabled = Clipboard.canPasteInto(Clipboard.get(), item.path) == true,
                    callback = act(function() ctx.pasteInto(item.path) end) })
            end
            table.insert(quick, { icon = "edit.svg", label = ko("Rename"),
                callback = act(function() askNewName(item, folder_name, ctx) end) })
            table.insert(body, Widgets.createTileRow(quick, inner_w, sc(56)))

            local delete_label, delete_fn
            if on_device then
                local cloud_rows = {}
                if configured and #unsynced > 0 then
                    table.insert(cloud_rows, row("upload.svg", _("Upload new books"), count(unsynced),
                        function() ctx.uploadBooks(unsynced, in_cloud_books) end))
                end
                if configured and #offloadable > 0 then
                    table.insert(cloud_rows, row("cloud.svg", _("Offload All"), count(offloadable),
                        function() offloadAll(item, offloadable, ctx, folder_name) end))
                end
                section(_("CLOUD"), cloud_rows)

                local folder_rows = {
                    row("folder-plus.svg", _("New folder inside"), nil, function() ctx.newFolder(item.path) end),
                    row("home.svg", _("Set as HOME folder"), nil, function()
                        local cur_cfg = Settings.load()
                        cur_cfg.download_dir = item.path
                        Settings.save(cur_cfg)
                        Widgets.showToast(string.format(_("Set '%s' as primary books folder."), folder_name), 2.5)
                    end),
                }
                local ok_fm, FileManager = pcall(require, "apps/filemanager/filemanager")
                local shortcuts = ok_fm and FileManager and FileManager.instance and FileManager.instance.folder_shortcuts
                if shortcuts and shortcuts.genAddRemoveShortcutButton then
                    local button = shortcuts:genAddRemoveShortcutButton(item.path, function() closeDlg() end,
                        function() end)
                    if button and button.callback then
                        table.insert(folder_rows, Widgets.createIconMenuRow("star.svg", button.text, nil, row_w,
                            button.callback))
                    end
                end
                table.insert(folder_rows, row("file.svg", _("Show in Files"), nil,
                    function() showInFiles(item, ctx) end))
                section(_("FOLDER"), folder_rows)

                delete_label = _("Delete folder…")
                delete_fn = function() FolderMenu.confirmDelete({ item }, {}, ctx) end
            else
                local cloud_rows = {}
                if #missing > 0 then
                    table.insert(cloud_rows, row("download.svg", _("Download All"), count(missing), function()
                        downloadFolderBooks(folder_name, books, ctx)
                    end))
                end
                if #offloadable > 0 then
                    table.insert(cloud_rows, row("cloud.svg", _("Offload All"), count(offloadable),
                        function() offloadAll(item, offloadable, ctx, folder_name) end))
                end
                section(_("CLOUD"), cloud_rows)
                delete_label = _("Delete from cloud…")
                delete_fn = function() deleteFromCloud(books, ctx, folder_name) end
            end

            local border = sc(2)
            table.insert(body, VerticalSpan:new{ width = sc(10) })
            table.insert(body, FrameContainer:new{
                bordersize = border,
                radius = sc(4),
                padding = 0,
                Widgets.createIconMenuRow("trash.svg", delete_label, nil, inner_w - border * 2, act(delete_fn)),
            })
            return body
        end,
    }
end

return FolderMenu
