--[[--
nimbus_stats.lua
Reads KOReader's settings/statistics.sqlite3 and aggregates page_stat_data into
monthly Nimbus reading sessions (sessions/YYYY-MM.json), plus optional safe import. Each session
carries its page rows as { page, start_time, duration, total_pages }, so other devices can add them
to their own statistics.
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
        conn:exec([[
            CREATE TABLE IF NOT EXISTS imported (
                md5 TEXT NOT NULL, page INTEGER NOT NULL, start_time INTEGER NOT NULL,
                UNIQUE (md5, start_time, page)
            )
        ]])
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

--- Safely imports remote sessions into KOReader's statistics.sqlite3 (idempotent).
function Stats.importRemoteSessions(sessions, catalog_books)
    if not ok_sq3 or not SQ3 or not sessions or #sessions == 0 then return 0 end
    local db_path = getStatsDbPath()
    local f = io.open(db_path, "rb")
    if not f then return 0 end
    f:close()

    local ok_open, conn = pcall(SQ3.open, db_path)
    if not ok_open or not conn then return 0 end

    local imported = 0
    local md5_to_id = {}
    local q_books, stmt_b = pcall(conn.prepare, conn, "SELECT id, md5 FROM book WHERE md5 IS NOT NULL")
    if q_books and stmt_b then
        while true do
            local row = stmt_b:step()
            if not row then break end
            md5_to_id[row[2]] = tonumber(row[1])
        end
        stmt_b:close()
    end

    pcall(conn.exec, conn, "BEGIN TRANSACTION")
    local ok_ins, ins_stmt = pcall(conn.prepare, conn,
        "INSERT OR IGNORE INTO page_stat_data (id_book, page, start_time, duration, total_pages) VALUES (?, ?, ?, ?, ?)")
    if ok_ins and ins_stmt then
        for _, s in ipairs(sessions) do
            local pmd5 = s.partial_md5
            if (not pmd5 or pmd5 == "") and catalog_books and catalog_books[s.book_id] and catalog_books[s.book_id].hashes then
                pmd5 = catalog_books[s.book_id].hashes.partial_md5
            end
            local id_book = pmd5 and md5_to_id[pmd5]
            if id_book and s.start_time and s.duration_sec then
                ins_stmt:reset()
                ins_stmt:bind(id_book, 1, tonumber(s.start_time), tonumber(s.duration_sec), 100)
                local ok_step = pcall(ins_stmt.step, ins_stmt)
                if ok_step then imported = imported + 1 end
            end
        end
        ins_stmt:close()
    end
    pcall(conn.exec, conn, "COMMIT")
    conn:close()
    return imported
end

return Stats
