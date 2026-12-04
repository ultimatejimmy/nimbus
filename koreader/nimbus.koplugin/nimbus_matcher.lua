--[[--
nimbus_matcher.lua
Resolves local book files to Nimbus catalog book_ids using priority matching:
1. Local book_links map (by_path)
2. Exact partial_md5
3. Exact sha256
4. Normalized (title, primary_author) or isbn fallback
--]]

local Settings = require("nimbus_settings")
local Hash = require("nimbus_hash")

local Matcher = {}

function Matcher.normalizeText(s)
    if not s then return "" end
    local out = tostring(s):lower()
    out = out:gsub("[%p%c]", " ")
    out = out:gsub("%s+", " "):gsub("^%s+", ""):gsub("%s+$", "")
    return out
end

-- "Last, First" and "First Last" name the same person.
local function authorKey(authors)
    local first = type(authors) == "table" and authors[1] or authors
    first = tostring(first or ""):match("^[^\n&;]*")
    local words = {}
    for word in Matcher.normalizeText(first):gmatch("%S+") do table.insert(words, word) end
    table.sort(words)
    return table.concat(words, " ")
end

local function cleanIsbn(isbn)
    local out = tostring(isbn or ""):gsub("[^%w]", ""):upper()
    return #out >= 10 and out or nil
end

--- Finds the cloud book a differing local copy belongs to, without asking anyone: by Calibre's id,
-- then ISBN, then title and author. A key only counts when exactly one cloud book has it.
-- @param props table { calibre_uuid, isbn, title, authors }
-- @return book_id|nil, method|nil
function Matcher.autoMatch(catalog, props)
    local books = (catalog and catalog.books) or {}
    local function only(test)
        local found
        for id, entry in pairs(books) do
            if not entry.deleted and test(entry) then
                if found then return nil, true end
                found = id
            end
        end
        return found, false
    end

    local checks = {}
    local uuid = props.calibre_uuid
    if type(uuid) == "string" and uuid ~= "" then
        table.insert(checks, { "calibre_uuid", function(e) return e.calibre_uuid == uuid end })
    end
    local isbn = cleanIsbn(props.isbn)
    if isbn then
        table.insert(checks, { "isbn", function(e) return cleanIsbn(e.isbn) == isbn end })
    end
    local title, author = Matcher.normalizeText(props.title), authorKey(props.authors)
    if title ~= "" and author ~= "" and author ~= "unknown" and author ~= "author unknown" then
        table.insert(checks, { "title_author", function(e)
            return Matcher.normalizeText(e.title) == title and authorKey(e.authors) == author
        end })
    end

    for _, check in ipairs(checks) do
        local id, several = only(check[2])
        if id then return id, check[1] end
        -- Guessing between several would risk mixing up two books' progress.
        if several then return nil end
    end
    return nil
end

--- Matches a file on this device, adding what Calibre recorded about it.
function Matcher.autoMatchFile(catalog, filepath, props)
    local ok, Organizer = pcall(require, "nimbus_organizer")
    local record = ok and Organizer.calibreRecord(filepath) or nil
    local function text(v) return type(v) == "string" and v ~= "" and v or nil end
    local identifiers = record and type(record.identifiers) == "table" and record.identifiers or {}
    return Matcher.autoMatch(catalog, {
        calibre_uuid = record and text(record.uuid),
        isbn = text(props.isbn) or text(identifiers.isbn),
        title = props.title,
        authors = props.authors,
    })
end

--- Resolves a local book against catalog.books.
-- @param filepath string
-- @param catalog table { books = { [id] = entry } }
-- @param doc_props table|nil optional { title, authors, isbn, partial_md5, sha256 }
-- @return book_id|nil, match_method|nil, candidates|nil
function Matcher.resolve(filepath, catalog, doc_props, opts)
    catalog = catalog or {}
    local books = catalog.books or {}
    doc_props = doc_props or {}
    opts = opts or {}

    -- 1. Local link map
    if filepath then
        local links = Settings.loadBookLinks()
        local linked_id = links.by_path[filepath]
        if linked_id and books[linked_id] and not books[linked_id].deleted then
            return linked_id, "linked"
        end
    end

    -- 2. partial_md5
    local pmd5 = doc_props.partial_md5 or (filepath and Hash.partialMD5(filepath))
    if pmd5 then
        for id, entry in pairs(books) do
            if not entry.deleted and entry.hashes and entry.hashes.partial_md5 == pmd5 then
                if filepath and not opts.defer_link then Settings.linkBook(filepath, id) end
                return id, "partial_md5"
            end
        end
    end

    -- 3. sha256 (only compute full-file SHA-256 on disk when explicitly allowed)
    local sha = doc_props.sha256 or (opts.allow_slow_sha256 and filepath and Hash.sha256File(filepath))
    if sha then
        for id, entry in pairs(books) do
            if not entry.deleted and entry.hashes and entry.hashes.sha256 == sha then
                if filepath and not opts.defer_link then Settings.linkBook(filepath, id) end
                return id, "sha256"
            end
        end
    end

    -- 4. Fallback candidates by ISBN or normalized (title, author)
    local candidates = {}
    local norm_title = Matcher.normalizeText(doc_props.title)
    local norm_author = Matcher.normalizeText(doc_props.authors)
    local isbn = doc_props.isbn and tostring(doc_props.isbn):gsub("[^%w]", "") or nil

    for id, entry in pairs(books) do
        if not entry.deleted then
            local entry_isbn = entry.isbn and tostring(entry.isbn):gsub("[^%w]", "") or nil
            if isbn and isbn ~= "" and entry_isbn == isbn then
                table.insert(candidates, { id = id, entry = entry, reason = "isbn" })
            elseif norm_title ~= "" and Matcher.normalizeText(entry.title) == norm_title then
                local entry_author = ""
                if type(entry.authors) == "table" and entry.authors[1] then
                    entry_author = Matcher.normalizeText(entry.authors[1])
                elseif type(entry.authors) == "string" then
                    entry_author = Matcher.normalizeText(entry.authors)
                end
                if norm_author == "" or entry_author == "" or norm_author:find(entry_author, 1, true) or entry_author:find(norm_author, 1, true) then
                    table.insert(candidates, { id = id, entry = entry, reason = "title_author" })
                end
            end
        end
    end

    return nil, nil, candidates
end

return Matcher
