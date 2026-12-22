--[[--
nimbus_stats.lua
Reads KOReader's settings/statistics.sqlite3 and aggregates page_stat_data into
monthly Nimbus reading sessions (sessions/YYYY-MM.json), plus the import of other devices' reading. Each session
carries its page rows as { page, start_time, duration, total_pages }, which other devices add to
their own statistics.
--]]

local ok_ds, DataStorage = pcall(require, "datastorage")
local ok_sq3, SQ3 = pcall(require, "lua-ljsqlite3/init")

local Stats = {}

local SESSION_GAP_SEC = 300 -- 5 minutes gap starts a new reading session

-- Bump when the uploaded session format changes, so months already sent are sent again.
Stats.SHARD_FORMAT = "rows1"

local function getStatsDbPath()
    local base = (ok_ds and DataStorage and DataStorage.getDataDir and DataStorage:getDataDir()) or "."
    return base .. "/settings/statistics.sqlite3"
end

local function getImportedDbPath()
    local base = (ok_ds and DataStorage and DataStorage.getDataDir and DataStorage:getDataDir()) or "."
    return base .. "/settings/nimbus/stats_imported.sqlite3"
end

local IMPORTED_SCHEMA = [[
    CREATE TABLE IF NOT EXISTS %simported (
        md5 TEXT NOT NULL, page INTEGER NOT NULL, start_time INTEGER NOT NULL,
        UNIQUE (md5, start_time, page)
    )
]]

local function importedKey(md5, page, start_time)
    return tostring(md5) .. "|" .. tostring(tonumber(page)) .. "|" .. tostring(tonumber(start_time))
end

--- Records page rows that came from other devices, so they are never uploaded as this device's own.
-- Call this before adding them to statistics.sqlite3.
-- @param rows table[] array of { md5, page, start_time }
-- @return boolean whether every row was recorded
function Stats.recordImported(rows)
    if not ok_sq3 or not SQ3 then return false end
    local ok_open, conn = pcall(SQ3.open, getImportedDbPath())
    if not ok_open or not conn then return false end
    local ok = pcall(function()
        conn:exec(string.format(IMPORTED_SCHEMA, ""))
        conn:exec("BEGIN")
        local stmt = conn:prepare("INSERT OR IGNORE INTO imported (md5, page, start_time) VALUES (?, ?, ?)")
        for _, r in ipairs(rows or {}) do
            stmt:reset():bind(r.md5, tonumber(r.page), tonumber(r.start_time)):step()
        end
        stmt:close()
        conn:exec("COMMIT")
    end)
    conn:close()
    return ok
end

--- Returns the set of imported row keys from min_ts on, or nil if the record exists but is unreadable.
local function loadImportedKeys(min_ts)
    local path = getImportedDbPath()
    local f = io.open(path, "rb")
    if not f then return {} end
    f:close()

    local ok_open, conn = pcall(SQ3.open, path, "ro")
    if not ok_open or not conn then return nil end
    local keys = {}
    local ok = pcall(function()
        local stmt = conn:prepare("SELECT md5, page, start_time FROM imported WHERE start_time >= ?")
        stmt:bind(min_ts or 0)
        while true do
            local row = stmt:step()
            if not row then break end
            keys[importedKey(row[1], row[2], row[3])] = true
        end
        stmt:close()
    end)
    conn:close()
    return ok and keys or nil
end

