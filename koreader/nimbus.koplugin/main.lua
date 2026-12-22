--[[--
main.lua
Entry point for nimbus.koplugin (KOReader Plugin).
--]]

local WidgetContainer = require("ui/widget/container/widgetcontainer")
local UIManager = require("ui/uimanager")
local Device = require("device")
local Dispatcher = require("dispatcher")
local Event = require("ui/event")
local ok_loc, Localization = pcall(require, "localization_nimbus")
local _ = (ok_loc and Localization and Localization.getHelper) and Localization:getHelper() or require("gettext")

local Constants = require("nimbus_constants")
local Conductor = require("nimbus_conductor")
local Logger = require("nimbus_logger")
local Settings = require("nimbus_settings")
local Accounts = require("nimbus_accounts")
local Cloud = require("nimbus_cloud")
local Hash = require("nimbus_hash")
local Matcher = require("nimbus_matcher")
local Merge = require("nimbus_merge")
local Sync = require("nimbus_sync")
local Annotations = require("nimbus_annotations")
local BookInfo = require("nimbus_bookinfo")
local XRay = require("nimbus_xray")
local KOSync = require("nimbus_kosync")
local UILibrary = require("nimbus_ui_library")
local Widgets = require("nimbus_ui_widgets")
local NimbusProgress = require("nimbus_progress")

local function calculateOptimalPos(order_tools)
    local pos = 2
    for idx, id in ipairs(order_tools) do
        if id == "Storefront" or id == "xray" or id == "backup" then
            if idx >= pos then
                pos = idx + 1
            end
        end
    end
    return pos
end

local function injectIntoToolsMenu()
    local menu_orders = {
        "ui/elements/reader_menu_order",
        "ui/elements/filemanager_menu_order",
        "apps/reader/modules/readermenuorder",
    }
    for _, order_path in ipairs(menu_orders) do
        local ok, order = pcall(require, order_path)
        if ok and type(order) == "table" and type(order.tools) == "table" then
            for i = #order.tools, 1, -1 do
                if order.tools[i] == "nimbus" or order.tools[i] == "Nimbus" then
                    table.remove(order.tools, i)
                end
            end
            local pos = calculateOptimalPos(order.tools)
            table.insert(order.tools, pos, "nimbus")
        end
    end

    local ok_ms, MenuSorter = pcall(require, "ui/menusorter")
    if ok_ms and MenuSorter and not MenuSorter._nimbus_hooked then
        MenuSorter._nimbus_hooked = true
        local orig_sort = MenuSorter.sort
        MenuSorter.sort = function(this, item_table, order)
            if order and type(order.tools) == "table" and item_table and (item_table.nimbus or item_table.Nimbus) then
                for i = #order.tools, 1, -1 do
                    if order.tools[i] == "nimbus" or order.tools[i] == "Nimbus" then
                        table.remove(order.tools, i)
                    end
                end
                local pos = calculateOptimalPos(order.tools)
                table.insert(order.tools, pos, "nimbus")
            end
            return orig_sort(this, item_table, order)
        end
    end
end

local Nimbus = WidgetContainer:extend{
    name = "nimbus",
    is_doc_only = false,
}

local _live_nimbus_plugin = nil

local function getEmbedSlot(fm_self)
    if fm_self and fm_self._navbar_inner and fm_self._navbar_inner[1] then
        return fm_self._navbar_inner
    end
    return fm_self and fm_self[1]
end

local function embedIntoFileManager(fm_self)
    local slot = getEmbedSlot(fm_self)
    if not fm_self or not slot or not slot[1] then return end
    if not Settings.load().use_as_home_screen or fm_self._nimbus_browsing_files then return end
    if fm_self._nimbus_embedded_view and slot[1] == fm_self._nimbus_embedded_view then return end

    local ok_err, err = pcall(function()
        fm_self._nimbus_orig_fc = fm_self._nimbus_orig_fc or slot[1]
        local view = UILibrary.buildView(function(filepath)
            if _live_nimbus_plugin then
                _live_nimbus_plugin:openBookFile(filepath)
            else
                local ok_rm, ReaderUI = pcall(require, "apps/reader/readerui")
                if ok_rm and ReaderUI and ReaderUI.showReader then
                    ReaderUI:showReader(filepath)
                end
            end
        end, {
            is_home_screen = true,
            embedded_fm = fm_self,
        })
        fm_self._nimbus_embedded_view = view
        slot[1] = view
        -- buildView renders before the view is attached to the FileManager slot; draw again now.
        if view.refreshView then view.refreshView() end
        if not fm_self._nimbus_key_patched then
            fm_self._nimbus_key_patched = true
            local orig_onKeyPress = fm_self.onKeyPress
            fm_self.onKeyPress = function(self_fm, key)
                local cur_slot = getEmbedSlot(self_fm)
                if self_fm._nimbus_embedded_view and cur_slot and cur_slot[1] == self_fm._nimbus_embedded_view
                    and not self_fm._nimbus_browsing_files then
                    if self_fm._nimbus_embedded_view.onKeyPress and self_fm._nimbus_embedded_view:onKeyPress(key) then
                        return true
                    end
                end
                return orig_onKeyPress(self_fm, key)
            end
        end
        if not fm_self._nimbus_swipe_patched and type(fm_self.onSwipeFM) == "function" then
            fm_self._nimbus_swipe_patched = true
            local orig_onSwipeFM = fm_self.onSwipeFM
            fm_self.onSwipeFM = function(self_fm, ges)
                local cur_slot = getEmbedSlot(self_fm)
                if self_fm._nimbus_embedded_view and cur_slot and cur_slot[1] == self_fm._nimbus_embedded_view
                    and not self_fm._nimbus_browsing_files then
                    if ges and self_fm._nimbus_embedded_view.onSwipe then
                        self_fm._nimbus_embedded_view:onSwipe(nil, ges)
                        self_fm._nimbus_embedded_view._last_handled_ges = ges
                        return true
                    end
                end
                return orig_onSwipeFM(self_fm, ges)
            end
        end
    end)
    if not ok_err then
        local diag_id = Logger.diagnosticId("embed_home_screen")
        local platform = (Device and Device.isAndroid and Device:isAndroid()) and "android" or ((Device and Device.getModel and Device:getModel()) or "koreader")
        Logger.writeDiagnosticBundle(Constants.VERSION, platform, Settings.load(), err)
        Logger.warn("Failed to embed into FileManager, falling back: " .. tostring(err))
        if fm_self._nimbus_orig_fc then
            slot[1] = fm_self._nimbus_orig_fc
        end
        Widgets.showToast(string.format(_("Nimbus home screen could not load (diagnostic %s)."), diag_id), 5)
    end
