--[[--
nimbus_ui_paste.lua
Screens around the device clipboard: the paste bar, the "name already here" card,
running a paste, and creating a folder.
--]]

local Blitbuffer = require("ffi/blitbuffer")
local CenterContainer = require("ui/widget/container/centercontainer")
local Font = require("ui/font")
local FrameContainer = require("ui/widget/container/framecontainer")
local Geom = require("ui/geometry")
local HorizontalGroup = require("ui/widget/horizontalgroup")
local HorizontalSpan = require("ui/widget/horizontalspan")
local ImageWidget = require("ui/widget/imagewidget")
local TextBoxWidget = require("ui/widget/textboxwidget")
local TextWidget = require("ui/widget/textwidget")
local UIManager = require("ui/uimanager")
local VerticalGroup = require("ui/widget/verticalgroup")
local VerticalSpan = require("ui/widget/verticalspan")
local ko = require("gettext")
local ok_loc, Localization = pcall(require, "localization_nimbus")
local _ = (ok_loc and Localization and Localization.getHelper) and Localization:getHelper() or ko
local ok_lfs, lfs = pcall(require, "libs/libkoreader-lfs")

local Clipboard = require("nimbus_clipboard")
local Logger = require("nimbus_logger")
local NimbusProgress = require("nimbus_progress")
local Scanner = require("nimbus_scanner")
local Widgets = require("nimbus_ui_widgets")
local theme = require("nimbus_theme")

local PasteUI = {}
local sc = theme.sc

--- "1 folder(s), 2 book(s)" for the clipboard or a selection.
function PasteUI.describe(folders, books)
    local parts = {}
    if folders > 0 then table.insert(parts, string.format(_("%d folder(s)"), folders)) end
    if books > 0 or folders == 0 then table.insert(parts, string.format(_("%d book(s)"), books)) end
    return table.concat(parts, ", ")
end

local function blockedReason(reason)
    if reason == "inside" then return _("A folder cannot be pasted into itself.") end
    if reason == "same" then return _("These are already in this folder.") end
    return nil
end

--- The bar shown while something is on the clipboard.
-- opts: state, dest, width, on_paste, on_clear
function PasteUI.buildDock(opts)
    local state = opts.state
    local margin = sc(10)
    local border = sc(2)
    local pad = sc(8)
    local inner_w = opts.width - (margin + border + pad) * 2
    local folders, books = Clipboard.counts(state)
    local can_paste, reason = Clipboard.canPasteInto(state, opts.dest)

    local names = {}
    for _, e in ipairs(state.entries) do table.insert(names, e.name) end
    local source = Clipboard.nameOf(state.source_dir)
    local subtitle = blockedReason(reason)
        or string.format(_("From %s: %s"), source ~= "" and source or "/", table.concat(names, ", "))

    local icon_sz = sc(24)
    local icon = ImageWidget:new{
        file = Widgets.getAssetPath(state.mode == "copy" and "copy.svg" or "scissors.svg"),
        width = icon_sz,
        height = icon_sz,
        scale_factor = 0,
        is_icon = true,
        alpha = true,
    }
    local clear = Widgets.createIconButton{
        icon = "x.svg",
        size = sc(20),
        padding = sc(6),
        callback = opts.on_clear,
    }
    local text_w = inner_w - icon_sz - sc(10) - clear:getSize().w - sc(6)
    local title = string.format(state.mode == "copy" and _("Copying %s") or _("Moving %s"),
        PasteUI.describe(folders, books))
    local text = VerticalGroup:new{
        align = "left",
        TextWidget:new{ text = title, face = Font:getFace("cfont", 15), bold = true,
            fgcolor = Blitbuffer.COLOR_BLACK, max_width = text_w },
        TextWidget:new{ text = subtitle, face = Font:getFace("cfont", 13),
            fgcolor = Blitbuffer.COLOR_BLACK, max_width = text_w },
    }
    local top = HorizontalGroup:new{
        align = "center",
        icon,
        HorizontalSpan:new{ width = sc(10) },
        text,
        HorizontalSpan:new{ width = math.max(sc(6), inner_w - icon_sz - sc(10) - text:getSize().w - clear:getSize().w) },
        clear,
    }
    local card = FrameContainer:new{
        bordersize = border,
        color = Blitbuffer.COLOR_BLACK,
        background = Blitbuffer.COLOR_WHITE,
        radius = theme.radius_window or sc(4),
        padding = pad,
        VerticalGroup:new{
            align = "left",
            top,
            VerticalSpan:new{ width = sc(8) },
            Widgets.createButton{
                text = _("Paste here"),
                width = inner_w,
                is_primary = true,
                enabled = can_paste,
                callback = opts.on_paste,
            },
        },
    }
    return FrameContainer:new{
        bordersize = 0,
        padding = 0,
        padding_left = margin,
        padding_right = margin,
        padding_bottom = sc(4),
        background = Blitbuffer.COLOR_WHITE,
        card,
    }
