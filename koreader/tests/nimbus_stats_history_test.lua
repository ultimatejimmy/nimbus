local helper = require("spec_helper")

local Sync = require("nimbus_sync")
local Stats = require("nimbus_stats")
local Cloud = require("nimbus_cloud")
local Http = require("nimbus_http")
local Settings = require("nimbus_settings")
local Hash = require("nimbus_hash")

local function session(book_id, start_time, duration)
    return { book_id = book_id, start_time = start_time, duration_sec = duration, pages_read = 1 }
end

describe("nimbus stats history upload", function()
    local originals, uploads, listing, remote, exported, history

    before_each(function()
        originals = {
            list = Cloud.listDir, up = Cloud.uploadString, down = Cloud.downloadString,
            books = Stats.getHistoryBooks, export = Stats.exportMonthlySessions,
        }
        uploads, listing, remote = {}, {}, {}
        history = { "md5_a" }
        exported = {
            ["2026-10"] = { session("a", 1000, 60) },
            ["2026-11"] = { session("a", 90000, 60) },
            ["2026-12"] = { session("a", 190000, 60) },
        }
        Sync.clearCachedCatalog()
        Stats.getHistoryBooks = function() return history end
        Stats.exportMonthlySessions = function() return exported end
        Cloud.listDir = function(_, cb) cb(true, listing) end
        Cloud.downloadString = function(rel, cb)
            local month = rel:match("(%d%d%d%d%-%d%d)%.json$")
            cb(remote[month] ~= nil, remote[month])
        end
        Cloud.uploadString = function(rel, body, _, cb)
            uploads[rel:match("(%d%d%d%d%-%d%d)%.json$")] = Http.jsonDecode(body)
            cb(true)
        end
    end)

    after_each(function()
        Cloud.listDir, Cloud.uploadString, Cloud.downloadString = originals.list, originals.up, originals.down
        Stats.getHistoryBooks, Stats.exportMonthlySessions = originals.books, originals.export
        Sync.clearCachedCatalog()
    end)

    it("starts each month at UTC midnight, whatever the local time zone", function()
        for _, month in ipairs({ "2024-02", "2024-03", "2026-01", "2026-12", "2027-03" }) do
            local ts = Stats.getMonthStartTs(month)
            assert.are.equal(month .. "-01 00:00:00", os.date("!%Y-%m-%d %H:%M:%S", ts))
        end
    end)

    it("counts files linked to a cloud book even when they differ from it", function()
        local orig_links, orig_md5 = Settings.loadBookLinks, Hash.partialMD5
        Settings.loadBookLinks = function()
            return { by_path = { ["/books/mine.epub"] = "a", ["/books/old.epub"] = "gone" } }
        end
        Hash.partialMD5 = function(path) return path == "/books/mine.epub" and "md5_local" or "md5_old" end
        local map = Sync.statsBookMap({
            books = {
                a = { hashes = { partial_md5 = "md5_cloud" } },
                gone = { deleted = true, hashes = { partial_md5 = "md5_gone" } },
            },
        })
        Settings.loadBookLinks, Hash.partialMD5 = orig_links, orig_md5
        assert.are.equal("a", map.md5_cloud)
        assert.are.equal("a", map.md5_local)
        assert.is_nil(map.md5_old)
        assert.is_nil(map.md5_gone)
    end)

    it("sends past months once and leaves the current month to the regular sync", function()
        assert.is_true(Sync.uploadStatsHistory("dev", { md5_a = "a" }, "2026-12"))
        assert.is_not_nil(uploads["2026-10"])
        assert.is_not_nil(uploads["2026-11"])
        assert.is_nil(uploads["2026-12"])
        uploads = {}
        Sync.uploadStatsHistory("dev", { md5_a = "a" }, "2026-12")
        assert.is_nil(next(uploads))
    end)

    it("sends only the month that just ended when the month changes", function()
        Sync.uploadStatsHistory("dev", { md5_a = "a" }, "2026-11")
        uploads = {}
        Sync.uploadStatsHistory("dev", { md5_a = "a" }, "2026-12")
        assert.is_nil(uploads["2026-10"])
        assert.is_not_nil(uploads["2026-11"])
    end)

    it("keeps uploaded sessions the local database no longer has", function()
        listing = { { name = "2026-10.json" } }
        remote["2026-10"] = Http.jsonEncode({ sessions = { session("a", 1000, 30), session("a", 5000, 45) } })
        Sync.uploadStatsHistory("dev", { md5_a = "a" }, "2026-12")
        local sent = uploads["2026-10"].sessions
        assert.are.equal(2, #sent)
        assert.are.equal(60, sent[1].duration_sec)
        assert.are.equal(5000, sent[2].start_time)
    end)

    it("does not overwrite a month it could not download, and retries later", function()
        listing = { { name = "2026-10.json" } }
        assert.is_false(Sync.uploadStatsHistory("dev", { md5_a = "a" }, "2026-12"))
        assert.is_nil(uploads["2026-10"])
        remote["2026-10"] = Http.jsonEncode({ sessions = {} })
        assert.is_true(Sync.uploadStatsHistory("dev", { md5_a = "a" }, "2026-12"))
        assert.is_not_nil(uploads["2026-10"])
    end)
end)
