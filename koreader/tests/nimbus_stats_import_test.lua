local helper = require("spec_helper")

local Stats = require("nimbus_stats")
local Sync = require("nimbus_sync")
local Cloud = require("nimbus_cloud")
local Http = require("nimbus_http")
local Settings = require("nimbus_settings")
local SQ3 = require("lua-ljsqlite3/init")

local stats_db = helper.tmp_dir .. "/settings/statistics.sqlite3"
local record_db = helper.tmp_dir .. "/settings/nimbus/stats_imported.sqlite3"
-- 2026-12-01 10:00:00 UTC
local T = 1796119200
local map = { md5_a = "a", md5_new = "n" }

local function removeDbs()
    os.remove(stats_db)
    os.remove(record_db)
end

local function sql(statement)
    local conn = SQ3.open(stats_db)
    local value = conn:rowexec(statement)
    conn:close()
    return tonumber(value)
end

local function rowCount() return sql("SELECT count(*) FROM page_stat_data") end

-- The tables and view KOReader's statistics plugin creates, with one opened book.
local function seed()
    local conn = SQ3.open(stats_db)
    conn:exec("CREATE TABLE book (id integer PRIMARY KEY, md5 text, pages integer, last_open integer, total_read_time integer, total_read_pages integer)")
    conn:exec("CREATE TABLE page_stat_data (id_book integer, page integer NOT NULL, start_time integer NOT NULL, duration integer NOT NULL, total_pages integer NOT NULL, UNIQUE (id_book, page, start_time))")
    conn:exec("CREATE TABLE numbers (number INTEGER PRIMARY KEY)")
    conn:exec("WITH RECURSIVE c AS (SELECT 1 AS n UNION ALL SELECT n + 1 FROM c WHERE n < 1000) INSERT INTO numbers SELECT n FROM c")
    conn:exec([[CREATE VIEW page_stat AS
        SELECT id_book, first_page + idx - 1 AS page, start_time, duration / (last_page - first_page + 1) AS duration
        FROM (
            SELECT id_book, page, total_pages, pages, start_time, duration,
                ((page - 1) * pages) / total_pages + 1 AS first_page,
                max(((page - 1) * pages) / total_pages + 1, (page * pages) / total_pages) AS last_page,
                idx
            FROM page_stat_data
            JOIN book ON book.id = id_book
            JOIN (SELECT number as idx FROM numbers) AS N ON idx <= (last_page - first_page + 1)
        )]])
    conn:exec("INSERT INTO book VALUES (1, 'md5_a', 200, 1, 0, 0)")
    conn:close()
end

local function remote(rows, extra)
    local s = { book_id = "a", partial_md5 = "md5_a", device_id = "Kobo_1", start_time = rows[1][2], duration_sec = 0, rows = rows }
    for _, r in ipairs(rows) do s.duration_sec = s.duration_sec + r[3] end
    for k, v in pairs(extra or {}) do s[k] = v end
    return s
end

local function web(duration, start_percent, end_percent)
    return { book_id = "a", device_id = "Web-Browser_ab12", start_time = T, duration_sec = duration,
        start_percent = start_percent, end_percent = end_percent }
end

local function uploaded()
    local month = Stats.exportMonthlySessions(map, "2026-12")["2026-12"]
    local seconds = 0
    for _, s in ipairs(month) do seconds = seconds + s.duration_sec end
    return seconds
end

