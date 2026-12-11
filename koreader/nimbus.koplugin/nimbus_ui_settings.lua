--[[--
nimbus_ui_settings.lua
Storefront/Libbee/Beeline card-styled Cloud Storage, Library, & Reading Sync Settings
organized into compact submenus, plus QR OAuth, WebDAV, and CrossPoint/Sink/KOSync setup.
--]]

local Blitbuffer = require("ffi/blitbuffer")
local CenterContainer = require("ui/widget/container/centercontainer")
local Font = require("ui/font")
local FrameContainer = require("ui/widget/container/framecontainer")
local Geom = require("ui/geometry")
local NetworkMgr = require("ui/network/manager")
local TextBoxWidget = require("ui/widget/textboxwidget")
local TextWidget = require("ui/widget/textwidget")
local UIManager = require("ui/uimanager")
local VerticalGroup = require("ui/widget/verticalgroup")
local VerticalSpan = require("ui/widget/verticalspan")
local ok_qr, QRWidget = pcall(require, "ui/widget/qrwidget")
if not ok_qr or not QRWidget then
    QRWidget = nil
end
local ok_loc, Localization = pcall(require, "localization_nimbus")
local _ = (ok_loc and Localization and Localization.getHelper) and Localization:getHelper() or require("gettext")

local Constants = require("nimbus_constants")
local Sync = require("nimbus_sync")
local Settings = require("nimbus_settings")
local Cloud = require("nimbus_cloud")
local OAuth = require("nimbus_cloud_oauth")
local KOSync = require("nimbus_kosync")
local Widgets = require("nimbus_ui_widgets")
local theme = require("nimbus_theme")

local UISettings = {}
local sc = theme.sc

local function refreshMenuState(refresh_cb, touch_menu)
    if touch_menu and touch_menu.updateItems then
        touch_menu:updateItems()
    end
    if type(refresh_cb) == "function" then
        refresh_cb()
    end
end

local function rightChevron(text, bold_black, max_w)
    return TextWidget:new{
        text = text .. " ›",
        face = Font:getFace("cfont", 14),
        bold = bold_black,
        fgcolor = bold_black and Blitbuffer.COLOR_BLACK or theme.color_label_dim,
        max_width = max_w,
    }
end

--- Edits the WebDAV details kept under `slot`.
function UISettings.showWebDAVInputDialog(slot, on_saved, on_cancel)
    local creds = {}
    for k, v in pairs(Cloud.loadCredentials(slot)) do creds[k] = v end
    local function cancel()
        if on_cancel then UIManager:nextTick(on_cancel) end
    end
    Widgets.showInputDialog{
        title = _("WebDAV Server Settings"),
        on_cancel = cancel,
        fields = {
            { label = _("Server URL"), text = creds.url or "", hint = "https://cloud.example.com/remote.php/dav/files/user" },
            { label = _("Username"), text = creds.username or "", hint = _("Username") },
            { label = _("Password or App Token"), text = creds.password or "", hint = _("Password"), text_type = "password" },
        },
        buttons = {
            {
                text = _("Cancel"),
                callback = cancel,
            },
            {
                text = _("Test"),
                keep_open = true,
                callback = function(_dlg, all_v)
                    local driver = Cloud.getDriver(Constants.CLOUD_PROVIDERS.WEBDAV)
                    local test_creds = { url = all_v[1], username = all_v[2], password = all_v[3] }
                    Widgets.showToast(_("Testing WebDAV connection..."), 10)
                    UIManager:nextTick(function()
                        driver.testConnection(test_creds, function(ok, msg)
                            Widgets.showToast(
                                ok and string.format(_("Connected: %s"), tostring(msg))
                                    or string.format(_("Connection failed: %s"), tostring(msg)),
                                4
                            )
                        end)
                    end)
                end,
            },
            {
                text = _("Save"),
                is_primary = true,
                callback = function(_dlg, all_v)
                    creds.url = all_v[1]
                    creds.username = all_v[2]
                    creds.password = all_v[3]
                    Cloud.saveCredentials(slot, creds)
                    Widgets.showToast(_("WebDAV settings saved."), 2)
                    if on_saved then UIManager:nextTick(on_saved) end
                end,
            },
        },
    }
end