end

local function installHomeScreenPatch()
    local ok_fm, FileManager = pcall(require, "apps/filemanager/filemanager")
    if not ok_fm or not FileManager or FileManager._nimbus_setup_patched then return end
    FileManager._nimbus_setup_patched = true
    local orig_setupLayout = FileManager.setupLayout
    FileManager.setupLayout = function(fm_self, ...)
        orig_setupLayout(fm_self, ...)
        embedIntoFileManager(fm_self)
    end

    local ok_fc, FileChooser = pcall(require, "ui/widget/filechooser")
    if ok_fc and FileChooser and not FileChooser._nimbus_refresh_patched then
        FileChooser._nimbus_refresh_patched = true
        local orig_refreshPath = FileChooser.refreshPath
        FileChooser.refreshPath = function(fc_self, ...)
            local res = orig_refreshPath(fc_self, ...)
            local inst = FileManager.instance
            if inst and inst._nimbus_embedded_view and not inst._nimbus_browsing_files and inst._nimbus_embedded_view.refreshView then
                inst._nimbus_embedded_view.refreshView()
            end
            return res
        end
    end
end

function Nimbus:init()
    _live_nimbus_plugin = self
    self._last_sync_ts = 0
    Logger.init(self.path)
    Logger.startSession(Constants.VERSION)
    if ok_loc and Localization and Localization.ensureInit then
        Localization:ensureInit(self.path)
    end
    injectIntoToolsMenu()
    local ok_acc, err_acc = pcall(Accounts.ensure)
    if not ok_acc then Logger.warn("Could not set up accounts: " .. tostring(err_acc)) end
    local cfg = Settings.load()
    self:onDispatcherRegisterActions()
    self:registerBookshelf()
    if self.ui and self.ui.menu then
        self.ui.menu:registerToMainMenu(self)
    end
    Conductor.setProfile({
        plugin = "nimbus",
        is_foreground = function()
            return self:isForeground()
        end,
        on_reclaim = function(level)
            self:reclaimCaches(level)
        end,
        on_cancel_bg = function()
            if Sync.cancelBackgroundTasks then
                Sync.cancelBackgroundTasks()
            end
            if not self:isForeground() then
                local ok_cov, Covers = pcall(require, "nimbus_covers")
                if ok_cov and Covers and Covers.clearFetchQueue then
                    Covers.clearFetchQueue()
                end
            end
        end,
    })
    if UIManager and UIManager.nextTick then
        UIManager:nextTick(function()
            Conductor.ensureRegistered()
        end)
    end
    installHomeScreenPatch()
    if cfg.use_as_home_screen and self.ui and not self.ui.document and getEmbedSlot(self.ui) then
        embedIntoFileManager(self.ui)
        if package.loaded["infra/sui_core"] then
            UIManager:scheduleIn(0, function()
                if self.ui and self.ui._nimbus_embedded_view and not self.ui._nimbus_browsing_files
                    and self.ui._nimbus_embedded_view.refreshView then
                    self.ui._nimbus_embedded_view.refreshView()
                end
            end)
        end
    end
end

--- Offers the Nimbus shelf to the Bookshelf plugin, when it is installed.
function Nimbus:registerBookshelf()
    local function register()
        local ok, err = pcall(function() return require("nimbus_bookshelf").register(self.ui) end)
        if not ok then Logger.warn("Bookshelf support failed to load: " .. tostring(err)) end
    end
    if self.ui and self.ui.bookshelf then
        register()
    elseif UIManager and UIManager.nextTick then
        -- Plugins load in name order, so Bookshelf may not be there yet.
        UIManager:nextTick(register)
    end
end

function Nimbus:onDispatcherRegisterActions()
    Dispatcher:registerAction("nimbus_open_library", {
        category = "none",
        event = "NimbusOpenLibrary",
        title = _("Nimbus: Open Cloud Library"),
        general = true,
    })
    Dispatcher:registerAction("nimbus_sync_now", {
        category = "none",
        event = "NimbusSyncNow",
        title = _("Nimbus: Sync Current Book"),
        reader = true,
    })
    Dispatcher:registerAction("nimbus_switch_account", {
        category = "none",
        event = "NimbusSwitchAccount",
        title = _("Nimbus: Switch Account"),
        general = true,
    })
    Dispatcher:registerAction("nimbus_upload_book", {
        category = "none",
        event = "NimbusUploadBook",
        title = _("Nimbus: Upload Current Book"),
        reader = true,
    })
