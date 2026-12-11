--[[--
nimbus_ui_accounts.lua
Switching, adding and managing accounts.
--]]

local Font = require("ui/font")
local NetworkMgr = require("ui/network/manager")
local TextWidget = require("ui/widget/textwidget")
local UIManager = require("ui/uimanager")
local VerticalGroup = require("ui/widget/verticalgroup")
local ok_loc, Localization = pcall(require, "localization_nimbus")
local _ = (ok_loc and Localization and Localization.getHelper) and Localization:getHelper() or require("gettext")

local Constants = require("nimbus_constants")
local Logger = require("nimbus_logger")
local Settings = require("nimbus_settings")
local Accounts = require("nimbus_accounts")
local Cloud = require("nimbus_cloud")
local OAuth = require("nimbus_cloud_oauth")
local Widgets = require("nimbus_ui_widgets")
local NimbusProgress = require("nimbus_progress")
local theme = require("nimbus_theme")

local UIAccounts = {}

local function later(fn, ...)
    if not fn then return end
    local args = { ... }
    UIManager:nextTick(function() fn(unpack(args)) end)
end

local function chevron(text, max_w)
    return TextWidget:new{
        text = (text or "") .. " ›",
        face = Font:getFace("cfont", 14),
        fgcolor = theme.color_label_dim,
        max_width = max_w,
    }
end

--- "Google Drive · reader@example.com"
function UIAccounts.describe(acc)
    local parts = { Cloud.getProviderShortLabel(acc.provider) }
    if acc.identity_label and acc.identity_label ~= "" then
        table.insert(parts, acc.identity_label)
    end
    if acc.remote_root and acc.remote_root ~= Constants.DEFAULT_REMOTE_ROOT then
        table.insert(parts, "/" .. acc.remote_root)
    end
    return table.concat(parts, " · ")
end

--- A transfer reads the selected account at each step, so it has to finish first.
local function canSwitch()
    local job = NimbusProgress.getActiveJob()
    if not job then return true end
    Widgets.showToast(_("Wait for the current transfer to finish, or cancel it, then switch accounts."), 4)
    return false
end

function UIAccounts.switchTo(id)
    if id == Accounts.activeId() then return true end
    if not canSwitch() then return false end
    local acc = Accounts.get(id)
    if not Accounts.activate(id) then return false end
    Logger.action("Switched account")
    Widgets.showToast(string.format(_("Switched to %s"), acc.name), 2)
    return true
end

--- The list of accounts. extra_rows are { label, fn(reopen) } shown under them.
function UIAccounts.showSwitcher(on_done, extra_rows)
    pcall(Accounts.ensure)
    if Accounts.count() == 0 then return UIAccounts.showAdd(on_done) end
    local function reopen()
        later(UIAccounts.showSwitcher, on_done, extra_rows)
    end
    Widgets.showCardDialog{
        title = _("Accounts"),
        on_close = function() later(on_done) end,
        body_widget = function(inner_w, closeDlg)
            local vg = VerticalGroup:new{ align = "left" }
            for _i, acc in ipairs(Accounts.list()) do
                table.insert(vg, Widgets.createAccountRow(acc.name, UIAccounts.describe(acc),
                    acc.id == Accounts.activeId(), inner_w, function()
                        closeDlg()
                        UIAccounts.switchTo(acc.id)
                        later(on_done)
                    end, function()
                        closeDlg()
                        later(UIAccounts.showManage, acc.id, reopen)
                    end))
            end
            for _i, extra in ipairs(extra_rows or {}) do
                table.insert(vg, Widgets.createSettingRow(extra.label, chevron(""), inner_w, function()
                    closeDlg()
                    extra.fn(reopen)
                end))
            end
            return vg
        end,
        buttons = {
            { text = _("Add account"), callback = function() later(UIAccounts.showAdd, on_done) end },
            { text = _("Done"), is_primary = true, callback = function() later(on_done) end },
        },
    }
end

