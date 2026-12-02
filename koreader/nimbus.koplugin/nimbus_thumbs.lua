--[[--
nimbus_thumbs.lua
Ready-to-draw cover thumbnails, stored the way KOReader's cover browser stores them: the raw
pixels at the size shown on screen, zstd compressed. Loading one needs no image decoding or
scaling. Gray screens get 8-bit thumbnails.

A thumbnail sits next to its source cover and records that file's size and time, so a
replaced cover is noticed. Every function fails quietly: without it the cover is decoded.
--]]

local ok_lfs, lfs = pcall(require, "libs/libkoreader-lfs")
if not ok_lfs or not lfs then
    ok_lfs, lfs = pcall(require, "lfs")
end

local Thumbs = {}

local FORMAT = "NT1"

local function deps()
    local ok_ffi, ffi = pcall(require, "ffi")
    local ok_z, zstd = pcall(require, "ffi/zstd")
    local ok_bb, Blitbuffer = pcall(require, "ffi/blitbuffer")
    if ok_ffi and ok_z and ok_bb and zstd and Blitbuffer then return ffi, zstd, Blitbuffer end
    return nil
end

local function colorScreen()
    local ok, Device = pcall(require, "device")
    local screen = ok and Device and Device.screen
    if screen and screen.isColorEnabled then
        local ok_c, color = pcall(screen.isColorEnabled, screen)
        if ok_c then return color == true end
    end
    return true
end

--- The pixel type thumbnails are kept in on this screen.
local function wantedType(Blitbuffer)
    if colorScreen() then return Blitbuffer.TYPE_BBRGB24 end
    return Blitbuffer.TYPE_BB8
end

function Thumbs.path(source, w, h)
    return string.format("%s.%dx%d.thumb", source, w, h)
end

local function sourceStamp(source)
    if not (lfs and lfs.attributes) then return nil end
    local attr = lfs.attributes(source)
    if not attr then return nil end
    return string.format("%d %d", attr.size or 0, attr.modification or 0)
end

local function readHeader(f)
    local line = f:read("*l")
    if not line then return nil end
    local w, h, stride, bbtype, stamp = line:match("^" .. FORMAT .. " (%d+) (%d+) (%d+) (%d+) (%d+ %d+)$")
    if not w then return nil end
    return tonumber(w), tonumber(h), tonumber(stride), tonumber(bbtype), stamp
end

local function matches(source, bbtype, stamp, Blitbuffer)
    return bbtype == wantedType(Blitbuffer) and stamp == sourceStamp(source)
end

--- Whether a current thumbnail exists, without loading its pixels.
function Thumbs.isCurrent(source, target_w, target_h)
    local _, _, Blitbuffer = deps()
    if not Blitbuffer then return false end
    local f = io.open(Thumbs.path(source, target_w, target_h), "rb")
    if not f then return false end
    local w, _, _, bbtype, stamp = readHeader(f)
    f:close()
    return w ~= nil and matches(source, bbtype, stamp, Blitbuffer)
end

--- The stored pixels as a BlitBuffer the caller owns, or nil.
function Thumbs.load(source, target_w, target_h)
    local ffi, zstd, Blitbuffer = deps()
    if not ffi then return nil end
    local f = io.open(Thumbs.path(source, target_w, target_h), "rb")
    if not f then return nil end
    local w, h, stride, bbtype, stamp = readHeader(f)
    local packed = w and matches(source, bbtype, stamp, Blitbuffer) and f:read("*a")
    f:close()
    if not packed or packed == "" then return nil end
    local ok, bb = pcall(function()
        local data, size = zstd.zstd_uncompress_ctx(packed, #packed)
        if tonumber(size) ~= stride * h then
            ffi.C.free(data)
            return nil
        end
        local out = Blitbuffer.new(w, h, bbtype, data, stride, w)
        out:setAllocated(1) -- freeing the BlitBuffer frees the pixels
        return out
    end)
    return ok and bb or nil
end

--- `bb` in this screen's thumbnail type: itself, or a new gray copy (then `bb` is freed).
function Thumbs.forScreen(bb)
    local _, _, Blitbuffer = deps()
    if not Blitbuffer or not bb or colorScreen() then return bb end
    local ok, gray = pcall(function()
        local out = Blitbuffer.new(bb:getWidth(), bb:getHeight(), Blitbuffer.TYPE_BB8)
        out:blitFrom(bb, 0, 0, 0, 0, bb:getWidth(), bb:getHeight())
        return out
    end)
    if not ok or not gray then return bb end
    if bb.free then pcall(bb.free, bb) end
    return gray
end

--- Stores `bb` as the thumbnail of `source` for a target size.
function Thumbs.save(source, target_w, target_h, bb)
    local ffi, zstd, Blitbuffer = deps()
    if not ffi or not bb then return false end
    local stamp = sourceStamp(source)
    if not stamp then return false end
    local path = Thumbs.path(source, target_w, target_h)
    local ok, saved = pcall(function()
        local bbtype = bb:getType()
        if bbtype ~= wantedType(Blitbuffer) then return false end
        local w, h, stride = bb:getWidth(), bb:getHeight(), tonumber(bb.stride)
        local data, size = zstd.zstd_compress(bb.data, stride * h)
        local packed = ffi.string(data, size)
        ffi.C.free(data)
        local f = io.open(path .. ".tmp", "wb")
        if not f then return false end
        local written = f:write(string.format("%s %d %d %d %d %s\n", FORMAT, w, h, stride, bbtype, stamp), packed)
        f:close()
        if not written then
            os.remove(path .. ".tmp")
            return false
        end
        os.remove(path)
        return os.rename(path .. ".tmp", path) == true
    end)
    return ok and saved == true
end

return Thumbs