end

function Nimbus:onNimbusOpenLibrary()
    self:openLibrary()
    return true
end

function Nimbus:onNimbusSyncNow()
    self:syncCurrentBook(true)
    return true
end

function Nimbus:onNimbusSwitchAccount()
    require("nimbus_ui_accounts").showSwitcher()
    return true
end

function Nimbus:onNimbusUploadBook()
    self:uploadCurrentBook()
    return true
end

function Nimbus:openBookFile(filepath)
    if not filepath then return end
    local ok_rm, ReaderUI = pcall(require, "apps/reader/readerui")
    if ok_rm and ReaderUI and ReaderUI.showReader then
        ReaderUI:showReader(filepath)
    elseif self.ui and self.ui.openFile then
        self.ui:openFile(filepath)
    end
end

function Nimbus:openLibrary(is_home_screen)
    local has_doc = (self.ui and self.ui.document ~= nil)
    local open_doc_info = nil
    if has_doc then
        local fp, props = self:getDocProps()
        open_doc_info = {
            filepath = fp,
            props = props,
            open_doc = self.ui.document,
        }
    end
    local function open()
    local ok, err = xpcall(function() UILibrary.show(function(filepath)
        self:openBookFile(filepath)
    end, {
        is_home_screen = (is_home_screen == true),
        open_doc_info = open_doc_info,
        on_sync_now = function()
            if has_doc then
                self:syncCurrentBook(false)
            end
        end,
    }) end, debug.traceback)
    if not ok then
        local id = Logger.diagnosticId("open_library")
        local platform = (Device and Device.isAndroid and Device:isAndroid()) and "android" or ((Device and Device.getModel and Device:getModel()) or "koreader")
        Logger.writeDiagnosticBundle(Constants.VERSION, platform, Settings.load(), err)
        Widgets.showToast(string.format(_("Nimbus could not open the library (diagnostic %s)."), id), 5)
    end
    end
    UIManager:nextTick(open)
end

function Nimbus:addToMainMenu(menu_items)
    injectIntoToolsMenu()
    menu_items.nimbus = {
        text = _("Nimbus"),
        sorting_hint = "tools",
        callback = function()
            self:openLibrary()
        end,
    }
end

function Nimbus:getDocProps()
    if not self.ui or not self.ui.document then return nil end
    local filepath = self.ui.document.file
    local props = self.ui.doc_props or (self.ui.document.getProps and self.ui.document:getProps()) or {}
    return filepath, {
        title = props.title,
        authors = props.authors,
        series = props.series,
        series_index = props.series_index,
        language = props.language,
        isbn = props.isbn,
    }
end

-- Identifies the place in the open book, plus a finished/on hold mark set by the reader.
function Nimbus:getPositionKey()
    local ui = self.ui
    local pos = (ui.document.getXPointer and ui.document:getXPointer())
        or (ui.paging and ui.paging.current_page)
    local summary = ui.doc_settings and ui.doc_settings:readSetting("summary")
    local status = summary and summary.status
    if status ~= "complete" and status ~= "abandoned" then status = "" end
    return tostring(pos) .. "|" .. status
end

-- When this device last moved to its current position. Syncing compares this with other
-- devices' timestamps, so merely opening a book must not make its position look new.
function Nimbus:stampPosition()
    local ds = self.ui and self.ui.doc_settings
    if not ds or not self.ui.document then return os.time() end
    local key = self:getPositionKey()
    local rec = ds:readSetting("nimbus_position")
    if rec and rec.key == key then return rec.updated_at end
    local ts
    if rec then
        ts = os.time()
    else
        -- First time seen: the settings file dates from the last read (0 if never opened).
        local ok_lfs, lfs = pcall(require, "libs/libkoreader-lfs")
        ts = ok_lfs and ds.source_candidate and lfs.attributes(ds.source_candidate, "modification") or 0
    end
    ds:saveSetting("nimbus_position", { key = key, updated_at = ts })
    return ts
end

-- KOReader sends this just before writing the book's settings (autosave, suspend).
function Nimbus:onSaveSettings()
    if self.ui and self.ui.document then self:stampPosition() end
end

-- Sink or KOReader's KOSync, when set to sync automatically, does the jumping itself.
-- Returns its server and username, or nil when Nimbus is on its own.
function Nimbus:getExternalSync()
    for _, name in ipairs({ "sink", "kosync" }) do
        local plugin = self.ui and self.ui[name]
        local s = plugin and plugin.settings
        if s and s.auto_sync and s.username and s.username ~= "" then
            local server
            if name == "sink" then
                server = s.server_url
            else
                server = s.custom_server
                if not server or server == "" then server = "https://sync.koreader.rocks" end
            end
            return { name = name, server = tostring(server or ""):gsub("/+$", ""), username = s.username, plugin = plugin }
        end
    end
end