--- Picks which existing sign-in to use for another folder.
local function pickSignIn(on_pick, on_cancel)
    Widgets.showCardDialog{
        title = _("Which sign-in?"),
        on_close = function() later(on_cancel) end,
        body_widget = function(inner_w, closeDlg)
            local vg = VerticalGroup:new{ align = "left" }
            for _i, acc in ipairs(Accounts.list()) do
                table.insert(vg, Widgets.createSettingRow(acc.name, chevron(""), inner_w, function()
                    closeDlg()
                    on_pick(acc)
                end))
            end
            return vg
        end,
        buttons = { { text = _("Cancel"), callback = function() later(on_cancel) end } },
    }
end

--- Saves the account's name in its cloud folder, so other devices can suggest it.
local function publishName(id)
    local Sync = require("nimbus_sync")
    Accounts.with(id, function()
        Sync.runInBackground(function()
            Cloud.writeLibraryName(Accounts.current().name)
        end, nil, { priority = "idle_bg", task = "library_name", dedupe_key = "nimbus:library_name" })
    end)
end

local function testAccount(acc)
    Widgets.showToast(string.format(_("Testing %s connection..."), acc.name), 10)
    UIManager:nextTick(function()
        Accounts.with(acc.id, Cloud.testConnection, function(ok, label, key)
            if ok and key and not acc.identity_key then
                Accounts.update(acc.id, { identity_key = key, identity_label = label })
            end
            Widgets.showToast(ok and string.format(_("Connected: %s"), tostring(label))
                or string.format(_("Connection failed: %s"), tostring(label)), 4)
        end)
    end)
end

--- Signs in on a temporary slot first, so a sign-in to the wrong account changes nothing.
local function signInAgain(acc, on_done)
    local UISettings = require("nimbus_ui_settings")
    local base = Cloud.parseProvider(acc.provider)
    local temp = Accounts.newSlot(base)
    local function finish(message)
        Cloud.clearCredentials(temp)
        Widgets.showToast(message, 4)
        later(on_done)
    end
    UISettings.signIn(temp, function()
        Cloud.identify(temp, function(ok, label, key)
            if not ok then
                return finish(string.format(_("Connection failed: %s"), tostring(label)))
            end
            if acc.identity_key and key and key ~= acc.identity_key then
                return finish(string.format(_("That is a different account (%s). Add it as a new account instead."), tostring(label)))
            end
            OAuth.saveTokens(acc.provider, OAuth.loadTokens(temp))
            Accounts.update(acc.id, { identity_key = key, identity_label = label })
            finish(string.format(_("Signed in to %s."), acc.name))
        end)
    end, function()
        Cloud.clearCredentials(temp)
        later(on_done)
    end)
end