--- Aggregates sorted page_stat_data rows into reading sessions.
-- @param rows table[] array of { md5, start_time, duration, page, total_pages }
-- @param md5_to_book_id table { [partial_md5] = book_id }
-- @return table { [YYYY-MM] = Session[] }
function Stats.aggregateRows(rows, md5_to_book_id)
    local by_month = {}
    local current = nil

    local function flushCurrent()
        if not current then return end
        local month = os.date("!%Y-%m", current.start_time)
        by_month[month] = by_month[month] or {}
        table.insert(by_month[month], {
            book_id = current.book_id,
            partial_md5 = current.partial_md5,
            start_time = current.start_time,
            duration_sec = math.max(1, current.duration_sec),
            pages_read = math.max(1, current.pages_read),
            start_percent = current.start_percent,
            end_percent = current.end_percent,
            rows = current.rows,
        })
        current = nil
    end

    for _, r in ipairs(rows or {}) do
        local book_id = (md5_to_book_id and md5_to_book_id[r.md5]) or nil
        if book_id and r.start_time then
            local ts = tonumber(r.start_time) or 0
            local dur = tonumber(r.duration) or 0
            local page = tonumber(r.page) or 0
            local total = tonumber(r.total_pages) or 0
            local pct = (total > 0) and math.min(1, math.max(0, page / total)) or 0

            local row = { page, ts, dur, total }

            -- Rows are filed under one md5 per session, so another copy of the book starts its own.
            if current
                and current.book_id == book_id
                and current.partial_md5 == r.md5
                and (ts - current.last_end_time) <= SESSION_GAP_SEC then
                current.duration_sec = current.duration_sec + dur
                current.last_end_time = ts + dur
                if page ~= current.last_page then
                    current.pages_read = current.pages_read + 1
                    current.last_page = page
                end
                current.end_percent = pct
                table.insert(current.rows, row)
            else
                flushCurrent()
                current = {
                    book_id = book_id,
                    partial_md5 = r.md5,
                    start_time = ts,
                    last_end_time = ts + dur,
                    duration_sec = dur,
                    pages_read = 1,
                    last_page = page,
                    start_percent = pct,
                    end_percent = pct,
                    rows = { row },
                }
            end
        end
    end
    flushCurrent()
    return by_month
end

-- Months are named in UTC, so they have to start at UTC midnight too. os.time() reads a date
-- table as local time, which would drop the first hours of each month west of Greenwich.
function Stats.getMonthStartTs(target_month)
    if type(target_month) ~= "string" then return nil end
    local y, m = target_month:match("^(%d%d%d%d)%-(%d%d)$")
    if not y or not m then return nil end
    y, m = tonumber(y), tonumber(m)
    -- Days since 1970-01-01, counting years from March so the leap day falls last.
    if m <= 2 then y = y - 1 end
    local era_days = 365 * y + math.floor(y / 4) - math.floor(y / 100) + math.floor(y / 400)
    local month_days = math.floor((153 * ((m + 9) % 12) + 2) / 5)
    return (era_days + month_days - 719468) * 86400
end

--- Returns a lightweight fingerprint string for the target month's stats, or nil if unavailable.
function Stats.getMonthFingerprint(target_month)
    if not ok_sq3 or not SQ3 then return nil end
    local db_path = getStatsDbPath()
    local f = io.open(db_path, "rb")
    if not f then return nil end
    f:close()

    local ok_open, conn = pcall(SQ3.open, db_path, "ro")
    if not ok_open or not conn then return nil end

    local min_ts = Stats.getMonthStartTs(target_month)
    local sql = min_ts
        and "SELECT COUNT(*), COALESCE(MAX(start_time), 0), COALESCE(SUM(duration), 0) FROM page_stat_data WHERE start_time >= ?"
        or "SELECT COUNT(*), COALESCE(MAX(start_time), 0), COALESCE(SUM(duration), 0) FROM page_stat_data"
    local fp = nil
    local ok_q, stmt = pcall(conn.prepare, conn, sql)
    if ok_q and stmt then
        if min_ts then stmt:bind(min_ts - SESSION_GAP_SEC) end
        local row = stmt:step()
        if row then
            fp = tostring(target_month or "all") .. ":" .. tostring(row[1]) .. ":" .. tostring(row[2]) .. ":" .. tostring(row[3])
        end
        stmt:close()
    end
    conn:close()
    return fp
end

--- The md5s of every book in KOReader's statistics, sorted. These are the books an import can add to.
-- @return table|nil nil when the statistics could not be read
function Stats.getOpenedBooks()
    if not ok_sq3 or not SQ3 then return nil end
    local db_path = getStatsDbPath()
    local f = io.open(db_path, "rb")
    if not f then return {} end
    f:close()
    local ok_open, conn = pcall(SQ3.open, db_path, "ro")
    if not ok_open or not conn then return nil end
    local found = {}
    local ok = pcall(function()
        local stmt = conn:prepare("SELECT DISTINCT md5 FROM book WHERE md5 IS NOT NULL ORDER BY md5")
        while true do
            local row = stmt:step()
            if not row then break end
            table.insert(found, row[1])
        end
        stmt:close()
    end)
    conn:close()
    return ok and found or nil
end