-- What the other sync plugin uses to talk to its server about the open book.
function Nimbus:getExternalAccount(external)
    local plugin = external and external.plugin
    local s = plugin and plugin.settings
    if not s or not s.userkey or s.userkey == "" then return nil end
    local account = { server = external.server, username = s.username, userkey = s.userkey }
    pcall(function()
        if external.name == "sink" then
            account.document = plugin:_getDocumentMD5()
            account.device, account.device_id = plugin:_getDeviceInfo()
            account.book_key = select(3, plugin:_getBookMetadata())
        else
            account.document = plugin:getDocumentDigest()
            account.device = s.kosync_hostname or require("device").model
            account.device_id = plugin.device_id
        end
    end)
    -- Without these the position could be filed under the wrong book or device.
    if not account.document or not account.device_id then return nil end
    return account
end

-- False when the bridge is off, or the other plugin already reads and writes the same account.
function Nimbus:useKOSyncBridge(cfg, external)
    if not KOSync.isConfigured(cfg) then return false end
    return not (external and external.username == cfg.kosync_username
        and external.server == tostring(cfg.kosync_server or ""):gsub("/+$", ""))
end

function Nimbus:getCurrentProgressState(book_id, partial_md5)
    local ui = self.ui
    if not ui or not ui.document then return nil end
    local ds = ui.doc_settings
    -- percent_finished in the settings is only as fresh as the last save, so ask the reader.
    local view = ui.rolling or ui.paging
    local pct = (view and view.getLastPercent and view:getLastPercent())
        or (ds and ds:readSetting("percent_finished")) or 0
    local page = (ui.paging and ui.paging.current_page)
        or (ui.document.getCurrentPage and ui.document:getCurrentPage()) or nil
    local total = ui.document.getPageCount and ui.document:getPageCount() or nil
    local xpointer = (ui.document.getXPointer and ui.document:getXPointer())
        or (ds and ds:readSetting("last_xpointer"))
        or nil
    local chapter = nil
    if ui.toc and ui.toc.getTocTitleByPage and page then
        pcall(function() chapter = ui.toc:getTocTitleByPage(page) end)
    end
    local summary = ds and ds:readSetting("summary")
    local raw_status = summary and summary.status
    local status = "reading"
    if raw_status == "complete" or raw_status == "finished" or pct >= 0.99 then
        status = "finished"
    elseif raw_status == "abandoned" then
        status = "abandoned"
    elseif pct <= 0 then
        status = "unread"
    end
    return {
        book_id = book_id,
        partial_md5 = partial_md5,
        percent = pct,
        page = page,
        total_pages = total,
        chapter = chapter,
        xpointer = xpointer,
        cfi = nil,
        text_anchor = nil,
        status = status,
        rating = nil,
        updated_at = self:stampPosition(),
    }
end

function Nimbus:jumpToRemotePosition(remote_prog)
    local ui = self.ui
    if not ui or not ui.document or not remote_prog then return end
    -- Lets the reader's "back" return to where they were.
    if ui.link and ui.link.addCurrentLocationToStack then ui.link:addCurrentLocationToStack() end
    local page = tonumber(remote_prog.page)
    if ui.paging then
        -- KOSync sends a paged document's page number in place of the xpointer.
        page = page or tonumber(remote_prog.xpointer)
    elseif remote_prog.xpointer then
        ui:handleEvent(Event:new("GotoXPointer", remote_prog.xpointer))
        return
    elseif remote_prog.percent then
        ui:handleEvent(Event:new("GotoPercent", remote_prog.percent * 100))
        return
    end
    if page then ui:handleEvent(Event:new("GotoPage", page)) end
end

function Nimbus:uploadCurrentBook(on_done)
    local filepath, props = self:getDocProps()
    if not filepath then
        if on_done then on_done(false) end
        return
    end
    local filename = filepath:match("([^/\\]+)$") or filepath
    Logger.action("Uploading current book: " .. filename)
    local prog_dlg = NimbusProgress:new{
        title = _("Uploading to Nimbus Cloud"),
        subtitle = _("Preparing upload…"),
        detail = filename,
        progress = 0,
    }
    prog_dlg:show()

    UIManager:nextTick(function()
        Sync.uploadBook(filepath, props, nil, function(ok, res, already_there)
            prog_dlg:close()
            if ok and already_there then
                Widgets.showToast(string.format(_("'%s' is already in the cloud."), tostring(res.title)), 3)
            elseif ok then
                Logger.info("Uploaded book to Nimbus Cloud: " .. tostring(res.title))
                Widgets.showToast(string.format(_("Uploaded '%s' to Nimbus Cloud!"), tostring(res.title)), 3)
            elseif res ~= "canceled" then
                Logger.err("Upload failed for " .. filename .. ": " .. tostring(res))
                Widgets.showToast(_("Upload failed: ") .. tostring(res), 4)
            else
                Logger.info("Upload canceled by user: " .. filename)
            end
            if on_done then on_done(ok) end
        end, {
            is_canceled = function() return prog_dlg:isCanceled() end,
            on_progress = function(sent, total, phase)
                local pct = (total and total > 0) and math.floor((sent / total) * 100) or 0
                local sub = (phase == "finalizing")
                    and _("Finalizing catalog…")
                    or string.format("%s / %s (%d%%)", NimbusProgress.formatBytes(sent), NimbusProgress.formatBytes(total), pct)
                prog_dlg:setProgress(pct, sub)
            end,
        })
    end)
end

