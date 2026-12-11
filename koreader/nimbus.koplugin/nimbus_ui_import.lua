--[[--
nimbus_ui_import.lua
Import Books from Your Cloud: explains it, lets the user pick a cloud folder, shows how many books
and how much storage an import takes, then copies the books with a progress dialog. Also offers
the web app (link and QR code), which suits large libraries better.
--]]

local ok_loc, Localization = pcall(require, "localization_nimbus")
local _ = (ok_loc and Localization and Localization.getHelper) and Localization:getHelper() or require("gettext")
local Blitbuffer = require("ffi/blitbuffer")
local CenterContainer = require("ui/widget/container/centercontainer")
local Cloud = require("nimbus_cloud")
local Constants = require("nimbus_constants")
local Font = require("ui/font")
local FrameContainer = require("ui/widget/container/framecontainer")
local Geom = require("ui/geometry")
local HorizontalGroup = require("ui/widget/horizontalgroup")
local HorizontalSpan = require("ui/widget/horizontalspan")
local ImageWidget = require("ui/widget/imagewidget")
local LineWidget = require("ui/widget/linewidget")
local Import = require("nimbus_import")
local Logger = require("nimbus_logger")
local NimbusProgress = require("nimbus_progress")
local Settings = require("nimbus_settings")
local Sync = require("nimbus_sync")
local TextBoxWidget = require("ui/widget/textboxwidget")
local UIManager = require("ui/uimanager")
local VerticalGroup = require("ui/widget/verticalgroup")
local VerticalSpan = require("ui/widget/verticalspan")
local Widgets = require("nimbus_ui_widgets")
local theme = require("nimbus_theme")
local ok_qr, QRWidget = pcall(require, "ui/widget/qrwidget")
if not ok_qr then QRWidget = nil end

local UIImport = {}
local sc = theme.sc

-- Books imported per background run; between runs the import can be stopped.
local BATCH = 5

--- The web app's import screen. It carries no sign-in: the web app asks for one if needed.
function UIImport.url()
    return Constants.WEB_APP_URL .. "?import=1"
end

function UIImport.isSupported()
    return Cloud.canImport()
end

local function isProvider(name)
    return Cloud.parseProvider(Settings.load().provider) == name
end

local function problemText(problem)
    if problem == "overlaps_root" then
        return _("Choose a folder that does not hold, and is not inside, your Nimbus folder.")
    end
    if problem == "unsupported" then
        return _("Google Drive doesn't let Nimbus see books you added yourself. Upload them through Nimbus instead.")
    end
    return tostring(problem)
end

local function formatBytes(bytes)
    bytes = tonumber(bytes) or 0
    if bytes < 1024 * 1024 then return string.format("%d KB", math.max(1, math.floor(bytes / 1024 + 0.5))) end
    if bytes < 1024 * 1024 * 1024 then return string.format("%d MB", math.floor(bytes / 1048576 + 0.5)) end
    return string.format("%.1f GB", bytes / 1073741824)
end

local function addText(vg, text, inner_w, size, bold)
    table.insert(vg, TextBoxWidget:new{
        text = text,
        face = Font:getFace("cfont", size or 15),
        bold = bold,
        width = inner_w,
    })
    table.insert(vg, VerticalSpan:new{ width = sc(8) })
end