--- Lists the catalog books (by partial md5) with reading recorded before target_month, sorted.
function Stats.getHistoryBooks(md5_to_book_id, target_month)
    local found = {}
    local before_ts = Stats.getMonthStartTs(target_month)
    if not ok_sq3 or not SQ3 or not before_ts then return found end
    local db_path = getStatsDbPath()
    local f = io.open(db_path, "rb")
    if not f then return found end
    f:close()

    local ok_open, conn = pcall(SQ3.open, db_path, "ro")
    if not ok_open or not conn then return found end

    local ok_q, stmt = pcall(conn.prepare, conn, [[
        SELECT DISTINCT b.md5
        FROM page_stat_data p
        JOIN book b ON b.id = p.id_book
        WHERE p.start_time < ?
    ]])
    if ok_q and stmt then
        stmt:bind(before_ts)
        while true do
            local row = stmt:step()
            if not row then break end
            if row[1] and md5_to_book_id[row[1]] then
                table.insert(found, row[1])
            end
        end
        stmt:close()
    end
    conn:close()
    table.sort(found)
    return found
end

--- Merges an already uploaded month with a fresh export of it. Uploaded sessions the local database
-- no longer holds (after a reset or restore, say) are kept; ones the export covers are replaced.
-- @return table merged sessions, boolean whether they differ from the uploaded ones
function Stats.mergeSessionLists(uploaded, exported)
    local merged, changed = {}, false
    local known = {}
    for _, s in ipairs(uploaded or {}) do
        known[tostring(s.book_id) .. "|" .. tostring(s.start_time)] = s
    end
    for _, s in ipairs(exported or {}) do
        table.insert(merged, s)
        local old = known[tostring(s.book_id) .. "|" .. tostring(s.start_time)]
        if not old or tonumber(old.duration_sec) ~= tonumber(s.duration_sec)
            or #(old.rows or {}) ~= #(s.rows or {}) then
            changed = true
        end
    end
    for _, old in ipairs(uploaded or {}) do
        local start = tonumber(old.start_time) or 0
        local covered = false
        for _, s in ipairs(exported or {}) do
            if s.book_id == old.book_id and start >= s.start_time
                and start <= s.start_time + s.duration_sec + SESSION_GAP_SEC then
                covered = true
                if start ~= s.start_time then changed = true end
                break
            end
        end
        if not covered then table.insert(merged, old) end
    end
    table.sort(merged, function(a, b)
        return (tonumber(a.start_time) or 0) < (tonumber(b.start_time) or 0)
    end)
    return merged, changed
end

--- Exports monthly sessions from KOReader's statistics.sqlite3, leaving out imported rows.
-- Returns nil if the imported record can't be read, since uploading then could count reading twice.
function Stats.exportMonthlySessions(md5_to_book_id, target_month)
    if not ok_sq3 or not SQ3 then return {} end
    local db_path = getStatsDbPath()
    local f = io.open(db_path, "rb")
    if not f then return {} end
    f:close()

    local ok_open, conn = pcall(SQ3.open, db_path, "ro")
    if not ok_open or not conn then return {} end

    local min_ts = Stats.getMonthStartTs(target_month)
    local imported = loadImportedKeys(min_ts and (min_ts - SESSION_GAP_SEC))
    if not imported then
        conn:close()
        return nil
    end
    local rows = {}
    local sql = min_ts and [[
        SELECT b.md5, p.start_time, p.duration, p.page, p.total_pages
        FROM page_stat_data p
        JOIN book b ON b.id = p.id_book
        WHERE p.start_time >= ?
        ORDER BY b.md5 ASC, p.start_time ASC
    ]] or [[
        SELECT b.md5, p.start_time, p.duration, p.page, p.total_pages
        FROM page_stat_data p
        JOIN book b ON b.id = p.id_book
        ORDER BY b.md5 ASC, p.start_time ASC
    ]]
    local ok_q, stmt = pcall(conn.prepare, conn, sql)
    if ok_q and stmt then
        if min_ts then
            stmt:bind(min_ts - SESSION_GAP_SEC)
        end
        while true do
            local row = stmt:step()
            if not row then break end
            if not imported[importedKey(row[1], row[4], row[2])] then
                table.insert(rows, {
                    md5 = row[1],
                    start_time = tonumber(row[2]),
                    duration = tonumber(row[3]),
                    page = tonumber(row[4]),
                    total_pages = tonumber(row[5]),
                })
            end
        end
        stmt:close()
    end
    conn:close()

    local by_month = Stats.aggregateRows(rows, md5_to_book_id)
    if target_month then
        return { [target_month] = by_month[target_month] or {} }
    end
    return by_month
