-- spec_helper.lua
-- Environment mocks for nimbus.koplugin unit tests.

-- KOReader adds ffi.loadlib at startup. Lend it to lua-ljsqlite3 alone, so the stats tests get real
-- SQLite while other native libraries stay unloaded. It has to work first time: a second attempt
-- fails on its declarations.
local ffi = require("ffi")
local sqlite_init = package.searchpath("lua-ljsqlite3/init", package.path)
local app_dir = sqlite_init and sqlite_init:match("^(.-)/common/")
if app_dir and not ffi.loadlib then
    ffi.loadlib = function(name, version)
        return ffi.load(app_dir .. "/libs/lib" .. name .. ".so." .. version)
    end
    pcall(require, "lua-ljsqlite3/init")
    ffi.loadlib = nil
end

package.loaded["gettext"] = function(str) return str end

package.loaded["logger"] = {
    info = function(...) end,
    warn = function(...) end,
    dbg = function(...) end,
    err = function(...) end,
    error = function(...) end,
}

local ok_dk, dkjson = pcall(require, "dkjson")
if ok_dk and dkjson then
    package.loaded["json"] = dkjson
end

local tmp_data_dir = "tests/tmp"
os.execute("mkdir -p " .. tmp_data_dir .. "/settings/nimbus")

package.loaded["datastorage"] = {
    getDataDir = function() return tmp_data_dir end,
    getSettingsDir = function() return tmp_data_dir .. "/settings" end,
}

package.loaded["device"] = {
    model = "TestKobo",
    screen = {
        getWidth = function() return 1080 end,
        getHeight = function() return 1440 end,
    },
}

return { tmp_dir = tmp_data_dir }
