--[[--
nimbus_ui_folder.lua
Folder actions card and "Download All" for the Nimbus library shelf.
Split out of nimbus_ui_library.lua so the shelf's renderShelf closure stays under
LuaJIT's 60-upvalue limit. Live view state is reached only through the `ctx` table
passed to FolderMenu.show (getters for values that are reassigned over time).
--]]

local Font = require("ui/font")
local TextWidget = require("ui/widget/textwidget")
local UIManager = require("ui/uimanager")
local ok_util, util = pcall(require, "util")
local ok_loc, Localization = pcall(require, "localization_nimbus")
local _ = (ok_loc and Localization and Localization.getHelper) and Localization:getHelper() or require("gettext")

local Cloud = require("nimbus_cloud")
local Logger = require("nimbus_logger")
local NimbusProgress = require("nimbus_progress")
local Scanner = require("nimbus_scanner")
local Settings = require("nimbus_settings")
local Sync = require("nimbus_sync")
local Widgets = require("nimbus_ui_widgets")
local theme = require("nimbus_theme")

local FolderMenu = {}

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
            local dest = target_dir .. "/" .. fname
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

--- Opens the folder actions card for `item`.
-- ctx: active_tab, shelf_cache, embedded_fm, select_state (values);
-- getDeviceBooks/getCatalog/setCatalog/getMerged (getters); renderShelf, refreshLocalBooks,
-- isAlive, handlePrimaryTap, closeLibrary, getSelectionKey (callbacks).
function FolderMenu.show(item, ctx)
    local folder_name = tostring(item.title or item.name or _("Folder"))
    local chevron = function()
        return TextWidget:new{
            text = "›",
            face = Font:getFace("cfont", theme.fs and theme.fs("subtitle") or 18),
            fgcolor = theme.color_label_dim,
        }
    end

    local function getFolderBooks()
        local all_books = {}
        if ctx.active_tab == "device" then
            for _, b in ipairs(ctx.getDeviceBooks() or {}) do
                if #Scanner.localPathsOf(b, item.path or "") > 0 then
                    table.insert(all_books, b)
                end
            end
        else
            local prefix = tostring(item.path or ""):gsub("\\", "/"):gsub("^/+", ""):gsub("/+$", "")
            for _, b in ipairs(ctx.shelf_cache.cloud_books or {}) do
                local b_rel = tostring(b.relative_dir or ""):gsub("\\", "/"):gsub("^/+", ""):gsub("/+$", "")
                if b_rel == prefix or b_rel:sub(1, #prefix + 1) == prefix .. "/" then
                    table.insert(all_books, b)
                end
            end
        end
        return all_books
    end

    Widgets.showCardDialog{
        title = folder_name,
        body_widget = function(inner_w, closeDlg)
            local rows = {}

            -- 1. Open Folder
            table.insert(rows, Widgets.createMenuRow(_("Open Folder"), chevron(), inner_w, function()
                closeDlg()
                ctx.handlePrimaryTap(item)
            end))

            -- 2. Select (Multi-select)
            table.insert(rows, Widgets.createMenuRow(_("Select Books in Folder"), chevron(), inner_w, function()
                closeDlg()
                local books = getFolderBooks()
                if #books == 0 then
                    Widgets.showToast(_("No books in this folder to select."), 2)
                    return
                end
                ctx.select_state.active = true
                ctx.select_state.map = {}
                for _, b in ipairs(books) do
                    local k = ctx.getSelectionKey(b)
                    if k then ctx.select_state.map[k] = b end
                end
                if ctx.isAlive() then ctx.renderShelf() end
            end))

            -- 3. Show in Files (Device tab only)
            if ctx.active_tab == "device" and item.path and item.path ~= "" then
                table.insert(rows, Widgets.createMenuRow(_("Show in Files"), chevron(), inner_w, function()
                    closeDlg()
                    if ctx.embedded_fm and ctx.embedded_fm._nimbus_orig_fc then
                        local slot = (ctx.embedded_fm._navbar_inner and ctx.embedded_fm._navbar_inner[1])
                            and ctx.embedded_fm._navbar_inner or ctx.embedded_fm[1]
                        ctx.embedded_fm._nimbus_browsing_files = true
                        slot[1] = ctx.embedded_fm._nimbus_orig_fc
                        ctx.embedded_fm.layout = ctx.embedded_fm._nimbus_orig_fc.layout
                        if ctx.embedded_fm.file_chooser and ctx.embedded_fm.file_chooser.changeToPath then
                            ctx.embedded_fm.file_chooser:changeToPath(item.path)
                        end
                        UIManager:setDirty(ctx.embedded_fm, "ui")
                    else
                        ctx.closeLibrary()
                        local ok_fm_mod, FM = pcall(require, "apps/filemanager/filemanager")
                        local inst = ok_fm_mod and FM and FM.instance
                        if inst and inst.file_chooser and inst.file_chooser.changeToPath then
                            inst.file_chooser:changeToPath(item.path)
                        end
                    end
                end))

                -- Set as HOME folder (Device tab only)
                table.insert(rows, Widgets.createMenuRow(_("Set as HOME folder"), chevron(), inner_w, function()
                    closeDlg()
                    local cur_cfg = Settings.load()
                    cur_cfg.download_dir = item.path
                    Settings.save(cur_cfg)
                    Widgets.showToast(string.format(_("Set '%s' as primary books folder."), folder_name), 2.5)
                end))
            end

            -- 4. Download All (Cloud tab only)
            if ctx.active_tab == "cloud" then
                table.insert(rows, Widgets.createMenuRow(_("Download All"), chevron(), inner_w, function()
                    closeDlg()
                    downloadFolderBooks(folder_name, getFolderBooks(), ctx)
                end))
            end

            -- 5. Rename Folder
            table.insert(rows, Widgets.createMenuRow(_("Rename Folder"), chevron(), inner_w, function()
                closeDlg()
                Widgets.showInputDialog{
                    title = _("Rename Folder"),
                    description = _("Enter new folder name:"),
                    input = folder_name,
                    buttons = {
                        { text = _("Cancel") },
                        {
                            text = _("Rename"),
                            is_primary = true,
                            callback = function(new_name)
                                new_name = new_name and new_name:gsub("^%s+", ""):gsub("%s+$", "") or ""
                                if new_name == "" or new_name == folder_name then return end
                                if new_name:find('[\\/:*?"<>|]') or new_name == "." or new_name == ".." then
                                    Widgets.showToast(_("Folder name contains invalid characters."), 3)
                                    return
                                end

                                if ctx.active_tab == "device" then
                                    local old_path = item.path
                                    local parent_dir = old_path:match("^(.*)[/\\][^/\\]+$") or ""
                                    local new_path = (parent_dir ~= "") and (parent_dir .. "/" .. new_name) or new_name
                                    local ok_ren, ren_err = os.rename(old_path, new_path)
                                    if ok_ren then
                                        -- Update local_path on affected cached books
                                        local old_prefix = old_path:gsub("\\", "/"):gsub("/+$", "") .. "/"
                                        local new_prefix = new_path:gsub("\\", "/"):gsub("/+$", "") .. "/"
                                        for _, b in ipairs(ctx.getDeviceBooks() or {}) do
                                            if b.local_path then
                                                local norm_lp = b.local_path:gsub("\\", "/")
                                                if (norm_lp .. "/"):sub(1, #old_prefix) == old_prefix then
                                                    b.local_path = new_prefix .. norm_lp:sub(#old_prefix + 1)
                                                end
                                            end
                                        end
                                        ctx.refreshLocalBooks(true)
                                        if ctx.isAlive() then ctx.renderShelf() end
                                        Widgets.showToast(string.format(_("Renamed to '%s'."), new_name), 2.5)
                                    else
                                        Widgets.showToast(_("Rename failed: ") .. tostring(ren_err or "error"), 3.5)
                                    end
                                else
                                    -- Cloud virtual folder rename
                                    local old_prefix = tostring(item.path or ""):gsub("\\", "/"):gsub("^/+", ""):gsub("/+$", "")
                                    local parent_prefix = old_prefix:match("^(.*)/[^/]+$") or ""
                                    local new_prefix = (parent_prefix ~= "") and (parent_prefix .. "/" .. new_name) or new_name
                                    local id_to_dir, affected = {}, 0
                                    for _, b in ipairs(ctx.shelf_cache.cloud_books or {}) do
                                        local b_rel = tostring(b.relative_dir or ""):gsub("\\", "/"):gsub("^/+", ""):gsub("/+$", "")
                                        local book_id = b.cloud_id or b.id
                                        if book_id and (b_rel == old_prefix or b_rel:sub(1, #old_prefix + 1) == old_prefix .. "/") then
                                            id_to_dir[book_id] = new_prefix .. b_rel:sub(#old_prefix + 1)
                                            affected = affected + 1
                                        end
                                    end
                                    if affected > 0 then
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
                                    else
                                        Widgets.showToast(_("No cloud books to rename."), 2)
                                    end
                                end
                            end,
                        },
                    },
                }
            end))

            -- 6. Offload All (books with local file and cloud sync)
            table.insert(rows, Widgets.createMenuRow(_("Offload All"), chevron(), inner_w, function()
                closeDlg()
                local books = getFolderBooks()
                local offloadable = {}
                for _, b in ipairs(books) do
                    if b.local_path and (b.cloud_id or b.is_in_cloud) then
                        table.insert(offloadable, b)
                    end
                end
                if #offloadable == 0 then
                    Widgets.showToast(_("No local books in this folder are linked to cloud."), 2.5)
                    return
                end
                Widgets.showConfirmDialog{
                    title = _("Offload Folder"),
                    text = string.format(
                        _("Remove local files for %d book(s) in '%s'? They remain safe in Nimbus Cloud."),
                        #offloadable, folder_name
                    ),
                    ok_text = _("Offload"),
                    cancel_text = _("Cancel"),
                    ok_callback = function()
                        -- On the Device tab only copies inside this folder are removed.
                        local scope = nil
                        if ctx.active_tab == "device" then scope = item.path or "" end
                        local paths = {}
                        for _, b in ipairs(offloadable) do
                            for _, p in ipairs(Scanner.localPathsOf(b, scope)) do table.insert(paths, p) end
                        end
                        local _removed, failed = Scanner.deleteLocalFiles(paths)
                        ctx.refreshLocalBooks(false)
                        if ctx.isAlive() then ctx.renderShelf() end
                        if #failed > 0 then
                            Widgets.showToast(string.format(_("Could not remove %d file(s)."), #failed), 4)
                        else
                            Widgets.showToast(string.format(_("Offloaded %d book(s)."), #offloadable), 2.5)
                        end
                    end,
                }
            end))

            -- 7. Delete Folder
            table.insert(rows, Widgets.createMenuRow(_("Delete Folder"), chevron(), inner_w, function()
                closeDlg()
                if ctx.active_tab == "device" then
                    local books = getFolderBooks()
                    Widgets.showConfirmDialog{
                        title = _("Delete Folder from Device"),
                        text = string.format(
                            _("Delete folder '%s' and all %d book(s) inside it from this device?"),
                            folder_name, #books
                        ),
                        ok_text = _("Delete"),
                        cancel_text = _("Cancel"),
                        ok_callback = function()
                            local paths = {}
                            for _, b in ipairs(books) do
                                for _, p in ipairs(Scanner.localPathsOf(b, item.path or "")) do table.insert(paths, p) end
                            end
                            local _removed, failed = Scanner.deleteLocalFiles(paths)
                            local folder_gone = Scanner.removeEmptyDirs(item.path)
                            ctx.refreshLocalBooks(false)
                            if ctx.isAlive() then ctx.renderShelf() end
                            if #failed > 0 then
                                Widgets.showToast(string.format(_("Could not remove %d file(s)."), #failed), 4)
                            elseif folder_gone then
                                Widgets.showToast(string.format(_("Deleted folder '%s' from device."), folder_name), 2.5)
                            else
                                Widgets.showToast(string.format(_("Folder '%s' was kept because it still contains other files."), folder_name), 4)
                            end
                        end,
                    }
                else
                    -- Cloud Tab Delete
                    local cloud_books_in_folder = getFolderBooks()
                    if #cloud_books_in_folder == 0 then
                        Widgets.showToast(_("Folder is empty."), 2)
                        return
                    end
                    Widgets.showConfirmDialog{
                        title = _("Delete Folder from Cloud"),
                        text = string.format(
                            _("Permanently delete %d book(s) in '%s' from Nimbus Cloud? Local copies will stay on device."),
                            #cloud_books_in_folder, folder_name
                        ),
                        ok_text = _("Delete"),
                        cancel_text = _("Cancel"),
                        ok_callback = function()
                            if Sync.deleteCloudBooksBatch then
                                Sync.deleteCloudBooksBatch(cloud_books_in_folder, function(ok_bg, res)
                                    if ok_bg and type(res) == "table" and res.ok then
                                        if res.catalog then ctx.setCatalog(res.catalog) end
                                        Sync.saveCachedCatalog(ctx.getCatalog(), ctx.getMerged())
                                        ctx.refreshLocalBooks(false)
                                        if ctx.isAlive() then ctx.renderShelf() end
                                        Widgets.showToast(string.format(_("Deleted %d book(s) from Cloud."), res.count or #cloud_books_in_folder), 2.5)
                                    else
                                        Widgets.showToast(_("Failed to delete from cloud: ") .. tostring((type(res) == "table" and res.err) or res), 4)
                                    end
                                end)
                            end
                        end,
                    }
                end
            end))

            return Widgets.createMenuList(rows, inner_w)
        end,
        buttons = { { text = _("Close") } },
    }
end

return FolderMenu