end

local WEB_DEVICE_PREFIX = "Web-Browser_"

--- Builds page rows for a web reader session, which only knows where it started and ended. The
-- result depends on nothing but the session, so every device builds the same rows.
function Stats.estimateRows(session)
    local start = tonumber(session.start_time)
    local duration = math.floor(tonumber(session.duration_sec) or 0)
    if not start or duration <= 0 then return {} end
    local function page(percent)
        return math.min(100, math.max(1, math.floor((tonumber(percent) or 0) * 100) + 1))
    end
    local first = page(session.start_percent)
    local span = math.max(1, page(session.end_percent) - first)
    local count = math.min(span, duration)
    local each = math.floor(duration / count)
    local rows = {}
    for i = 0, count - 1 do
        local dur = (i == count - 1) and (duration - each * i) or each
        rows[#rows + 1] = { first + math.floor(i * span / count), start + each * i, dur, 100 }
    end
    return rows
end

--- Adds other devices' reading to KOReader's statistics. Books this device has never opened are
-- left for a later sync. KOReader sessions without page rows are skipped: their device sends the
-- rows once it updates, and estimating them now would count that reading twice then.
-- @param sessions table[] sessions from the cloud, each with device_id set
-- @param md5_to_book_id table { [partial_md5] = book_id }
-- @return number seconds of reading added, or nil if the databases couldn't be updated
function Stats.importSessions(sessions, md5_to_book_id)
    if not ok_sq3 or not SQ3 then return nil end
    local db_path = getStatsDbPath()
    local f = io.open(db_path, "rb")
    if not f then return 0 end
    f:close()

    local ok_open, conn = pcall(SQ3.open, db_path)
    if not ok_open or not conn then return nil end

    local added, touched = 0, {}
    local ok = pcall(function()
        pcall(conn.rowexec, conn, "PRAGMA busy_timeout = 5000")
        -- Attached, so rows and the record of them are written in one transaction.
        conn:exec("ATTACH DATABASE '" .. getImportedDbPath():gsub("'", "''") .. "' AS nimbus")
        conn:exec(string.format(IMPORTED_SCHEMA, "nimbus."))
        conn:exec([[
            CREATE TABLE IF NOT EXISTS nimbus.estimated (
                md5 TEXT NOT NULL, start_time INTEGER NOT NULL, duration INTEGER NOT NULL,
                UNIQUE (md5, start_time)
            )
        ]])

        local local_books = {}
        local books = conn:prepare("SELECT id, md5 FROM book WHERE md5 IS NOT NULL ORDER BY last_open")
        while true do
            local row = books:step()
            if not row then break end
            local_books[row[2]] = tonumber(row[1])
        end
        books:close()

        -- A cloud book can be filed here under any of the md5s linked to it.
        local linked = {}
        for md5, book_id in pairs(md5_to_book_id or {}) do
            if local_books[md5] and (not linked[book_id] or md5 < linked[book_id]) then
                linked[book_id] = md5
            end
        end

        conn:exec("BEGIN")
        local function prepare(sql) return conn:prepare(sql) end
        local recorded = prepare("SELECT 1 FROM nimbus.imported WHERE md5 = ? AND page = ? AND start_time = ?")
        local record = prepare("INSERT OR IGNORE INTO nimbus.imported (md5, page, start_time) VALUES (?, ?, ?)")
        local present = prepare("SELECT 1 FROM page_stat_data WHERE id_book = ? AND page = ? AND start_time = ?")
        local insert = prepare("INSERT OR IGNORE INTO page_stat_data (id_book, page, start_time, duration, total_pages) VALUES (?, ?, ?, ?, ?)")
        local get_estimate = prepare("SELECT duration FROM nimbus.estimated WHERE md5 = ? AND start_time = ?")
        local set_estimate = prepare("INSERT OR REPLACE INTO nimbus.estimated (md5, start_time, duration) VALUES (?, ?, ?)")
        local window = prepare("SELECT page, start_time, duration FROM nimbus.imported JOIN page_stat_data USING (page, start_time) WHERE md5 = ? AND id_book = ? AND start_time >= ? AND start_time < ?")
        local remove = prepare("DELETE FROM page_stat_data WHERE id_book = ? AND page = ? AND start_time = ?")
        local forget = prepare("DELETE FROM nimbus.imported WHERE md5 = ? AND start_time >= ? AND start_time < ?")

        local function exists(stmt, a, b, c)
            local found = stmt:reset():bind(a, b, c):step() ~= nil
            stmt:reset()
            return found
        end

        -- Adds one row unless it was imported before (and perhaps deleted since).
        -- A row already here is left unrecorded, so a device's own reading is still uploaded.
        local function addRow(md5, id_book, row, estimated)
            local page, start, duration, total = tonumber(row[1]), tonumber(row[2]), tonumber(row[3]), tonumber(row[4])
            if not (page and start and duration and total) then return 0 end
            if exists(recorded, md5, page, start) then return 0 end
            local here = exists(present, id_book, page, start)
            -- Estimated rows can only be copies of an import, so those are recorded either way.
            if estimated or not here then record:reset():bind(md5, page, start):step() end
            if here then return 0 end
            insert:reset():bind(id_book, page, start, duration, total):step()
            touched[id_book] = true
            return duration
        end

        for _, s in ipairs(sessions or {}) do
            local md5 = type(s.partial_md5) == "string" and local_books[s.partial_md5] and s.partial_md5
                or linked[s.book_id]
            local id_book = md5 and local_books[md5]
            if id_book and type(s.rows) == "table" then
                for _, row in ipairs(s.rows) do
                    added = added + addRow(md5, id_book, row, false)
                end
            elseif id_book and tostring(s.device_id):sub(1, #WEB_DEVICE_PREFIX) == WEB_DEVICE_PREFIX then
                local rows = Stats.estimateRows(s)
                local start, duration = tonumber(s.start_time), math.floor(tonumber(s.duration_sec) or 0)
                if #rows > 0 then
                    local old = get_estimate:reset():bind(md5, start):step()
                    local old_duration = old and tonumber(old[1])
                    get_estimate:reset()
                    local replaced, wanted = 0, true
                    -- The web reader saves a session as it goes, so a longer one replaces its rows.
                    if old_duration and old_duration >= duration then
                        wanted = false
                    elseif old_duration then
                        local stale = {}
                        window:reset():bind(md5, id_book, start, start + old_duration)
                        while true do
                            local row = window:step()
                            if not row then break end
                            stale[#stale + 1] = { tonumber(row[1]), tonumber(row[2]), tonumber(row[3]) }
                        end
                        window:reset()
                        -- None left means they were deleted here, so they stay deleted.
                        wanted = #stale > 0
                        if wanted then
                            for _, row in ipairs(stale) do
                                remove:reset():bind(id_book, row[1], row[2]):step()
                                replaced = replaced + row[3]
                            end
                            forget:reset():bind(md5, start, start + old_duration):step()
                            touched[id_book] = true
                        end
                    end
                    if wanted then
                        local gained = 0
                        for _, row in ipairs(rows) do
                            gained = gained + addRow(md5, id_book, row, true)
                        end
                        added = added + math.max(0, gained - replaced)
                    end
                    if not old_duration or duration > old_duration then
                        set_estimate:reset():bind(md5, start, duration):step()
                    end
                end
            end
        end

        for _, stmt in ipairs({ recorded, record, present, insert, get_estimate, set_estimate, window, remove, forget }) do
            stmt:close()
        end

        -- KOReader keeps each book's totals, worked out from the rescaled page_stat view.
        for id_book in pairs(touched) do
            local id = string.format("%d", id_book)
            local seconds = conn:rowexec("SELECT sum(duration) FROM page_stat WHERE id_book = " .. id)
            if seconds then
                conn:exec("UPDATE book SET total_read_time = " .. string.format("%d", tonumber(seconds))
                    .. ", total_read_pages = (SELECT count(DISTINCT page) FROM page_stat WHERE id_book = " .. id
                    .. ") WHERE id = " .. id)
            end
        end
        conn:exec("COMMIT")
    end)
    if not ok then pcall(conn.exec, conn, "ROLLBACK") end
    conn:close()
    return ok and added or nil
end

return Stats