--- The accounts whose cloud has the open book, which need not include the selected one. Empty
-- when there is nothing to choose between, and the selected account is used.
function Nimbus:bookAccounts()
    if Accounts.count() < 2 or not (self.ui and self.ui.document) then return {} end
    local filepath, props = self:getDocProps()
    if not filepath then return {} end
    local ds = self.ui.doc_settings
    props.partial_md5 = (ds and ds:readSetting("partial_md5_checksum")) or Hash.partialMD5(filepath)
    local ok, ids = pcall(Accounts.forBook, filepath, props)
    return ok and ids or {}
end

--- Runs fn for each account the open book is in. The first is the main one: only it follows
-- another sync plugin, and the reader jumps at most once, to the latest position of any cloud.
function Nimbus:forEachBookAccount(fn)
    local ids = self:bookAccounts()
    if #ids == 0 then return fn(self, false) end
    for i, id in ipairs(ids) do
        Accounts.with(id, fn, self, i > 1)
    end
end

function Nimbus:syncCurrentBook(interactive, woken, read_at)
    local filepath = self:getDocProps()
    if not filepath then return end
    local now = os.time()
    if not interactive and (now - (self._last_sync_ts or 0)) < Constants.AUTO_SYNC_DEBOUNCE_SEC then
        return
    end
    self._last_sync_ts = now
    self._jumped_ts = 0
    self:forEachBookAccount(function(plugin, secondary)
        return plugin:syncOpenBook(interactive, woken, read_at, secondary)
    end)
end