describe("nimbus stats import", function()
    before_each(function()
        removeDbs()
        seed()
    end)
    after_each(removeDbs)

    it("adds another device's rows once, updates totals and never uploads them", function()
        local session = remote({ { 4, T, 30, 200 }, { 5, T + 30, 40, 200 } })
        assert.are.equal(70, Stats.importSessions({ session }, map))
        assert.are.equal(0, Stats.importSessions({ session }, map))
        assert.are.equal(2, rowCount())
        assert.are.equal(70, sql("SELECT total_read_time FROM book WHERE id = 1"))
        assert.are.equal(2, sql("SELECT total_read_pages FROM book WHERE id = 1"))
        assert.are.equal(0, uploaded())
    end)

    it("leaves deleted rows deleted", function()
        local session = remote({ { 4, T, 30, 200 } })
        Stats.importSessions({ session }, map)
        sql("DELETE FROM page_stat_data")
        assert.are.equal(0, Stats.importSessions({ session }, map))
        assert.are.equal(0, rowCount())
    end)

    it("still uploads this device's own reading when another device sends it back", function()
        sql("INSERT INTO page_stat_data VALUES (1, 4, " .. T .. ", 30, 200)")
        assert.are.equal(0, Stats.importSessions({ remote({ { 4, T, 30, 200 } }) }, map))
        assert.are.equal(30, uploaded())
    end)

    it("waits for books never opened here, and for rows from older KOReader plugins", function()
        local unopened = remote({ { 1, T, 30, 100 } }, { book_id = "n", partial_md5 = "md5_new" })
        local rowless = { book_id = "a", device_id = "Kobo_1", start_time = T, duration_sec = 60, start_percent = 0.1, end_percent = 0.2 }
        assert.are.equal(0, Stats.importSessions({ unopened, rowless }, map))
        assert.are.equal(0, rowCount())
        assert.are.equal(1, sql("SELECT count(*) FROM book"))
    end)

    it("builds rows for web reading and replaces them when the session grows", function()
        assert.are.equal(60, Stats.importSessions({ web(60, 0.10, 0.13) }, map))
        assert.are.equal(3, rowCount())
        assert.are.equal(40, Stats.importSessions({ web(100, 0.10, 0.15) }, map))
        assert.are.equal(5, rowCount())
        assert.are.equal(100, sql("SELECT sum(duration) FROM page_stat_data"))
        assert.are.equal(0, Stats.importSessions({ web(60, 0.10, 0.13) }, map))
        assert.are.equal(5, rowCount())
        assert.are.equal(0, uploaded())
        sql("DELETE FROM page_stat_data")
        assert.are.equal(0, Stats.importSessions({ web(200, 0.10, 0.20) }, map))
        assert.are.equal(0, rowCount())
    end)

    it("recognises web rows that KOReader's own sync copied here", function()
        for _, r in ipairs(Stats.estimateRows(web(60, 0.10, 0.13))) do
            sql(string.format("INSERT INTO page_stat_data VALUES (1, %d, %d, %d, %d)", r[1], r[2], r[3], r[4]))
        end
        assert.are.equal(0, Stats.importSessions({ web(60, 0.10, 0.13) }, map))
        assert.are.equal(0, uploaded())
    end)

    it("reads other devices' months from the cloud and announces the first import once", function()
        local originals = { devices = Sync.listDevices, list = Cloud.listDir, down = Cloud.downloadString }
        local asked = {}
        Sync.clearCachedCatalog()
        Sync.listDevices = function(cb) cb(true, { "Mine_1", "Kobo_1" }) end
        Cloud.listDir = function(path, cb)
            cb(true, path:match("sessions$") and { { name = "2026-01.json" }, { name = "2026-12.json" } }
                or { { name = "sessions", is_dir = true } })
        end
        Cloud.downloadString = function(path, cb)
            table.insert(asked, path)
            local sessions = path:match("2026%-12") and { remote({ { 4, T, 3600, 200 } }) } or {}
            cb(true, Http.jsonEncode({ sessions = sessions }))
        end
        local ok, added = Sync.importStats("Mine_1", map, "2026-12")
        local first, second = Sync.consumeStatsNotice(), Sync.consumeStatsNotice()
        local full_reads = #asked
        asked = {}
        Sync.importStats("Mine_1", map, "2026-12")
        local later_reads = #asked
        Sync.listDevices, Cloud.listDir, Cloud.downloadString = originals.devices, originals.list, originals.down
        Sync.clearCachedCatalog()
        assert.is_true(ok)
        assert.are.equal(3600, added)
        assert.are.equal("Added 1 h of reading from other devices", first)
        assert.is_nil(second)
        assert.are.equal(2, full_reads)
        assert.are.equal(1, later_reads)
    end)
end)

describe("nimbus stats import setting", function()
    it("is turned on once for existing installs, and stays off when switched off", function()
        local path = Settings.getNimbusDir() .. "/settings.lua"
        local before = Settings.readLuaTable(path)
        Settings.writeLuaTable(path, { device_id = "Old_1", import_remote_stats = false })
        Settings.clearCache()
        local cfg = Settings.load()
        local migrated = cfg.import_remote_stats
        cfg.import_remote_stats = false
        Settings.save(cfg)
        Settings.clearCache()
        local kept = Settings.load().import_remote_stats
        if before then Settings.writeLuaTable(path, before) else os.remove(path) end
        Settings.clearCache()
        assert.is_true(migrated)
        assert.is_false(kept)
    end)
end)
