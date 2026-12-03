local helper = require("spec_helper")

local Stats = require("nimbus_stats")
local SQ3 = require("lua-ljsqlite3/init")

local stats_db = helper.tmp_dir .. "/settings/statistics.sqlite3"
local record_db = helper.tmp_dir .. "/settings/nimbus/stats_imported.sqlite3"

local function removeDbs()
    os.remove(stats_db)
    os.remove(record_db)
end

local function seed(rows)
    local conn = SQ3.open(stats_db)
    conn:exec("CREATE TABLE book (id INTEGER PRIMARY KEY, md5 TEXT)")
    conn:exec("CREATE TABLE page_stat_data (id_book INTEGER, page INTEGER, start_time INTEGER, duration INTEGER, total_pages INTEGER, UNIQUE (id_book, page, start_time))")
    conn:exec("INSERT INTO book VALUES (1, 'md5_a'), (2, 'md5_b')")
    for _, r in ipairs(rows) do
        conn:exec(string.format("INSERT INTO page_stat_data VALUES (%d, %d, %d, %d, %d)", r[1], r[2], r[3], r[4], r[5]))
    end
    conn:close()
end

-- 2026-12-01 10:00:00 UTC
local T = 1796119200
local map = { md5_a = "a", md5_b = "a" }

describe("nimbus stats page rows", function()
    before_each(function()
        removeDbs()
        seed({ { 1, 4, T, 30, 200 }, { 1, 5, T + 30, 40, 200 } })
    end)
    after_each(removeDbs)

    it("uploads each session with its page rows", function()
        local sessions = Stats.exportMonthlySessions(map, "2026-12")["2026-12"]
        assert.are.equal(1, #sessions)
        assert.are.equal(70, sessions[1].duration_sec)
        assert.are.same({ { 4, T, 30, 200 }, { 5, T + 30, 40, 200 } }, sessions[1].rows)
    end)

    it("leaves imported rows out of the upload", function()
        assert.is_true(Stats.recordImported({ { md5 = "md5_a", page = 5, start_time = T + 30 } }))
        local sessions = Stats.exportMonthlySessions(map, "2026-12")["2026-12"]
        assert.are.equal(30, sessions[1].duration_sec)
        assert.are.equal(1, #sessions[1].rows)
        local all = Stats.exportMonthlySessions(map)["2026-12"]
        assert.are.equal(1, #all[1].rows)
    end)

    it("exports nothing at all when the imported record is unreadable", function()
        local f = io.open(record_db, "wb")
        f:write(string.rep("not a database ", 100))
        f:close()
        assert.is_nil(Stats.exportMonthlySessions(map, "2026-12"))
    end)

    it("keeps rows from two copies of a book in separate sessions", function()
        local sessions = Stats.aggregateRows({
            { md5 = "md5_a", start_time = T, duration = 30, page = 1, total_pages = 10 },
            { md5 = "md5_b", start_time = T + 40, duration = 30, page = 2, total_pages = 10 },
        }, map)["2026-12"]
        assert.are.equal(2, #sessions)
        assert.are.equal(1, #sessions[1].rows)
        assert.are.equal("md5_b", sessions[2].partial_md5)
    end)

    it("replaces an uploaded session that has no rows yet", function()
        local old = { book_id = "a", start_time = T, duration_sec = 70 }
        local new = { book_id = "a", start_time = T, duration_sec = 70, rows = { { 4, T, 70, 200 } } }
        local merged, changed = Stats.mergeSessionLists({ old }, { new })
        assert.is_true(changed)
        assert.are.equal(1, #merged[1].rows)
        local _, again = Stats.mergeSessionLists(merged, { new })
        assert.is_false(again)
    end)
end)