-- woken: the book was already open, so only a position read since ours may move the reader.
-- read_at: when this device last read, noted before another sync plugin could move the page.
function Nimbus:syncOpenBook(interactive, woken, read_at, secondary)
    local cloud_ok = Cloud.isConfigured()
    -- The other sync plugin's server is the same whichever cloud this is.
    local kosync_ok = KOSync.isConfigured() and not secondary
    if not cloud_ok and not kosync_ok then return end
    local filepath, props = self:getDocProps()
    if not filepath then return end

    local cfg = Settings.load()
    local ds = self.ui and self.ui.doc_settings
    local pmd5_hint = ds and ds:readSetting("partial_md5_checksum") or nil

    local external = (not secondary) and self:getExternalSync() or nil
    kosync_ok = (not secondary) and self:useKOSyncBridge(cfg, external)
    local external_account = self:getExternalAccount(external)

    local function samePosition(remote, local_prog)
        if remote.xpointer then
            return tostring(remote.xpointer) == tostring(local_prog.xpointer or local_prog.page)
        end
        return remote.page ~= nil and remote.page == local_prog.page
    end

    -- Sink's rule: jump to a position that is further along, or more recent than ours.
    local function worthJumpingTo(remote, local_prog)
        if not remote or not local_prog or remote.device_id == cfg.device_id then return false end
        if samePosition(remote, local_prog) then return false end
        local ahead = (tonumber(remote.percent) or 0) - (tonumber(local_prog.percent) or 0)
        if ahead > Constants.WHISPERSYNC_FORWARD_THRESHOLD then return true end
        -- Going back needs a real position: some records only carry a percentage and a file time.
        -- The web reader's EPUB position is a cfi, which we follow by its percentage.
        return (remote.xpointer or remote.page or remote.cfi) ~= nil
            and (tonumber(remote.updated_at) or 0) > (tonumber(local_prog.updated_at) or 0)
    end

    local function applyRemoteCandidate(remote, local_prog)
        local remote_pct = tonumber(remote.percent) or 0
        local local_pct = tonumber(local_prog.percent) or 0
        Logger.info(string.format("Remote progress (%.1f%% vs %.1f%%) from %s", remote_pct * 100, local_pct * 100, tostring(remote.device_id)))
        local before = self:getPositionKey()
        self:jumpToRemotePosition(remote)
        -- A percentage can land on the page already open.
        if self:getPositionKey() == before then return end
        Widgets.showToast(string.format(_("Jumped to %.1f%% from %s"), remote_pct * 100, tostring(remote.device_id)), 4)
    end

    local local_prog = self:getCurrentProgressState(pmd5_hint, pmd5_hint)

    local position_key = local_prog and self:getPositionKey()
    read_at = read_at or (local_prog and tonumber(local_prog.updated_at)) or 0

    local known_id = cfg.sync_book_info and cloud_ok
        and Matcher.resolve(filepath, (Sync.loadCachedCatalog()), props) or nil
    local synced_cover = known_id and BookInfo.syncedCover(self.ui, known_id) or nil
    local xray_job = cfg.sync_book_info and cloud_ok and self:prepareXRay(filepath) or nil

    Sync.runInBackground(function()
        local pmd5 = pmd5_hint or Hash.partialMD5(filepath)
        if local_prog then
            local_prog.book_id = local_prog.book_id or pmd5
            local_prog.partial_md5 = local_prog.partial_md5 or pmd5
        end
        local best_remote = nil
        local sync_err = nil
        local not_in_cloud = false
        local kosync_pushed = false
        local highlight_book_id, highlight_shards = nil, nil
        local info_book_id, info_shards = nil, nil
        local web_position = nil

        -- Of the positions worth jumping to, the most recently read wins.
        local function consider(remote)
            if not worthJumpingTo(remote, local_prog) then return end
            -- Otherwise a device that is further along would undo rereading at every wake.
            if woken and (tonumber(remote.updated_at) or 0) <= (tonumber(local_prog.updated_at) or 0) then return end
            if not best_remote or (tonumber(remote.updated_at) or 0) > (tonumber(best_remote.updated_at) or 0) then
                best_remote = remote
            end
        end

        if cloud_ok then
            local ok_cat, catalog = false, nil
            Sync.loadCatalog(function(ok, res)
                ok_cat = ok
                catalog = res
            end, { allow_dedup_save = false })
            if not ok_cat then
                sync_err = tostring(catalog)
            else
                local book_id = Matcher.resolve(filepath, catalog, props)
                if book_id then
                    if cfg.sync_highlights then
                        Sync.fetchAllDeviceShards("annotations.json", function(ok_a, shards)
                            if not ok_a then return end
                            highlight_book_id, highlight_shards = book_id, {}
                            -- Only this book's records need to come back from the background task.
                            for _, shard in ipairs(shards) do
                                local list = type(shard.books) == "table" and shard.books[book_id]
                                if list then
                                    table.insert(highlight_shards, { device_id = shard.device_id, books = { [book_id] = list } })
                                end
                            end
                        end)
                    end
                    if cfg.sync_book_info then
                        Sync.fetchAllDeviceShards("bookinfo.json", function(ok_i, shards)
                            if not ok_i then return end
                            info_book_id, info_shards = book_id, {}
                            for _, shard in ipairs(shards) do
                                local fields = type(shard.books) == "table" and shard.books[book_id]
                                if fields then
                                    table.insert(info_shards, { device_id = shard.device_id, books = { [book_id] = fields } })
                                end
                            end
                            BookInfo.fetchCover(book_id, info_shards, book_id == known_id and synced_cover or nil)
                        end)
                    end
                    local merged = nil
                    Sync.fetchAllDeviceShards("progress.json", function(ok_p, shards)
                        if ok_p then
                            merged = Merge.mergeProgress(shards)
                            consider(merged[book_id])
                            if external_account then
                                web_position = Merge.webPosition(shards, book_id, cfg.device_id)
                            end
                        end
                    end)
                    if merged then
                        Sync.saveCachedCatalog(catalog, merged)
                    end
                    if local_prog then
                        local lp = {}
                        for k, v in pairs(local_prog) do lp[k] = v end
                        lp.book_id = book_id
                        local st = Sync.loadLocalState()
                        st.progress[book_id] = lp
                        Sync.saveLocalState(st)
                        Sync.uploadDeviceProgress(st.progress)
                    end
                    XRay.upload(book_id, xray_job)
                elseif not kosync_ok then
                    not_in_cloud = true
                end
            end
        end

        if kosync_ok then
            -- The server keeps one position per book, so don't replace one we would jump to.
            local may_push = false
            KOSync.pullProgress(filepath, props, function(ok_k, k_remote)
                if ok_k and k_remote then
                    consider(k_remote)
                    may_push = local_prog ~= nil and (k_remote.device_id == cfg.device_id
                        or not (samePosition(k_remote, local_prog) or worthJumpingTo(k_remote, local_prog)))
                else
                    may_push = k_remote == "empty"
                end
            end)
            if may_push and local_prog then
                KOSync.pushProgress(filepath, props, local_prog, function(ok_push)
                    kosync_pushed = ok_push
                end)
            end
        end

        -- The other plugin never sees the web reader, so a position read there after both this
        -- device and that plugin's server is followed here and then handed to the server.
        if web_position and local_prog then
            if web_position.updated_at <= read_at or samePosition(web_position, local_prog) then
                web_position = nil
            else
                KOSync.pullProgress(filepath, props, function(ok_e, e_remote)
                    local older = ok_e and e_remote.updated_at < web_position.updated_at
                    if not older and e_remote ~= "empty" then web_position = nil end
                end, external_account)
            end
        end

        return {
            web_position = web_position,
            best_remote = best_remote,
            sync_err = sync_err,
            not_in_cloud = not_in_cloud,
            kosync_pushed = kosync_pushed,
            highlight_book_id = highlight_book_id,
            highlight_shards = highlight_shards,
            info_book_id = info_book_id,
            info_shards = info_shards,
        }
    end, function(ok_bg, res)
        if not ok_bg or type(res) ~= "table" or res.sync_err then
            -- Lets the sync that follows a reconnect run straight away.
            self._last_sync_ts = 0
        end
        if not ok_bg or type(res) ~= "table" then
            if not interactive and (res == "low_memory" or res == "suspended" or res == "canceled") then
                Logger.info("Sync current book deferred: " .. tostring(res))
                return
            end
            Logger.warn("Sync current book failed: " .. tostring(res))
            if interactive then
                Widgets.showToast(_("Sync error: ") .. tostring(res), 3)
            end
            return
        end
        if res.kosync_pushed then
            self._synced_position = position_key
        end
        if res.sync_err then
            Logger.warn("Sync current book cloud error: " .. tostring(res.sync_err))
            if interactive then
                Widgets.showToast(_("Sync error: ") .. tostring(res.sync_err), 3)
            end
            return
        end
        if res.not_in_cloud then
            if interactive and not secondary then
                Widgets.showToast(_("Book is not in Nimbus Cloud yet. Use 'Upload Current Book to Cloud'."), 3)
            end
            return
        end
        if res.highlight_book_id and self:getDocProps() == filepath then
            self:syncHighlights(res.highlight_book_id, res.highlight_shards)
            Sync.runInBackground(function()
                Sync.uploadDeviceAnnotations()
            end, nil, {
                priority = interactive and "foreground" or "idle_bg",
                task = "upload_highlights",
                dedupe_key = "nimbus:upload_highlights",
            })
        end
        if res.info_book_id and self:getDocProps() == filepath then
            self:syncBookInfo(res.info_book_id, res.info_shards)
            Sync.runInBackground(function()
                Sync.uploadDeviceBookInfo()
            end, nil, {
                priority = interactive and "foreground" or "idle_bg",
                task = "upload_bookinfo",
                dedupe_key = "nimbus:upload_bookinfo",
            })
        end
        -- Several clouds may each hold a newer position: the reader jumps once, to the latest.
        if self.ui and self.ui.document and res.best_remote and not external
                and (tonumber(res.best_remote.updated_at) or 0) > (self._jumped_ts or 0) then
            self._jumped_ts = tonumber(res.best_remote.updated_at) or 0
            applyRemoteCandidate(res.best_remote, local_prog)
        elseif external and res.web_position and self:getDocProps() == filepath then
            applyRemoteCandidate(res.web_position, local_prog)
            local state = self:getCurrentProgressState(local_prog.book_id, local_prog.partial_md5)
            Sync.runInBackground(function()
                KOSync.pushProgress(filepath, props, state, nil, external_account)
            end, nil, {
                priority = interactive and "foreground" or "idle_bg",
                task = "push_web_position",
                dedupe_key = "nimbus:push_web_position",
            })
        end
        if interactive and not secondary then
            Widgets.showToast(_("Reading sync complete."), 2)
        end
    end, {
        user_initiated = (interactive == true),
        priority = interactive and "foreground" or "idle_bg",
        task = "sync_current_book",
        dedupe_key = "nimbus:sync_book:" .. tostring(pmd5_hint or filepath),
    })
