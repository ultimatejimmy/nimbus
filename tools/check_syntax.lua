-- Compiles every .lua file in a folder with LuaJIT, the compiler KOReader itself uses.
-- Usage: luajit tools/check_syntax.lua <folder>
local dir = arg[1] or "koreader/nimbus.koplugin"
local failed = 0
local count = 0
for name in io.popen('ls "' .. dir .. '"'):lines() do
    if name:match("%.lua$") then
        count = count + 1
        local ok, err = loadfile(dir .. "/" .. name)
        if not ok then
            print("SYNTAX ERROR IN " .. err)
            failed = failed + 1
        end
    end
end
if count == 0 then
    print("No .lua files found in " .. dir)
    os.exit(1)
end
os.exit(failed == 0 and 0 or 1)