--- Shows the result of an import.
local function showResult(result, on_close)
    local lines = {}
    if result.canceled then
        table.insert(lines, string.format(_("Import stopped. %d book(s) imported."), result.imported))
    else
        table.insert(lines, string.format(_("Import finished. %d book(s) imported."), result.imported))
    end
    if result.already > 0 then
        table.insert(lines, string.format(_("%d book(s) were already in Nimbus and were skipped."), result.already))
    end
    if #result.failed > 0 then
        table.insert(lines, string.format(_("%d book(s) could not be imported:"), #result.failed))
        for i = 1, math.min(#result.failed, 5) do
            table.insert(lines, "• " .. tostring(result.failed[i].path):match("[^/]*$"))
        end
        if #result.failed > 5 then
            table.insert(lines, string.format(_("…and %d more"), #result.failed - 5))
        end
    end
    if result.canceled or #result.failed > 0 then
        table.insert(lines, _("Import the folder again to carry on."))
    end
    Widgets.showCardDialog{
        title = _("Import Books from Your Cloud"),
        body_text = table.concat(lines, "\n"),
        on_close = on_close,
        buttons = { { text = _("OK"), is_primary = true, callback = on_close } },
    }
end

--- Copies a plan's books in batches, with a progress dialog that can stop between batches.
local function runImport(plan, on_done)
    local total = #plan.books
    local result = { imported = 0, already = 0, failed = {}, canceled = false }
    local stop = false
    local dlg = NimbusProgress:new{
        title = _("Import Books from Your Cloud"),
        subtitle = string.format(_("Importing %d of %d..."), 0, total),
        detail = "/" .. plan.folder,
        progress = 0,
        cancel_text = _("Stop"),
        on_cancel = function() stop = true end,
    }
    dlg:show()

    local function finish()
        if not dlg.is_closed then dlg:close() end
        result.canceled = stop
        Logger.info(string.format("Import of /%s: %d imported, %d already in Nimbus, %d failed%s",
            plan.folder, result.imported, result.already, #result.failed, stop and " (stopped)" or ""))
        showResult(result, on_done)
    end

    local function nextBatch(first)
        if stop or first > total then return finish() end
        local last = math.min(total, first + BATCH - 1)
        dlg:setProgress(math.floor((first - 1) * 100 / total),
            string.format(_("Importing %d of %d..."), first, total),
            tostring(plan.books[first].path):match("[^/]*$"))
        Sync.runInBackground(function(report)
            return Import.importBatch(plan, first, last, function(i, fraction)
                if report then
                    report(math.floor((i - 1 + fraction) * 100 / total),
                        string.format(_("Importing %d of %d..."), i, total),
                        tostring(plan.books[i].path):match("[^/]*$"))
                end
            end)
        end, function(ok, res)
            if ok and type(res) == "table" then
                result.imported = result.imported + (res.imported or 0)
                result.already = result.already + (res.already or 0)
                for _i, f in ipairs(res.failed or {}) do table.insert(result.failed, f) end
            else
                for i = first, last do
                    table.insert(result.failed, { path = plan.books[i].path, error = tostring(res) })
                end
            end
            nextBatch(last + 1)
        end, {
            user_initiated = true,
            priority = "foreground",
            task = "import_books",
            lease_s = 600,
            on_progress = function(pct, sub, detail)
                if not dlg.is_closed then dlg:setProgress(pct, sub, detail) end
            end,
        })
    end
    nextBatch(1)
end

--- Shows what an import would bring in, and starts it on confirmation.
local function confirm(plan, on_close)
    local lines = { "/" .. plan.folder, "" }
    local buttons = { { text = _("Cancel"), callback = on_close } }
    if #plan.books == 0 then
        table.insert(lines, _("No new books to import."))
        if plan.already_imported > 0 then
            table.insert(lines, string.format(_("%d book(s) were imported before."), plan.already_imported))
        end
        buttons = { { text = _("OK"), is_primary = true, callback = on_close } }
    else
        table.insert(lines, string.format(_("%d book(s) to import, about %s."), #plan.books, formatBytes(plan.bytes)))
        table.insert(lines, string.format(_("Your cloud storage will use about %s more."), formatBytes(plan.bytes)))
        if plan.already_imported > 0 then
            table.insert(lines, string.format(_("%d book(s) were imported before and will be skipped."), plan.already_imported))
        end
        if plan.calibre then
            table.insert(lines, _("Books in a Calibre library get their titles, authors, series and covers from Calibre."))
        end
        table.insert(lines, "")
        table.insert(lines, _("Books Nimbus already has are skipped. Keep the device awake and connected until it finishes."))
        if #plan.books > 100 then
            table.insert(lines, _("For a library this size, the web app is much faster."))
        end
        table.insert(buttons, { text = string.format(_("Import %d"), #plan.books), is_primary = true, callback = function()
            UIManager:nextTick(function() runImport(plan, on_close) end)
        end })
    end
    Widgets.showCardDialog{
        title = _("Import Books from Your Cloud"),
        body_text = table.concat(lines, "\n"),
        on_close = on_close,
        buttons = buttons,
    }
end

--- Looks through a folder in the background, then asks to import.
local function look(folder, on_close)
    local problem = Import.problem(folder)
    if problem then
        Widgets.showToast(problemText(problem), 4)
        return on_close()
    end
    local dlg = NimbusProgress:new{
        title = _("Import Books from Your Cloud"),
        subtitle = _("Looking through the folder..."),
        detail = "/" .. folder,
        progress = 0,
        no_buttons = true,
    }
    dlg:show()
    Sync.runInBackground(function(report)
        local plan, err = Import.plan(folder, function(count)
            if report then
                report(math.min(95, count), _("Looking through the folder..."),
                    string.format(_("%d folder(s) so far"), count))
            end
        end)
        return { plan = plan, err = err }
    end, function(ok, res)
        if not dlg.is_closed then dlg:close() end
        if ok and type(res) == "table" and res.plan then
            confirm(res.plan, on_close)
        else
            Widgets.showToast(string.format(_("Could not look through the folder: %s"),
                tostring(type(res) == "table" and res.err or res)), 5)
            on_close()
        end
    end, {
        user_initiated = true,
        priority = "foreground",
        task = "import_plan",
        lease_s = 600,
        on_progress = function(pct, sub, detail)
            if not dlg.is_closed then dlg:setProgress(pct, sub, detail) end
        end,
    })
end

--- Opens the cloud folder browser and imports from the folder picked.
function UIImport.chooseFolder(on_close)
    local root = Cloud.withRoot("")
    require("nimbus_folder_picker").show{
        title = _("Choose a Folder to Import"),
        initial_path = "",
        new_folder = false,
        select_text = _("Import from here"),
        note = isProvider(Constants.CLOUD_PROVIDERS.DROPBOX)
            and _("Only folders inside Nimbus's own Dropbox folder (under Apps) are shown.")
            or _("Go into the folder that holds your books, then choose Import from here."),
        scan = function(path) return Import.listFolder(path) end,
        parent = function(path)
            if path == "" then return nil end
            return path:match("^(.*)/[^/]*$") or ""
        end,
        label = function(path)
            return path == "" and _("Top of your cloud storage") or ("/" .. path)
        end,
        can_select = function(path)
            return path ~= "" and not Import.Scan.overlapsRoot(path, root)
        end,
        on_select = function(path) look(path, on_close) end,
        on_cancel = on_close,
    }
end

--- A line of text with a small icon in front of it.
local function iconLine(icon, text, inner_w)
    local size = sc(18)
    local gap = sc(10)
    return HorizontalGroup:new{
        align = "top",
        ImageWidget:new{
            file = Widgets.getAssetPath(icon),
            width = size,
            height = size,
            scale_factor = 0,
            is_icon = true,
            alpha = true,
        },
        HorizontalSpan:new{ width = gap },
        TextBoxWidget:new{
            text = text,
            face = Font:getFace("cfont", 15),
            width = inner_w - size - gap,
        },
    }
end

--- @param on_close function called when the screen is left
function UIImport.show(on_close)
    local supported = UIImport.isSupported()
    local buttons = { { text = _("Back"), callback = on_close } }
    if supported then
        table.insert(buttons, { text = _("Choose a folder"), is_primary = true, callback = function()
            UIManager:nextTick(function() UIImport.chooseFolder(on_close) end)
        end })
    end
    Widgets.showCardDialog{
        title = _("Import Books from Your Cloud"),
        on_close = on_close,
        body_widget = function(inner_w)
            local vg = VerticalGroup:new{ align = "left" }
            addText(vg, _("Copy books that are already in your cloud storage, such as a Calibre library, into Nimbus."), inner_w)
            local points = {
                { "copy.svg", _("Each book keeps its title, author and cover.") },
                { "check.svg", _("Your original folder is never changed.") },
                { "cloud.svg", _("Uses extra cloud storage, about the size of the books. You'll see how much first.") },
                { "refresh-cw.svg", _("Added more books later? Import again; ones already imported are skipped.") },
            }
            if not supported then
                points = { { "info.svg", problemText("unsupported") } }
            elseif isProvider(Constants.CLOUD_PROVIDERS.DROPBOX) then
                table.insert(points, { "folder.svg", _("Dropbox: put the books inside Nimbus's own folder (under Apps) first.") })
            end
            for i, point in ipairs(points) do
                if i > 1 then table.insert(vg, VerticalSpan:new{ width = sc(6) }) end
                table.insert(vg, iconLine(point[1], point[2], inner_w))
            end
            if not supported then return vg end

            -- The web app, side by side with its QR code.
            table.insert(vg, VerticalSpan:new{ width = sc(12) })
            table.insert(vg, LineWidget:new{
                dimen = Geom:new{ w = inner_w, h = sc(1) },
                background = Blitbuffer.COLOR_LIGHT_GRAY,
            })
            table.insert(vg, VerticalSpan:new{ width = sc(12) })
            local qr_size = sc(96)
            local qr
            if QRWidget then
                local ok_gen, widget = pcall(function()
                    return QRWidget:new{ text = UIImport.url(), width = qr_size, height = qr_size }
                end)
                if ok_gen then qr = widget end
            end
            local text_w = qr and (inner_w - qr_size - sc(14)) or inner_w
            local web = VerticalGroup:new{
                align = "left",
                TextBoxWidget:new{
                    text = _("Large library?"),
                    face = Font:getFace("cfont", 15),
                    bold = true,
                    width = text_w,
                },
                VerticalSpan:new{ width = sc(4) },
                TextBoxWidget:new{
                    text = _("The web app on a computer or phone is much faster. Scan the code and sign in to the same cloud account."),
                    face = Font:getFace("cfont", 14),
                    width = text_w,
                },
                VerticalSpan:new{ width = sc(4) },
                TextBoxWidget:new{
                    text = UIImport.url(),
                    face = Font:getFace("cfont", 12),
                    width = text_w,
                },
            }
            if qr then
                table.insert(vg, HorizontalGroup:new{
                    align = "center",
                    qr,
                    HorizontalSpan:new{ width = sc(14) },
                    web,
                })
            else
                table.insert(vg, web)
            end
            return vg
        end,
        buttons = buttons,
    }
end

--- Asks once per cloud provider, right after connecting it, whether to import books already there.
-- @param open function that opens the import screen
function UIImport.offerAfterConnect(open)
    if not UIImport.isSupported() then return end
    local cfg = Settings.load()
    local key = tostring(Cloud.parseProvider(cfg.provider))
    cfg.import_offered = type(cfg.import_offered) == "table" and cfg.import_offered or {}
    if cfg.import_offered[key] then return end
    cfg.import_offered[key] = true
    Settings.save(cfg)
    UIManager:nextTick(function()
        Widgets.showConfirmDialog{
            title = _("Import Books from Your Cloud"),
            text = _("Already have books in this cloud storage, such as a Calibre library? Nimbus can import them into your library. You can also do this later from ⋯ → Import from Cloud Folder."),
            ok_text = _("Import books"),
            cancel_text = _("Not now"),
            ok_callback = open,
        }
    end)
end

--- True when a folder holds a Calibre library (Calibre's metadata.db is in it).
function UIImport.looksLikeLibrary(path)
    if not UIImport.isSupported() then return false end
    local ok, entries = false, nil
    Cloud.listAccountDir(path, function(ok_ls, res) ok, entries = ok_ls, res end)
    if not ok or type(entries) ~= "table" then return false end
    for _i, e in ipairs(entries) do
        if not e.is_dir and e.name == "metadata.db" then return true end
    end
    return false
end

-- For tests: runs an import of a plan already made.
UIImport._runImport = runImport

--- Imports a given folder, as offered when a Calibre library is picked as the Nimbus folder.
function UIImport.importFolder(path, on_close)
    look(path, on_close)
end

return UIImport