end

--- Records highlight changes in the open book and, given other devices' shards, applies theirs.
function Nimbus:syncHighlights(book_id, shards)
    local ok, err = pcall(Annotations.sync, self.ui, book_id, shards)
    if not ok then
        Logger.warn("Highlight sync failed: " .. tostring(err))
    end
end

--- The same for rating, review, custom cover and book details.
function Nimbus:syncBookInfo(book_id, shards)
    local ok, err = pcall(BookInfo.sync, self.ui, book_id, shards)
    if not ok then
        Logger.warn("Rating and cover sync failed: " .. tostring(err))
    end
end

--- What is needed to share the open book's X-Ray data, or nil when there is none.
function Nimbus:prepareXRay(filepath)
    local ok, job = pcall(XRay.prepare, self.ui, filepath)
    if ok then return job end
    Logger.warn("Could not read X-Ray data: " .. tostring(job))
end

function Nimbus:onReaderReady()
    return self:forEachBookAccount(function(plugin, secondary)
        return plugin:openedBook(secondary)
    end)
end

function Nimbus:openedBook(secondary)
    local cfg = Settings.load()
    if self.ui and self.ui.document then
        self:stampPosition()
        self._synced_position = self:getPositionKey()
        -- Note what is already highlighted before anything can be deleted, even with no network.
        if (cfg.sync_highlights or cfg.sync_book_info) and Cloud.isConfigured() then
            local filepath, props = self:getDocProps()
            local book_id = filepath and Matcher.resolve(filepath, (Sync.loadCachedCatalog()), props)
            if book_id then
                if cfg.sync_highlights then self:syncHighlights(book_id) end
                if cfg.sync_book_info then self:syncBookInfo(book_id) end
            end
        end
    end
    -- One sync follows for every account the book is in.
    if cfg.auto_sync_open and not secondary then
        Logger.debug("onReaderReady: scheduling auto-sync")
        local read_at = self.ui and self.ui.document and self:stampPosition()
        UIManager:scheduleIn(1, function()
            self:syncCurrentBook(false, false, read_at)
        end)
    end
end

function Nimbus:onCloseDocument()
    return self:forEachBookAccount(function(plugin, secondary)
        return plugin:closingBook(secondary)
    end)
end