end

local function describeFile(path)
    local size = ok_lfs and lfs and lfs.attributes(path, "size") or 0
    local meta = Scanner.readSidecarMeta(path)
    local percent = tonumber(meta and meta.percent) or 0
    local progress = percent > 0
        and string.format(_("%d%% read"), math.floor(percent * 100 + 0.5))
        or _("Not started")
    return NimbusProgress.formatBytes(size or 0) .. "\n" .. progress
end

--- Asks what to do about one taken name. See Clipboard.paste for `reply`.
function PasteUI.askConflict(dest, conflict, remaining, reply)
    local apply_all = false
    local function open()
        local answered = false
        Widgets.showCardDialog{
            title = string.format(_("“%s” is already here"), conflict.name),
            on_close = function()
                if not answered then reply("cancel") end
            end,
            body_widget = function(inner_w, closeDlg)
                local function choose(choice)
                    answered = true
                    closeDlg()
                    reply(choice, apply_all)
                end
                local body = VerticalGroup:new{
                    align = "left",
                    TextBoxWidget:new{
                        text = string.format(_("%s has something with the same name."), Clipboard.nameOf(dest)),
                        face = Font:getFace("cfont", 15),
                        width = inner_w,
                    },
                    VerticalSpan:new{ width = sc(8) },
                }
                if conflict.can_replace then
                    local gap = sc(8)
                    local box_w = math.floor((inner_w - gap) / 2)
                    local function box(heading, path)
                        local text_w = box_w - sc(16)
                        return FrameContainer:new{
                            bordersize = sc(1),
                            radius = sc(4),
                            padding = sc(7),
                            VerticalGroup:new{
                                align = "left",
                                TextWidget:new{ text = heading, face = Font:getFace("cfont", 13), bold = true,
                                    max_width = text_w },
                                TextBoxWidget:new{ text = describeFile(path), face = Font:getFace("cfont", 14),
                                    width = text_w },
                            },
                        }
                    end
                    table.insert(body, HorizontalGroup:new{
                        align = "top",
                        box(_("Pasting"), conflict.from),
                        HorizontalSpan:new{ width = gap },
                        box(_("Already there"), conflict.to),
                    })
                    table.insert(body, VerticalSpan:new{ width = sc(8) })
                end
                if remaining > 0 then
                    table.insert(body, Widgets.createCheckboxRow(
                        string.format(_("Do the same for the other %d"), remaining), nil, apply_all, inner_w,
                        function()
                            answered = true
                            closeDlg()
                            apply_all = not apply_all
                            open()
                        end))
                    table.insert(body, VerticalSpan:new{ width = sc(8) })
                end
                table.insert(body, Widgets.createButton{
                    text = _("Keep both (rename the pasted one)"),
                    width = inner_w,
                    is_primary = true,
                    callback = function() choose("keep") end,
                })
                table.insert(body, VerticalSpan:new{ width = sc(8) })
                local actions = {}
                if conflict.can_replace then
                    table.insert(actions, { text = _("Replace"), callback = function() choose("replace") end })
                end
                table.insert(actions, { text = _("Skip"), callback = function() choose("skip") end })
                table.insert(body, Widgets.createActionGrid(actions, inner_w, { cols = #actions }))
                table.insert(body, VerticalSpan:new{ width = sc(8) })
                table.insert(body, Widgets.createButton{
                    text = _("Cancel paste"),
                    width = inner_w,
                    callback = function() choose("cancel") end,
                })
                return body
            end,
        }
    end
    open()
end

local function summarize(result)
    if result.failed > 0 then
        return string.format(_("Could not paste %d item(s)."), result.failed)
    end
    if #result.ops == 0 then return nil end
    return string.format(result.mode == "copy" and _("Copied %d item(s).") or _("Moved %d item(s)."), #result.ops)
end

-- Long enough for the progress card to reach the screen, and for taps to reach it.
local PAINT_DELAY = 0.1

local running = false

--- Pastes the clipboard into `dest`, then updates the library cache and calls `on_done`.
-- A progress card stays up while files are moving, since each transfer blocks the screen.
function PasteUI.run(dest, on_done)
    if running then return end
    local state = Clipboard.get()
    if not state then
        -- Emptied since the screen was drawn; redraw so the paste bar goes.
        if on_done then on_done() end
        return
    end
    running = true

    local folders, books = Clipboard.counts(state)
    local title = string.format(state.mode == "copy" and _("Copying %s") or _("Moving %s"),
        PasteUI.describe(folders, books))
    local card
    local stop = false

    local function closeCard()
        if card then
            card:close()
            card = nil
        end
    end

    -- An error must not leave the card up: it covers the whole screen.
    local function guard(fn)
        local ok, err = pcall(fn)
        if not ok then
            running = false
            closeCard()
            Logger.err("paste_failed: " .. tostring(err))
            -- Some files may have moved, so show what is really there.
            if on_done then pcall(on_done) end
            Widgets.showToast(string.format(_("Could not paste %d item(s)."), folders + books), 4)
        end
    end

    local function showCard(info)
        local percent = math.floor((info.index - 1) / info.total * 100)
        local detail = info.total > 1 and string.format("%d / %d", info.index, info.total)
            or _("Please wait...")
        if card and not card.is_closed then
            card.progress, card.subtitle, card.detail = percent, info.name, detail
            card:_applyUpdates(true)
            UIManager:forceRePaint()
            return
        end
        card = NimbusProgress:new{
            title = title,
            subtitle = info.name,
            detail = detail,
            progress = percent,
            -- One transfer cannot be measured or stopped, so a single item gets no bar or button.
            no_bar = info.total < 2,
            no_buttons = info.total < 2,
            on_cancel = function() stop = true end,
        }
        card:show()
    end

    local function beforeEach(info, proceed)
        showCard(info)
        UIManager:scheduleIn(PAINT_DELAY, function()
            guard(function() proceed(not stop) end)
        end)
    end

    local function ask(conflict, remaining, reply)
        closeCard()
        PasteUI.askConflict(dest, conflict, remaining, function(choice, apply_all)
            guard(function() reply(choice, apply_all) end)
        end)
    end

    local function done(result)
        if #result.ops > 0 then Scanner.applyPaste(result.ops, result.mode) end
        if on_done then on_done(result) end
        -- Closed a moment later, so taps made while busy do not fall through to the shelf.
        UIManager:scheduleIn(card and PAINT_DELAY or 0, function()
            running = false
            closeCard()
            local message = summarize(result)
            if message then Widgets.showToast(message, 2.5) end
        end)
    end

    UIManager:nextTick(function()
        guard(function() Clipboard.paste(dest, ask, done, beforeEach) end)
    end)
end

--- Asks for a name and makes a folder inside `parent`.
function PasteUI.newFolder(parent, on_done)
    Widgets.showInputDialog{
        title = ko("New folder"),
        description = _("Enter new folder name:"),
        input = "",
        buttons = {
            { text = _("Cancel") },
            {
                text = _("Create"),
                is_primary = true,
                callback = function(value)
                    local name = value and value:gsub("^%s+", ""):gsub("%s+$", "") or ""
                    if name == "" then return end
                    if name:find('[\\/:*?"<>|]') or name:match("^%.") then
                        Widgets.showToast(_("Folder name contains invalid characters."), 3)
                        return
                    end
                    local path = Clipboard.normalize(parent) .. "/" .. name
                    if not (ok_lfs and lfs and lfs.mkdir(path)) then
                        Widgets.showToast(_("Failed to create folder."), 3)
                        return
                    end
                    if on_done then on_done(path) end
                end,
            },
        },
    }
end

return PasteUI