local function confirmRemove(acc, on_done)
    local unsent = Accounts.with(acc.id, function() return #require("nimbus_sync").loadQueue() end)
    local text = string.format(
        _("Remove %s from this device? Your downloaded books and the files in the cloud stay."), acc.name)
    if unsent > 0 then
        text = text .. "\n\n" .. string.format(_("%d change(s) that have not been uploaded will be lost."), unsent)
    end
    Widgets.showConfirmDialog{
        title = _("Remove Account"),
        text = text,
        ok_text = _("Remove"),
        cancel_text = _("Cancel"),
        ok_callback = function()
            if not canSwitch() then return end
            local name = acc.name
            Accounts.remove(acc.id)
            Widgets.showToast(string.format(_("Removed %s."), name), 3)
            later(on_done, true)
        end,
        cancel_callback = function() later(on_done) end,
    }
end

function UIAccounts.showManage(id, on_done)
    local acc = Accounts.get(id)
    if not acc then return later(on_done) end
    local function reopen(removed)
        if removed then return later(on_done) end
        later(UIAccounts.showManage, id, on_done)
    end
    local base, is_backup = Cloud.parseProvider(acc.provider)

    Widgets.showCardDialog{
        title = acc.name,
        on_close = function() later(on_done) end,
        body_widget = function(inner_w, closeDlg)
            local vg = VerticalGroup:new{ align = "left" }
            local function row(label, value, fn)
                table.insert(vg, Widgets.createSettingRow(label, chevron(value, math.floor(inner_w * 0.56)), inner_w, fn))
            end
            row(_("Nickname"), acc.name, function()
                closeDlg()
                Widgets.showInputDialog{
                    title = _("Nickname"),
                    input = acc.name,
                    on_cancel = reopen,
                    on_submit = function(v)
                        local name = tostring(v or ""):gsub("^%s+", ""):gsub("%s+$", "")
                        if name ~= "" and name ~= acc.name then
                            Accounts.update(id, { name = name })
                            publishName(id)
                        end
                        reopen()
                    end,
                }
            end)
            row(_("Nimbus Folder"), acc.remote_root, function()
                if not canSwitch() then return end
                closeDlg()
                require("nimbus_ui_settings").editFolder(id, reopen)
            end)
            row(_("Test Connection"), _("Run"), function() testAccount(acc) end)
            if not is_backup and base == Constants.CLOUD_PROVIDERS.WEBDAV then
                row(_("Edit Server Settings"), "", function()
                    closeDlg()
                    require("nimbus_ui_settings").showWebDAVInputDialog(acc.provider, function()
                        -- The new details may point somewhere else, so look again.
                        Accounts.with(acc.id, require("nimbus_sync").clearCachedCatalog)
                        Cloud.identify(acc.provider, function(ok, label, key)
                            if ok then Accounts.update(acc.id, { identity_key = key, identity_label = label }) end
                            reopen()
                        end)
                    end, reopen)
                end)
            elseif not is_backup then
                row(_("Sign In Again"), "", function()
                    closeDlg()
                    signInAgain(acc, reopen)
                end)
            end
            row(_("Remove Account"), "", function()
                closeDlg()
                confirmRemove(acc, reopen)
            end)
            return vg
        end,
        buttons = {
            { text = _("Back"), is_primary = true, callback = function() later(on_done) end },
        },
    }
end

local function suggestName(provider)
    local label = Cloud.getProviderShortLabel(provider)
    local used = {}
    for _i, acc in ipairs(Accounts.list()) do used[acc.name] = true end
    local name, n = label, 1
    while used[name] do
        n = n + 1
        name = label .. " " .. n
    end
    return name
end

local function discard(slot)
    if not Accounts.slotInUse(slot) then Cloud.clearCredentials(slot) end
end

--- The last step: shows who signed in, and asks for a name and folder.
local function nameAccount(slot, identity_label, identity_key, root, on_done)
    Cloud.readLibraryName(slot, root, function(cloud_name)
        local function cancel()
            discard(slot)
            later(on_done)
        end
        Widgets.showInputDialog{
            title = _("Name This Account"),
            text = identity_label and string.format(_("Signed in as %s"), identity_label) or nil,
            on_cancel = cancel,
            fields = {
                {
                    label = _("Nickname (shown when you switch accounts)"),
                    text = cloud_name or suggestName(slot),
                    hint = _("e.g. Fiction or Work"),
                },
                { label = _("Nimbus Folder"), text = root, hint = Constants.DEFAULT_REMOTE_ROOT },
            },
            buttons = {
                { text = _("Cancel"), callback = cancel },
                {
                    text = _("Add"),
                    is_primary = true,
                    keep_open = true,
                    callback = function(_v1, values, close)
                        local name = tostring(values[1] or ""):gsub("^%s+", ""):gsub("%s+$", "")
                        local folder = tostring(values[2] or ""):gsub("\\", "/"):gsub("^[/%s]+", ""):gsub("[/%s]+$", "")
                        if folder == "" then folder = Constants.DEFAULT_REMOTE_ROOT end
                        if name == "" then name = suggestName(slot) end
                        local existing = Accounts.find(identity_key, folder)
                        if existing then
                            Widgets.showToast(string.format(
                                _("%s already uses this account and folder. Choose another folder."), existing.name), 4)
                            return
                        end
                        if close then close() end
                        local acc = Accounts.add({
                            name = name,
                            provider = slot,
                            remote_root = folder,
                            identity_key = identity_key,
                            identity_label = identity_label,
                        })
                        Cloud.pinCredentials(slot)
                        local cfg = Settings.load()
                        cfg.provider_user_selected = true
                        Settings.save(cfg)
                        Accounts.activate(acc.id)
                        publishName(acc.id)
                        Widgets.showToast(string.format(_("Added %s."), name), 3)
                        later(on_done)
                    end,
                },
            },
        }
    end)
end

--- Accounts from before this version don't know who they are signed in as, so ask now.
local function fillIdentities(slot)
    local base = Cloud.parseProvider(slot)
    for _i, acc in ipairs(Accounts.list()) do
        if not acc.identity_key and Cloud.parseProvider(acc.provider) == base then
            Cloud.identify(acc.provider, function(ok, label, key)
                if ok and key then
                    acc.identity_key, acc.identity_label = key, label
                    Accounts.save()
                end
            end)
        end
    end
end

local function checkSignIn(slot, on_done)
    Widgets.showToast(_("Checking account..."), 20)
    UIManager:scheduleIn(0.1, function()
        Cloud.identify(slot, function(ok, label, key)
            if not ok then
                Widgets.showToast(string.format(_("Connection failed: %s"), tostring(label)), 5)
                discard(slot)
                return later(on_done)
            end
            fillIdentities(slot)
            Widgets.closeToast()
            nameAccount(slot, label, key, Constants.DEFAULT_REMOTE_ROOT, on_done)
        end)
    end)
end

local function freeSlot(base)
    if Accounts.slotInUse(base) then return Accounts.newSlot(base) end
    return base
end

local function addProvider(base, on_done)
    if not canSwitch() then return later(on_done) end
    local UISettings = require("nimbus_ui_settings")
    local slot = freeSlot(base)
    -- Anything left on this slot belongs to a sign-in nobody uses any more.
    Cloud.clearCredentials(slot)
    local function cancel()
        discard(slot)
        later(on_done)
    end
    if base == Constants.CLOUD_PROVIDERS.WEBDAV then
        UISettings.showWebDAVInputDialog(slot, function() checkSignIn(slot, on_done) end, cancel)
    else
        UISettings.signIn(slot, function() checkSignIn(slot, on_done) end, cancel)
    end
end

local function addFromBackup(provider, on_done)
    if not canSwitch() then return later(on_done) end
    local slot = freeSlot("backup:" .. provider)
    Cloud.clearCredentials(slot)
    Cloud.pinCredentials(slot)
    NetworkMgr:runWhenOnline(function() checkSignIn(slot, on_done) end)
end

function UIAccounts.showAdd(on_done)
    pcall(Accounts.ensure)
    local backups = Settings.detectBackupPluginAccounts()
    Widgets.showCardDialog{
        title = _("Add Account"),
        on_close = function() later(on_done) end,
        body_widget = function(inner_w, closeDlg)
            local vg = VerticalGroup:new{ align = "left" }
            local function row(label, note, fn)
                table.insert(vg, Widgets.createSettingRow(label, chevron(note), inner_w, function()
                    closeDlg()
                    fn()
                end))
            end
            for _i, p in ipairs({ "gdrive", "onedrive", "dropbox", "webdav" }) do
                row(Cloud.getProviderShortLabel(p), "", function() addProvider(p, on_done) end)
            end
            for _i, p in ipairs(backups) do
                row(Cloud.getProviderShortLabel(p), _("Device Backup and Restore"), function()
                    addFromBackup(p, on_done)
                end)
            end
            if Accounts.count() > 0 then
                row(_("Another folder"), _("Same sign-in"), function()
                    pickSignIn(function(acc)
                        nameAccount(acc.provider, acc.identity_label, acc.identity_key,
                            Constants.DEFAULT_REMOTE_ROOT, on_done)
                    end, on_done)
                end)
            end
            if Accounts.count() > 0 then
                table.insert(vg, require("ui/widget/textboxwidget"):new{
                    text = _("To add a second account from the same provider, switch accounts on the sign-in page or use a private window."),
                    face = Font:getFace("cfont", 13),
                    fgcolor = theme.color_label_dim,
                    width = inner_w,
                })
            end
            return vg
        end,
        buttons = { { text = _("Cancel"), callback = function() later(on_done) end } },
    }
end

return UIAccounts