--- Device-code sign-in. The tokens are saved under `slot`; nothing else changes.
function UISettings.signIn(slot, on_success, on_cancel)
    local provider = Cloud.parseProvider(slot)
    local prov_label = Cloud.getProviderLabel(provider)
    local function cancelled()
        if on_cancel then UIManager:nextTick(on_cancel) end
    end

    NetworkMgr:runWhenOnline(function()
        Widgets.showToast(string.format(_("Contacting %s..."), prov_label), 10)

        OAuth.requestDeviceCode(slot, {}, function(ok, info)
            Widgets.closeToast()

            if not ok or not info then
                Widgets.showConfirmDialog{
                    title = string.format(_("Connect %s"), prov_label),
                    text = string.format(_("Failed to start %s authorization:\n%s"), prov_label, tostring(info)),
                    ok_text = _("Retry"),
                    cancel_text = _("Cancel"),
                    ok_callback = function()
                        UISettings.signIn(slot, on_success, on_cancel)
                    end,
                    cancel_callback = function()
                        cancelled()
                    end,
                }
                return
            end

            local flow_active = true
            local close_auth_card = nil
            local function closeAuth()
                flow_active = false
                if close_auth_card then
                    local fn = close_auth_card
                    close_auth_card = nil
                    fn()
                end
            end

            local disp_url = info.verification_url
                or (provider == Constants.CLOUD_PROVIDERS.ONEDRIVE and "https://www.microsoft.com/link"
                    or (provider == Constants.CLOUD_PROVIDERS.DROPBOX and (Constants.OAUTH_DEFAULT_RELAY_URL .. "/link")
                        or "https://www.google.com/device"))

            local qr_target_url = info.verification_uri_complete or info.verification_url or disp_url
            if provider == Constants.CLOUD_PROVIDERS.DROPBOX and info.user_code and info.user_code ~= "" then
                qr_target_url = disp_url .. "?session=" .. info.user_code
            end

            local _ov, closeFn = Widgets.showCardDialog{
                title = string.format(_("Connect %s"), prov_label),
                on_close = function()
                    flow_active = false
                    cancelled()
                end,
                body_widget = function(inner_w)
                    local content_items = { align = "center" }
                    if QRWidget then
                        local qr_size = math.min(sc(150), math.floor(inner_w * 0.45))
                        local ok_gen, qr_img = pcall(function()
                            return QRWidget:new{
                                text = qr_target_url,
                                width = qr_size,
                                height = qr_size,
                            }
                        end)
                        if ok_gen and qr_img then
                            table.insert(content_items, CenterContainer:new{
                                dimen = Geom:new{ w = inner_w, h = qr_size + sc(12) },
                                FrameContainer:new{
                                    background = Blitbuffer.COLOR_WHITE,
                                    padding = sc(6),
                                    bordersize = sc(1),
                                    color = Blitbuffer.COLOR_BLACK,
                                    qr_img,
                                },
                            })
                            table.insert(content_items, VerticalSpan:new{ width = sc(6) })
                        end
                    end

                    table.insert(content_items, TextBoxWidget:new{
                        text = _("On your phone or computer, open:"),
                        face = Font:getFace("cfont", 16),
                        alignment = "center",
                        width = inner_w,
                    })
                    table.insert(content_items, VerticalSpan:new{ width = sc(4) })
                    table.insert(content_items, TextBoxWidget:new{
                        text = disp_url,
                        face = Font:getFace("cfont", 17),
                        bold = true,
                        alignment = "center",
                        width = inner_w,
                    })
                    table.insert(content_items, VerticalSpan:new{ width = sc(8) })
                    table.insert(content_items, TextBoxWidget:new{
                        text = _("And enter this code:"),
                        face = Font:getFace("cfont", 16),
                        alignment = "center",
                        width = inner_w,
                    })
                    table.insert(content_items, VerticalSpan:new{ width = sc(6) })
                    table.insert(content_items, FrameContainer:new{
                        bordersize = sc(2),
                        color = Blitbuffer.COLOR_BLACK,
                        radius = sc(4),
                        padding_top = sc(6),
                        padding_bottom = sc(6),
                        padding_left = sc(20),
                        padding_right = sc(20),
                        background = Blitbuffer.COLOR_WHITE,
                        TextWidget:new{
                            text = info.user_code or "",
                            face = Font:getFace("tfont", 28),
                            bold = true,
                        },
                    })
                    table.insert(content_items, VerticalSpan:new{ width = sc(10) })
                    table.insert(content_items, TextBoxWidget:new{
                        text = _("Waiting for authorization..."),
                        face = Font:getFace("cfont", 15),
                        fgcolor = theme.color_label_dim,
                        alignment = "center",
                        width = inner_w,
                    })
                    return VerticalGroup:new(content_items)
                end,
                buttons = {
                    {
                        text = _("Cancel"),
                        callback = function()
                            flow_active = false
                            cancelled()
                        end,
                    },
                },
            }
            close_auth_card = closeFn

            local poll_interval = math.max(3, info.interval or 5)
            local consecutive_errors = 0
            local MAX_CONSECUTIVE_ERRORS = 5

            local function pollStep()
                if not flow_active then return end
                OAuth.pollToken(slot, info.device_code, {}, function(poll_ok, token_data, raw_res)
                    if not flow_active then return end

                    if poll_ok and token_data and token_data.access_token then
                        closeAuth()
                        OAuth.saveTokens(slot, token_data)
                        if on_success then UIManager:nextTick(on_success) end
                        return
                    end

                    if token_data == "authorization_pending" then
                        consecutive_errors = 0
                        UIManager:scheduleIn(poll_interval, pollStep)
                    elseif token_data == "slow_down" then
                        consecutive_errors = 0
                        poll_interval = poll_interval + 5
                        UIManager:scheduleIn(poll_interval, pollStep)
                    elseif token_data == "access_denied" then
                        closeAuth()
                        Widgets.showToast(string.format(_("%s authorization was denied."), prov_label), 4)
                        cancelled()
                    elseif token_data == "expired_token" then
                        closeAuth()
                        Widgets.showToast(_("Authorization code expired. Please try again."), 4)
                        cancelled()
                    elseif token_data == "invalid_request" or token_data == "invalid_client"
                        or token_data == "unauthorized_client" or token_data == "server_error"
                        or token_data == "relay_error" then
                        closeAuth()
                        local detail = (raw_res and (raw_res.error_description or raw_res.error)) or token_data
                        Widgets.showToast(string.format(_("%s authentication error: %s"), prov_label, tostring(detail)), 5)
                        cancelled()
                    else
                        consecutive_errors = consecutive_errors + 1
                        if consecutive_errors >= MAX_CONSECUTIVE_ERRORS then
                            closeAuth()
                            local detail = (raw_res and (raw_res.error_description or raw_res.error))
                                or token_data or _("Connection timed out")
                            Widgets.showToast(string.format(_("%s authorization failed: %s"), prov_label, tostring(detail)), 5)
                            cancelled()
                        else
                            UIManager:scheduleIn(poll_interval, pollStep)
                        end
                    end
                end)
            end

            UIManager:scheduleIn(poll_interval, pollStep)
        end)
    end, function()
        cancelled()
    end)