-- sleeping: the device is going to sleep with the book open. Only what was read is sent, as there
-- may be little time; other devices' reading is fetched on waking.
function Nimbus:closingBook(secondary, sleeping)
    -- The settings are written after this, when the document is already gone.
    self:stampPosition()
    if package.loaded["nimbus_bookshelf"] and not sleeping then
        -- Progress shown on the Bookshelf shelf is stale once a book is closed.
        UIManager:nextTick(package.loaded["nimbus_bookshelf"].changed)
    end
    local cfg = Settings.load()
    if not cfg.auto_sync_close then return end

    local filepath, props = self:getDocProps()
    if not filepath then return end
    local ds = self.ui and self.ui.doc_settings
    local pmd5_hint = ds and ds:readSetting("partial_md5_checksum") or nil
    local local_prog = self:getCurrentProgressState(pmd5_hint, pmd5_hint)
    if not local_prog then return end
    -- Closing without reading must not replace a position another device saved meanwhile.
    local position_key = self:getPositionKey()
    local moved = position_key ~= self._synced_position

    -- Update in-memory scanner cache immediately so Home Screen shows the new % without re-scanning disk
    local ok_sc, Scanner = pcall(require, "nimbus_scanner")
    if ok_sc and Scanner and type(Scanner._mem_cache) == "table" then
        for _, item in ipairs(Scanner._mem_cache) do
            if item.local_path == filepath then
                item.percent = local_prog.percent
                item.status = local_prog.status
                item.last_read_ts = os.time()
                break
            end
        end
    end

    local cloud_ok = Cloud.isConfigured()
    local kosync_ok = (not secondary) and self:useKOSyncBridge(cfg, self:getExternalSync())

    local xray_job = cfg.sync_book_info and cloud_ok and self:prepareXRay(filepath) or nil
    -- Read the highlights now, while the document is still open.
    if cloud_ok and (cfg.sync_highlights or cfg.sync_book_info) then
        local book_id = Matcher.resolve(filepath, (Sync.loadCachedCatalog()), props)
        if book_id then
            if cfg.sync_highlights then self:syncHighlights(book_id) end
            if cfg.sync_book_info then self:syncBookInfo(book_id) end
        end
    end

    local function start()
        Sync.runInBackground(function()
            local kosync_pushed = false
            local pmd5 = pmd5_hint or Hash.partialMD5(filepath)
            local_prog.partial_md5 = local_prog.partial_md5 or pmd5
            local upload_progress, xray_book_id = nil, nil
            if cloud_ok then
                local cached_cat, merged_prog = Sync.loadCachedCatalog()
                local book_id = Matcher.resolve(filepath, cached_cat, props)
                if book_id then
                    xray_book_id = book_id
                    local_prog.book_id = book_id
                    local_prog.device_id = cfg.device_id
                    local st = Sync.loadLocalState()
                    st.progress[book_id] = local_prog
                    Sync.saveLocalState(st)
                    merged_prog = merged_prog or {}
                    merged_prog[book_id] = local_prog
                    Sync.saveCachedCatalog(cached_cat, merged_prog)
                    upload_progress = st.progress
                end
            end
            if upload_progress then
                Sync.uploadDeviceProgress(upload_progress)
            end
            if cloud_ok then
                Sync.uploadDeviceAnnotations()
                Sync.uploadDeviceBookInfo()
                XRay.upload(xray_book_id, xray_job)
            end
            if kosync_ok and moved then
                KOSync.pushProgress(filepath, props, local_prog, function(ok_push)
                    kosync_pushed = ok_push
                end)
            end
            if cfg.sync_stats and cloud_ok and not sleeping then
                -- Opening the book checked the catalog already.
                Sync.syncStats(nil, xray_book_id and (Sync.loadCachedCatalog()) or nil)
            end
            return { kosync_pushed = kosync_pushed }
        end, function(ok_bg, res)
            if sleeping and ok_bg and type(res) == "table" and res.kosync_pushed then
                self._synced_position = position_key
            end
            local notice = Sync.consumeStatsNotice()
            if notice then Widgets.showToast(notice, 4) end
        end, {
            priority = "interactive_bg",
            task = "close_sync",
            dedupe_key = "nimbus:close_sync:" .. tostring(pmd5_hint or filepath),
        })
    end
    if sleeping then start() else UIManager:scheduleIn(0.2, Accounts.bind(start)) end
end

function Nimbus:isForeground()
    return UILibrary.isOpen ~= nil and UILibrary.isOpen() == true
end

function Nimbus:reclaimCaches(level)
    local is_fg = self:isForeground()
    if level == "critical" or not is_fg then
        local ok_sc, Scanner = pcall(require, "nimbus_scanner")
        if ok_sc and Scanner then Scanner._mem_cache = nil end
        local ok_cov, Covers = pcall(require, "nimbus_covers")
        if ok_cov and Covers and Covers.clearMemoryCache then
            Covers.clearMemoryCache()
        end
    end
    if level == "critical" and not is_fg then
        local ok_cov, Covers = pcall(require, "nimbus_covers")
        if ok_cov and Covers and Covers.clearFetchQueue then
            Covers.clearFetchQueue()
        end
    end
end

function Nimbus:onMemoryReclaim(level)
    self:reclaimCaches(level)
    return false
end

function Nimbus:onSuspend()
    local cfg = Settings.load()
    if cfg.auto_sync_close and self.ui and self.ui.document then
        Logger.debug("onSuspend: sending what was read")
        self:forEachBookAccount(function(plugin, secondary)
            return plugin:closingBook(secondary, true)
        end)
    end
end

-- A book left open must still pick up what was read elsewhere meanwhile.
function Nimbus:syncAfterWake(read_at)
    if self.ui and self.ui.document and Settings.load().auto_sync_open then
        self:syncCurrentBook(false, true, read_at)
    end
end

function Nimbus:onResume()
    local read_at = self.ui and self.ui.document and self:stampPosition()
    UIManager:scheduleIn(1, function()
        self:syncAfterWake(read_at)
    end)
end

function Nimbus:onNetworkConnected()
    self:syncAfterWake()
    Logger.debug("onNetworkConnected: flushing offline queue")
    Sync.runInBackground(function()
        local function flush()
            Sync.flushQueue()
            if Cloud.isConfigured() then
                Sync.uploadDeviceAnnotations()
                Sync.uploadDeviceBookInfo()
            end
        end
        if Accounts.count() == 0 then return flush() end
        for _, account in ipairs(Accounts.list()) do
            Accounts.with(account.id, flush)
        end
    end, nil, {
        priority = "idle_bg",
        task = "flush_queue",
        dedupe_key = "nimbus:flush_queue",
    })
end

return Nimbus
