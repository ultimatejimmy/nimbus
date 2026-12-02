-- nimbus_thumbs_test.lua
-- Thumbnail files: round trip, noticing a replaced cover, and matching the screen type.

local ffi = require("ffi")
pcall(ffi.cdef, "void *malloc(size_t n); void free(void *p);")
local Thumbs = require("nimbus_thumbs")

local ROOT = "tests/tmp/thumbs"

local function write_file(path, content)
    local f = assert(io.open(path, "wb"))
    f:write(content)
    f:close()
end

describe("cover thumbnails", function()
    local saved, color = {}, true
    local names = { "ffi/zstd", "ffi/blitbuffer", "device" }
    local source = ROOT .. "/cover.jpg"

    local function fakeBB(w, h, bbtype, data, stride)
        return {
            data = data, stride = stride,
            getWidth = function() return w end,
            getHeight = function() return h end,
            getType = function() return bbtype end,
            setAllocated = function() end,
            blitFrom = function() end,
            free = function() end,
        }
    end

    local function pixels(bbtype, bytes_per_pixel)
        local w, h = 4, 3
        local stride = w * bytes_per_pixel
        local data = ffi.new("uint8_t[?]", stride * h)
        for i = 0, stride * h - 1 do data[i] = i % 251 end
        return fakeBB(w, h, bbtype, data, stride)
    end

    before_each(function()
        for _, n in ipairs(names) do saved[n] = package.loaded[n] end
        local function copy(ptr, size)
            local out = ffi.C.malloc(size)
            ffi.copy(out, ptr, size)
            return out, size
        end
        package.loaded["ffi/zstd"] = { zstd_compress = copy, zstd_uncompress_ctx = copy }
        package.loaded["ffi/blitbuffer"] = {
            TYPE_BB8 = 1, TYPE_BBRGB24 = 4,
            new = function(w, h, t, data, stride) return fakeBB(w, h, t, data or ffi.new("uint8_t[?]", w * h), stride or w) end,
        }
        color = true
        package.loaded["device"] = { screen = { isColorEnabled = function() return color end } }
        os.execute("rm -rf " .. ROOT .. " && mkdir -p " .. ROOT)
        write_file(source, "cover one")
    end)

    after_each(function()
        for _, n in ipairs(names) do package.loaded[n] = saved[n] end
    end)

    it("gives back the pixels it stored", function()
        assert.is_false(Thumbs.isCurrent(source, 100, 150))
        assert.is_true(Thumbs.save(source, 100, 150, pixels(4, 3)))
        assert.is_true(Thumbs.isCurrent(source, 100, 150))
        local bb = Thumbs.load(source, 100, 150)
        assert.are.equal(4, bb:getWidth())
        assert.are.equal(3, bb:getHeight())
        assert.are.equal(12, bb.stride)
        local out = ffi.cast("uint8_t *", bb.data)
        assert.are.equal(35, out[35])
        ffi.C.free(bb.data)
        assert.is_nil(Thumbs.load(source, 101, 150))
    end)

    it("ignores a thumbnail once the cover file changes", function()
        Thumbs.save(source, 100, 150, pixels(4, 3))
        write_file(source, "a different, longer cover")
        assert.is_false(Thumbs.isCurrent(source, 100, 150))
        assert.is_nil(Thumbs.load(source, 100, 150))
    end)

    it("keeps gray thumbnails for gray screens", function()
        Thumbs.save(source, 100, 150, pixels(4, 3))
        color = false
        assert.is_nil(Thumbs.load(source, 100, 150)) -- colour one does not fit this screen
        local gray = Thumbs.forScreen(pixels(4, 3))
        assert.are.equal(1, gray:getType())
        assert.is_true(Thumbs.save(source, 100, 150, pixels(1, 1)))
        assert.is_true(Thumbs.isCurrent(source, 100, 150))
    end)

    it("does not trust a damaged file", function()
        Thumbs.save(source, 100, 150, pixels(4, 3))
        local path = Thumbs.path(source, 100, 150)
        local f = assert(io.open(path, "rb"))
        local data = f:read("*a")
        f:close()
        write_file(path, data:sub(1, #data - 5))
        assert.is_nil(Thumbs.load(source, 100, 150))
        write_file(path, "not a thumbnail")
        assert.is_nil(Thumbs.load(source, 100, 150))
    end)
end)