end

--- Native KOReader submenu items for Sync preferences.
function UISettings.getSyncSettingsSubmenu(refresh_cb)
    return {
        {
            text = _("Use Nimbus as Library"),
            keep_menu_open = true,
            checked_func = function() return Settings.load().use_as_home_screen == true end,
            callback = function(touch_menu)
                local c = Settings.load()
                c.use_as_home_screen = not (c.use_as_home_screen == true)
                Settings.save(c)
                refreshMenuState(refresh_cb, touch_menu)
            end,
        },
        {
            text = _("Sync on Book Open/Close"),
            keep_menu_open = true,
            checked_func = function() return Settings.load().auto_sync_open end,
            callback = function(touch_menu)
                local c = Settings.load()
                c.auto_sync_open = not c.auto_sync_open
                c.auto_sync_close = c.auto_sync_open
                Settings.save(c)
                refreshMenuState(refresh_cb, touch_menu)
            end,
        },
    }
end

--- Changes an account's Nimbus folder.
function UISettings.editFolder(account_id, on_done)
    local Accounts = require("nimbus_accounts")
    local account = Accounts.get(account_id)
    local reopen = function() if on_done then UIManager:nextTick(on_done) end end
    if not account then return reopen() end
    local current = account.remote_root or Constants.DEFAULT_REMOTE_ROOT
    Widgets.showInputDialog{
        title = _("Nimbus Folder"),
        description = _("Where Nimbus keeps its own books and data. To bring in books you already have, use Import Books from Your Cloud instead."),
        input = current,
        on_cancel = reopen,
        on_submit = function(v)
            local next_root = tostring(v or ""):gsub("\\", "/"):gsub("^/+", ""):gsub("/+$", ""):gsub("^%s+", ""):gsub("%s+$", "")
            if next_root == "" or next_root == current then
                return reopen()
            end
            local other = Accounts.find(account.identity_key, next_root)
            if other and other.id ~= account_id then
                Widgets.showToast(string.format(_("%s already uses this account and folder. Choose another folder."), other.name), 4)
                return reopen()
            end
            local function useIt()
                Accounts.update(account_id, { remote_root = next_root })
                reopen()
            end
            -- Nimbus adds its own files there, which does not belong in a Calibre library.
            local UIImport = require("nimbus_ui_import")
            Widgets.showToast(_("Checking folder..."), 30)
            UIManager:scheduleIn(0.1, function()
                local is_library = Accounts.with(account_id, UIImport.looksLikeLibrary, next_root)
                Widgets.closeToast()
                if not is_library then return useIt() end
                Widgets.showCardDialog{
                    title = _("Calibre Library?"),
                    body_text = _("This looks like a Calibre library. Nimbus would add its own files to it. To bring these books into Nimbus, import them instead."),
                    on_close = reopen,
                    buttons = {
                        { text = _("Use anyway"), callback = useIt },
                        { text = _("Import these books"), is_primary = true, callback = function()
                            if account_id ~= Accounts.activeId() then Accounts.activate(account_id) end
                            UIImport.importFolder(next_root, reopen)
                        end },
                    },
                }
            end)
        end,
    }
end

--- Shows the compact submenu-organized Storefront/Libbee/Beeline Settings dialog.
function UISettings.showSettingsDialog(on_finish_cb)
    local Scanner = require("nimbus_scanner")

    local openRootDialog

    local function showAccounts()
        local back = function() UIManager:nextTick(openRootDialog) end
        local extra = {}
        if require("nimbus_accounts").count() > 0 then
            extra[1] = {
                label = _("Import Books from Your Cloud"),
                fn = function(reopen) require("nimbus_ui_import").show(reopen) end,
            }
        end
        require("nimbus_ui_accounts").showSwitcher(back, extra)
    end

    local function showLibraryHomeMenu()
        local cfg = Settings.load()
        local dirs = Scanner.getEffectiveBooksDirs()
        local book_dir_label = dirs[1] or cfg.download_dir or ""
        if #book_dir_label > 24 then book_dir_label = "..." .. book_dir_label:sub(-21) end
        local reopen = function() UIManager:nextTick(showLibraryHomeMenu) end

        Widgets.showCardDialog{
            title = _("Library"),
            on_close = function() UIManager:nextTick(openRootDialog) end,
            body_widget = function(inner_w, closeDlg)
                local vg = VerticalGroup:new{ align = "left" }
                table.insert(vg, Widgets.createCheckboxRow(
                    _("Use Nimbus as Library"),
                    _("Show Nimbus library instead of KOReader's file list"),
                    cfg.use_as_home_screen == true,
                    inner_w,
                    function()
                        closeDlg()
                        cfg.use_as_home_screen = not (cfg.use_as_home_screen == true)
                        Settings.save(cfg)
                        reopen()
                    end
                ))
                table.insert(vg, Widgets.createCheckboxRow(
                    _("Match Cloud Folders"),
                    _("Offer to move books into their cloud library folders"),
                    cfg.match_cloud_folders,
                    inner_w,
                    function()
                        closeDlg()
                        cfg.match_cloud_folders = not cfg.match_cloud_folders
                        -- Switching it on again offers the books turned down before.
                        if cfg.match_cloud_folders then require("nimbus_organizer").forgetDeclined() end
                        Settings.save(cfg)
                        reopen()
                    end
                ))
                if cfg.match_cloud_folders then
                    table.insert(vg, Widgets.createCheckboxRow(
                        _("Move Without Asking"),
                        _("Move books after a sync without asking first"),
                        cfg.match_cloud_folders_auto,
                        inner_w,
                        function()
                            closeDlg()
                            cfg.match_cloud_folders_auto = not cfg.match_cloud_folders_auto
                            Settings.save(cfg)
                            reopen()
                        end
                    ))
                end
                table.insert(vg, Widgets.createSettingRow(_("Book Folder"),
                    rightChevron(book_dir_label, false), inner_w, function()
                        closeDlg()
                        local FolderPicker = require("nimbus_folder_picker")
                        FolderPicker.show{
                            title = _("Select Book Folder"),
                            initial_path = dirs[1] or cfg.download_dir,
                            on_cancel = reopen,
                            on_select = function(selected_path)
                                if selected_path and selected_path ~= "" then
                                    cfg.custom_books_dirs = { selected_path }
                                    cfg.download_dir = selected_path
                                    Settings.save(cfg)
                                end
                                reopen()
                            end,
                        }
                    end))
                return vg
            end,
            buttons = {
                { text = _("Back"), callback = function() UIManager:nextTick(openRootDialog) end },
                { text = _("Done"), is_primary = true, callback = function()
                    if on_finish_cb then UIManager:nextTick(on_finish_cb) end
                end },
            },
        }
    end

    local showReadingSyncMenu

    local function showKOSyncMenu()
        local cfg = Settings.load()
        local reopen = function() UIManager:nextTick(showKOSyncMenu) end
        local srv_label = tostring(cfg.kosync_server or "")
        if #srv_label > 24 then srv_label = "..." .. srv_label:sub(-21) end

        Widgets.showCardDialog{
            title = _("CrossPoint / Sink / KOSync"),
            on_close = function() UIManager:nextTick(showReadingSyncMenu) end,
            body_widget = function(inner_w, closeDlg)
                local vg = VerticalGroup:new{ align = "left" }
                table.insert(vg, Widgets.createCheckboxRow(
                    _("Enable CrossPoint/KOSync Bridge"),
                    _("Sync reading progress with CrossPoint, Readest, & Sink Worker"),
                    cfg.kosync_enabled == true,
                    inner_w,
                    function()
                        closeDlg()
                        cfg.kosync_enabled = not (cfg.kosync_enabled == true)
                        cfg.kosync_user_configured = true
                        Settings.save(cfg)
                        reopen()
                    end
                ))
                table.insert(vg, Widgets.createSettingRow(_("Server URL"),
                    rightChevron(srv_label ~= "" and srv_label or _("Set"), false), inner_w, function()
                        closeDlg()
                        Widgets.showInputDialog{
                            title = _("Sink / KOSync Server URL"),
                            description = _("Cloudflare Worker URL or KOSync server:"),
                            input = cfg.kosync_server or "https://sync.koreader.rocks",
                            on_cancel = reopen,
                            on_submit = function(v)
                                if v and v ~= "" then
                                    cfg.kosync_server = v:gsub("/+$", "")
                                    cfg.kosync_user_configured = true
                                    Settings.save(cfg)
                                end
                                reopen()
                            end,
                        }
                    end))
                table.insert(vg, Widgets.createSettingRow(_("Username"),
                    rightChevron(cfg.kosync_username ~= "" and cfg.kosync_username or _("Set"), false), inner_w, function()
                        closeDlg()
                        Widgets.showInputDialog{
                            title = _("KOSync Username"),
                            input = cfg.kosync_username or "",
                            on_cancel = reopen,
                            on_submit = function(v)
                                cfg.kosync_username = v or ""
                                cfg.kosync_user_configured = true
                                Settings.save(cfg)
                                reopen()
                            end,
                        }
                    end))
                table.insert(vg, Widgets.createSettingRow(_("Password"),
                    rightChevron(cfg.kosync_userkey ~= "" and "••••••" or _("Set"), false), inner_w, function()
                        closeDlg()
                        Widgets.showInputDialog{
                            title = _("KOSync Password"),
                            description = _("Stored locally as MD5 key (compatible with Sink/CrossPoint):"),
                            input = "",
                            text_type = "password",
                            on_cancel = reopen,
                            on_submit = function(v)
                                if v and v ~= "" then
                                    cfg.kosync_userkey = KOSync.hashPassword(v)
                                    cfg.kosync_user_configured = true
                                    Settings.save(cfg)
                                end
                                reopen()
                            end,
                        }
                    end))
                local method_label = (cfg.kosync_checksum_method == "binary") and _("Binary") or _("Filename")
                table.insert(vg, Widgets.createSettingRow(_("Book Matching"),
                    rightChevron(method_label, false), inner_w, function()
                        closeDlg()
                        cfg.kosync_checksum_method = (cfg.kosync_checksum_method == "binary") and "filename" or "binary"
                        Settings.save(cfg)
                        reopen()
                    end))
                table.insert(vg, Widgets.createSettingRow(_("Test Connection"),
                    rightChevron(_("Run"), false), inner_w, function()
                        Widgets.showToast(_("Testing KOSync connection..."), 10)
                        UIManager:nextTick(function()
                            KOSync.testConnection(cfg.kosync_server, cfg.kosync_username, cfg.kosync_userkey, function(ok, msg)
                                Widgets.showToast(
                                    ok and string.format(_("KOSync connected (%s)"), tostring(msg))
                                        or string.format(_("KOSync failed: %s"), tostring(msg)),
                                    4
                                )
                            end)
                        end)
                    end))
                local detected = Settings.detectSyncPlugins()
                if #detected > 0 then
                    table.insert(vg, VerticalSpan:new{ width = sc(6) })
                    table.insert(vg, Widgets.createSectionHeader(_("Detected Sync Plugins"), inner_w))
                    for _i, prof in ipairs(detected) do
                        local is_sel = (cfg.kosync_source == prof.id) or (cfg.kosync_username == prof.username and cfg.kosync_server == prof.server)
                        table.insert(vg, Widgets.createRadioRow(
                            prof.label,
                            prof.username .. " · " .. prof.server,
                            is_sel,
                            inner_w,
                            function()
                                closeDlg()
                                Settings.applySyncPluginProfile(cfg, prof)
                                cfg.kosync_user_configured = true
                                Settings.save(cfg)
                                reopen()
                                UIManager:nextTick(function()
                                    Widgets.showToast(string.format(_("Imported %s settings!"), prof.label), 2.5)
                                end)
                            end
                        ))
                    end
                end
                return vg
            end,
            buttons = {
                { text = _("Back"), callback = function() UIManager:nextTick(showReadingSyncMenu) end },
                { text = _("Done"), is_primary = true, callback = function()
                    if on_finish_cb then UIManager:nextTick(on_finish_cb) end
                end },
            },
        }
    end

    showReadingSyncMenu = function()
        local cfg = Settings.load()
        local reopen = function() UIManager:nextTick(showReadingSyncMenu) end
        local ko_status = KOSync.isConfigured(cfg) and _("On") or _("Off")

        Widgets.showCardDialog{
            title = _("Reading Sync"),
            on_close = function() UIManager:nextTick(openRootDialog) end,
            body_widget = function(inner_w, closeDlg)
                local vg = VerticalGroup:new{ align = "left" }
                table.insert(vg, Widgets.createCheckboxRow(
                    _("Sync on Book Open/Close"),
                    _("Pull/push progress automatically when opening or closing a book"),
                    cfg.auto_sync_open,
                    inner_w,
                    function()
                        closeDlg()
                        cfg.auto_sync_open = not cfg.auto_sync_open
                        cfg.auto_sync_close = cfg.auto_sync_open
                        Settings.save(cfg)
                        reopen()
                    end
                ))
                table.insert(vg, Widgets.createCheckboxRow(
                    _("Sync Highlights & Notes"),
                    _("Merge bookmarks, highlights, and notes across devices"),
                    cfg.sync_highlights,
                    inner_w,
                    function()
                        closeDlg()
                        cfg.sync_highlights = not cfg.sync_highlights
                        Settings.save(cfg)
                        reopen()
                    end
                ))
                table.insert(vg, Widgets.createCheckboxRow(
                    _("Sync Ratings & Covers"),
                    _("Share ratings, reviews, covers and book edits"),
                    cfg.sync_book_info,
                    inner_w,
                    function()
                        closeDlg()
                        cfg.sync_book_info = not cfg.sync_book_info
                        Settings.save(cfg)
                        reopen()
                    end
                ))
                table.insert(vg, Widgets.createCheckboxRow(
                    _("Sync Reading Statistics"),
                    _("Send reading time and session history to your cloud library"),
                    cfg.sync_stats,
                    inner_w,
                    function()
                        closeDlg()
                        cfg.sync_stats = not cfg.sync_stats
                        Settings.save(cfg)
                        reopen()
                    end
                ))
                if cfg.sync_stats then
                    table.insert(vg, Widgets.createCheckboxRow(
                        _("Add Reading From Other Devices"),
                        _("Include it in KOReader's own reading statistics"),
                        cfg.import_remote_stats,
                        inner_w,
                        function()
                            closeDlg()
                            cfg.import_remote_stats = not cfg.import_remote_stats
                            Settings.save(cfg)
                            reopen()
                        end
                    ))
                end
                table.insert(vg, VerticalSpan:new{ width = sc(4) })
                table.insert(vg, Widgets.createSettingRow(
                    _("CrossPoint / Sink / KOSync"),
                    rightChevron(ko_status, ko_status == _("On")),
                    inner_w,
                    function()
                        closeDlg()
                        showKOSyncMenu()
                    end
                ))
                return vg
            end,
            buttons = {
                { text = _("Back"), callback = function() UIManager:nextTick(openRootDialog) end },
                { text = _("Done"), is_primary = true, callback = function()
                    if on_finish_cb then UIManager:nextTick(on_finish_cb) end
                end },
            },
        }
    end

    openRootDialog = function()
        local cfg = Settings.load()
        local cur_p = cfg.provider or Constants.CLOUD_PROVIDERS.NONE
        local Accounts = require("nimbus_accounts")
        local current = Accounts.get(Accounts.activeId())
        local cloud_summary = Cloud.isConfigured(cur_p)
            and (current and current.name or Cloud.getProviderShortLabel(cur_p))
            or _("Not Connected")
        local home_summary = cfg.use_as_home_screen and _("Nimbus Library") or _("File Browser")
        local sync_summary = (cfg.auto_sync_open and _("Auto") or _("Manual"))
            .. (KOSync.isConfigured(cfg) and " + KOSync" or "")

        Widgets.showCardDialog{
            title = _("Nimbus Settings"),
            on_close = on_finish_cb,
            body_widget = function(inner_w, closeDlg)
                local vg = VerticalGroup:new{ align = "left" }

                table.insert(vg, Widgets.createSectionHeader(_("Configuration"), inner_w))
                table.insert(vg, VerticalSpan:new{ width = sc(4) })
                table.insert(vg, Widgets.createMenuList({
                    Widgets.createMenuRow(_("Accounts"),
                        rightChevron(cloud_summary, Cloud.isConfigured(cur_p), math.floor(inner_w * 0.56)), inner_w, function()
                            closeDlg()
                            showAccounts()
                        end),
                    Widgets.createMenuRow(_("Library"),
                        rightChevron(home_summary, false), inner_w, function()
                            closeDlg()
                            showLibraryHomeMenu()
                        end),
                    Widgets.createMenuRow(_("Reading Sync"),
                        rightChevron(sync_summary, false), inner_w, function()
                            closeDlg()
                            showReadingSyncMenu()
                        end),
                }, inner_w))

                table.insert(vg, VerticalSpan:new{ width = sc(8) })
                table.insert(vg, Widgets.createSectionHeader(_("Device & About"), inner_w))
                table.insert(vg, VerticalSpan:new{ width = sc(4) })
                table.insert(vg, Widgets.createMenuList({
                    Widgets.createMenuRow(_("Device ID"),
                        TextWidget:new{ text = tostring(cfg.device_id or ""), face = Font:getFace("cfont", 14), fgcolor = theme.color_label_dim }, inner_w),
                    Widgets.createMenuRow(_("Version"),
                        TextWidget:new{ text = "v" .. Constants.VERSION, face = Font:getFace("cfont", 14), fgcolor = theme.color_label_dim }, inner_w),
                }, inner_w))

                return vg
            end,
            buttons = {
                {
                    text = _("Close"),
                    is_primary = true,
                    callback = function()
                        if on_finish_cb then UIManager:nextTick(on_finish_cb) end
                    end,
                },
            },
        }
    end

    openRootDialog()
end

return UISettings
