--[[--
nimbus_import.lua
One-time import of books that are already in the user's cloud storage. Each book is copied into
the Nimbus folder as an ordinary Nimbus book; the folder it came from is only read. Mirrors
web/src/sync/importFolder.ts. The functions here block, so run them through Sync.runInBackground.
--]]

local Cloud = require("nimbus_cloud")
local Constants = require("nimbus_constants")
local Hash = require("nimbus_hash")
local Http = require("nimbus_http")
local Logger = require("nimbus_logger")
local Settings = require("nimbus_settings")
local Sync = require("nimbus_sync")

local Scan = {}

Scan.FORMAT_PREFERENCE = { "epub", "azw3", "mobi", "fb2", "pdf", "cbz" }

local FORMAT_RANK = {}
for i, ext in ipairs(Scan.FORMAT_PREFERENCE) do FORMAT_RANK[ext] = i end

--- True for a file name with a supported book format.
function Scan.FORMAT_RANK_OF(name)
    return FORMAT_RANK[(name:match("%.([^%.]*)$") or ""):lower()]
end

function Scan.cleanPath(path)
    local parts = {}
    for part in tostring(path or ""):gsub("\\", "/"):gmatch("[^/]+") do
        if part ~= "." and part ~= ".." then parts[#parts + 1] = part end
    end
    return table.concat(parts, "/")
end

local function within(path, dir)
    local p, d = path:lower(), dir:lower()
    return d == "" or p == d or p:sub(1, #d + 1) == d .. "/"
end

--- A folder to import from must not hold, or sit inside, the Nimbus folder.
function Scan.overlapsRoot(folder, nimbus_root)
    local s, r = Scan.cleanPath(folder), Scan.cleanPath(nimbus_root)
    return within(s, r) or within(r, s)
end

function Scan.isSkippedName(name)
    return name:sub(1, 1) == "." or name:lower():sub(-4) == ".sdr"
end

local function dirOf(path) return path:match("^(.*)/[^/]*$") or "" end
local function nameOf(path) return path:match("[^/]*$") end
local function extensionOf(name) return (name:match("%.([^%.]*)$") or ""):lower() end
local function stemOf(name) return name:match("^(.*)%.[^%.]*$") or name end

--- Picks one file per book out of a folder listing of { path, size, mtime }.
function Scan.selectBooks(files, folder)
    local root = Scan.cleanPath(folder)
    local sidecars, visible = {}, {}
    for _, f in ipairs(files) do
        if within(f.path, root) then
            local rel = root ~= "" and f.path:sub(#root + 2) or f.path
            local hidden = false
            for part in rel:gmatch("[^/]+") do
                if Scan.isSkippedName(part) then hidden = true end
            end
            if not hidden then visible[#visible + 1] = f end
        end
    end
    for _, f in ipairs(visible) do
        local name = nameOf(f.path):lower()
        if name == "metadata.opf" or name == "cover.jpg" then
            sidecars[dirOf(f.path) .. "/" .. name] = f.path
        end
    end

    local groups = {}
    for _, f in ipairs(visible) do
        local rank = FORMAT_RANK[extensionOf(nameOf(f.path))]
        if rank then
            local dir = dirOf(f.path)
            local key = sidecars[dir .. "/metadata.opf"] and dir or (dir .. "/" .. stemOf(nameOf(f.path)):lower())
            local best = groups[key]
            if not best or rank < best.rank or (rank == best.rank and f.path < best.file.path) then
                groups[key] = { file = f, rank = rank }
            end
        end
    end

    local books = {}
    for _, group in pairs(groups) do
        local f = group.file
        local dir = dirOf(f.path)
        local opf = sidecars[dir .. "/metadata.opf"]
        -- A Calibre book folder is not a shelf of its own.
        local shelf = opf and dirOf(dir) or dir
        -- Nor is a book folder from a Nimbus library ("Books/Author - Title [1a2b3c4d]").
        if not opf and nameOf(dir):match(" %[%x%x%x%x%x%x%x%x%x*%]$") and nameOf(dirOf(dir)) == "Books" then
            shelf = dirOf(dirOf(dir))
        end
        local relative = ""
        if within(shelf, root) then relative = shelf:sub(#root + 1):gsub("^/", "") end
        books[#books + 1] = {
            path = f.path,
            size = f.size,
            mtime = tostring(f.mtime or ""),
            format = extensionOf(nameOf(f.path)),
            relative_dir = relative,
            opf = opf,
            cover = opf and sidecars[dir .. "/cover.jpg"] or nil,
        }
    end
    table.sort(books, function(a, b) return a.path < b.path end)
    return books
end

local function trim(s)
    return (s:gsub("^%s+", ""):gsub("%s+$", ""))
end

function Scan.detailsFromPath(path)
    local stem = stemOf(nameOf(path)):gsub("_", " "):gsub("%s*%(%d+%)$", ""):gsub("%s+", " ")
    stem = trim(stem)
    local author, title = stem:match("^(.-) %- (.*)$")
    if author and author ~= "" then
        return { title = trim(title), authors = { trim(author) } }
    end
    return { title = stem ~= "" and stem or nameOf(path), authors = { "Unknown Author" } }
end

local function decodeXml(text)
    local function char(n)
        if n < 128 then return string.char(n) end
        if n < 2048 then return string.char(192 + math.floor(n / 64), 128 + n % 64) end
        if n < 65536 then
            return string.char(224 + math.floor(n / 4096), 128 + math.floor(n / 64) % 64, 128 + n % 64)
        end
        return string.char(240 + math.floor(n / 262144), 128 + math.floor(n / 4096) % 64,
            128 + math.floor(n / 64) % 64, 128 + n % 64)
    end
    text = text:gsub("&#x(%x+);", function(h) return char(tonumber(h, 16)) end)
        :gsub("&#(%d+);", function(d) return char(tonumber(d)) end)
        :gsub("&lt;", "<"):gsub("&gt;", ">"):gsub("&quot;", '"'):gsub("&apos;", "'"):gsub("&amp;", "&")
    return trim(text)
end

--- Reads the parts of a Calibre metadata.opf that Nimbus shows.
function Scan.parseOpf(xml)
    local function elements(tag)
        local out = {}
        for attrs, text in xml:gmatch("<dc:" .. tag .. "([^>]*)>(.-)</dc:" .. tag .. ">") do
            local value = decodeXml(text)
            if value ~= "" then out[#out + 1] = { attrs = attrs:lower(), text = value } end
        end
        return out
    end
    local function first(tag)
        local found = elements(tag)[1]
        return found and found.text or nil
    end
    local function calibre(name)
        for tag in xml:gmatch("<meta[%s][^>]*>") do
            if tag:find('name="calibre:' .. name .. '"', 1, true) then
                local content = tag:match('content="([^"]*)"')
                if content then return decodeXml(content) end
            end
        end
    end
    local function identifier(scheme)
        for _, e in ipairs(elements("identifier")) do
            if e.attrs:find('scheme="' .. scheme .. '"', 1, true) then return e.text end
        end
    end
    local function all(tag)
        local out = {}
        for _, e in ipairs(elements(tag)) do out[#out + 1] = e.text end
        return out
    end
    local series = calibre("series")
    if series == "" then series = nil end
    local index = tonumber(calibre("series_index") or "")
    return {
        title = first("title"),
        authors = all("creator"),
        series = series,
        series_index = (series and index and index > 0) and index or nil,
        isbn = identifier("isbn"),
        calibre_uuid = identifier("uuid"),
        language = first("language"),
        tags = all("subject"),
    }
end

local function folderPart(value, fallback)
    local clean = trim((value ~= "" and value or fallback):gsub('[\\/:*?"<>|]', "_"):gsub("%s+", " "))
    if clean == "" then clean = fallback end
    -- Cut at a character boundary so a UTF-8 name is never split.
    if #clean > 60 then
        local cut = 60
        while cut > 0 and clean:byte(cut + 1) >= 128 and clean:byte(cut + 1) < 192 do cut = cut - 1 end
        clean = trim(clean:sub(1, cut))
    end
    return clean
end


local Import = { Scan = Scan }

local function nowIso() return os.date("!%Y-%m-%dT%H:%M:%SZ") end

local function tmpPath(name)
    return Settings.getNimbusDir() .. "/import_" .. name .. ".tmp"
end

--- Why a folder cannot be imported, or nil.
function Import.problem(folder)
    if not Cloud.canImport() then return "unsupported" end
    if Scan.cleanPath(folder) == "" then return "no_folder" end
    if Scan.overlapsRoot(folder, Cloud.withRoot("")) then return "overlaps_root" end
end

--- One level of a folder for the folder browser: its subfolders and how many books it holds.
-- @return subdirs ({ name, path }), book_count; or nil, 0, error
function Import.listFolder(path)
    local ok, entries = false, nil
    Cloud.listAccountDir(path, function(ok_ls, res) ok, entries = ok_ls, res end)
    if not ok or type(entries) ~= "table" then return nil, 0, tostring(entries) end
    local subdirs, books = {}, 0
    local root = Cloud.withRoot(""):lower()
    for _, e in ipairs(entries) do
        local child = path == "" and e.name or (path .. "/" .. e.name)
        if not Scan.isSkippedName(e.name) then
            if e.is_dir then
                if child:lower() ~= root then subdirs[#subdirs + 1] = { name = e.name, path = child } end
            elseif FORMAT_RANK[(e.name:match("%.([^%.]*)$") or ""):lower()] then
                books = books + 1
            end
        end
    end
    table.sort(subdirs, function(a, b) return a.name:lower() < b.name:lower() end)
    return subdirs, books
end

--- Every file under a folder.
local function listFiles(root, on_folder)
    local files, calibre = {}, false
    local skip = Cloud.withRoot(""):lower()
    local queue, head = { root }, 1
    while queue[head] do
        local dir = queue[head]
        head = head + 1
        local ok, entries = false, nil
        Cloud.listAccountDir(dir, function(ok_ls, res) ok, entries = ok_ls, res end)
        if not ok or type(entries) ~= "table" then return nil, tostring(entries) end
        if on_folder then on_folder(head - 1) end
        for _, e in ipairs(entries) do
            local path = dir == "" and e.name or (dir .. "/" .. e.name)
            if not Scan.isSkippedName(e.name) and path:lower() ~= skip then
                if e.is_dir then
                    queue[#queue + 1] = path
                else
                    if e.name == "metadata.db" then calibre = true end
                    files[#files + 1] = { path = path, size = e.size, mtime = e.mtime }
                end
            end
        end
        Sync.yieldIfNeeded()
    end
    return files, calibre
end

local function loadCatalog()
    local ok, catalog = false, nil
    Sync.loadCatalog(function(ok_cat, res) ok, catalog = ok_cat, res end,
        { use_cache_if_unchanged = false, skip_dedup_save = true })
    if not ok or type(catalog) ~= "table" then return nil, tostring(catalog) end
    catalog.books = catalog.books or {}
    return catalog
end

--- Looks through a folder and works out what an import would bring in. Changes nothing.
-- @return plan { folder, calibre, books, already_imported, bytes }, or nil and an error
function Import.plan(folder, on_folder)
    local root = Scan.cleanPath(folder)
    local files, calibre = listFiles(root, on_folder)
    if not files then return nil, calibre end
    local catalog, err = loadCatalog()
    if not catalog then return nil, err end
    local imported = {}
    for _, e in pairs(catalog.books) do
        if not e.deleted and e.imported_from then
            imported[e.imported_from .. "|" .. tostring(e.size_bytes)] = true
        end
    end
    local books, already, bytes = {}, 0, 0
    for _, b in ipairs(Scan.selectBooks(files, root)) do
        if imported[b.path .. "|" .. tostring(b.size)] then
            already = already + 1
        else
            books[#books + 1] = b
            bytes = bytes + (tonumber(b.size) or 0)
        end
    end
    return { folder = root, calibre = calibre, books = books, already_imported = already, bytes = bytes }
end

--- partial_md5 from small ranged reads, so a book Nimbus already has is never downloaded.
local function remotePartialMd5(book)
    local read, err = nil, nil
    Cloud.openAccountReader(book.path, function(ok, res)
        if ok then read = res else err = res end
    end)
    if not read then return nil, err end
    local parts = {}
    for _, offset in ipairs(Hash.PARTIAL_MD5_OFFSETS) do
        if offset >= book.size then break end
        local ok, data = false, nil
        read(offset, math.min(1024, book.size - offset), function(ok_dl, res) ok, data = ok_dl, res end)
        if not ok then return nil, data end
        parts[#parts + 1] = data
    end
    -- The MD5 of the samples joined is the same as feeding them in one by one.
    return Hash.md5Hex(table.concat(parts))
end

local function downloadText(path)
    local dest = tmpPath("text")
    local ok = false
    Cloud.downloadAccountFile(path, dest, function(ok_dl) ok = ok_dl end)
    if not ok then return nil end
    local f = io.open(dest, "rb")
    local text = f and f:read("*a")
    if f then f:close() end
    os.remove(dest)
    return text
end

--- Shrinks a cover to 400px wide and stores it as cover.jpg in a Nimbus book folder.
local function storeCover(folder, image_path)
    local ok_ri, RenderImage = pcall(require, "ui/renderimage")
    if not ok_ri then return false end
    local ok, bb = pcall(RenderImage.renderImageFile, RenderImage, image_path, false)
    if not ok or not bb then return false end
    local w, h = bb:getWidth(), bb:getHeight()
    if w > 400 then
        local scaled = RenderImage:scaleBlitBuffer(bb, 400, math.floor(h * 400 / w), false)
        if scaled ~= bb then bb:free() end
        bb = scaled
    end
    local dest = tmpPath("cover") .. ".jpg"
    local wrote = pcall(function() assert(bb:writeToFile(dest, "jpg", 85)) end)
    bb:free()
    if not wrote then return false end
    local uploaded = false
    Cloud.uploadFile(folder .. "/cover.jpg", dest, function(ok_up) uploaded = ok_up end)
    os.remove(dest)
    return uploaded
end

--- Title, authors and language from inside a downloaded book.
local function readFileProps(path)
    local ok, props = pcall(function()
        local DocumentRegistry = require("document/documentregistry")
        local doc = DocumentRegistry:openDocument(path)
        if not doc then return nil end
        if doc.loadDocument then doc:loadDocument(false) end -- metadata only
        local found = doc:getProps()
        doc:close()
        return found
    end)
    return ok and props or nil
end

--- Imports one book. known is a set of partial_md5 values Nimbus already has.
-- on_step(fraction) follows how far through the book it is.
-- @return entry; or nil, "already" for a book Nimbus already has; or nil and an error
function Import.importBook(book, plan, known, on_step)
    on_step = on_step or function() end
    local md5, err = remotePartialMd5(book)
    if not md5 then return nil, "could not read: " .. tostring(err) end
    if known[md5] then return nil, "already" end
    on_step(0.2)

    local details = Scan.detailsFromPath(book.path)
    local source = "filename"
    if book.opf then
        local xml = downloadText(book.opf)
        local ok_p, read = pcall(Scan.parseOpf, xml or "")
        if ok_p and read and read.title then
            for key, value in pairs(read) do
                if key ~= "authors" then details[key] = value end
            end
            if read.authors and #read.authors > 0 then details.authors = read.authors end
            source = "opf"
        end
    end

    local filename = nameOf(book.path)
    local title = details.title or filename
    local authors = details.authors or { "Unknown Author" }
    local cover_image, local_copy = nil, nil

    if book.cover then
        local image = tmpPath("sidecar")
        local ok_dl = false
        Cloud.downloadAccountFile(book.cover, image, function(ok) ok_dl = ok end)
        if ok_dl then cover_image = image end
    end

    if not book.opf or not cover_image then
        -- Without Calibre's details and cover, the book itself is read for them.
        local_copy = tmpPath("book") .. "." .. book.format
        local ok_dl, dl_err = false, nil
        Cloud.downloadAccountFile(book.path, local_copy, function(ok, e) ok_dl, dl_err = ok, e end)
        if not ok_dl then
            if cover_image then os.remove(cover_image) end
            return nil, "could not download: " .. tostring(dl_err)
        end
        if source == "filename" then
            local props = readFileProps(local_copy) or {}
            if type(props.title) == "string" and props.title ~= "" then
                title = props.title
                source = "file"
                if type(props.authors) == "string" and props.authors ~= "" then
                    authors = {}
                    for name in props.authors:gmatch("[^\n]+") do authors[#authors + 1] = name end
                end
                if type(props.language) == "string" and props.language ~= "" then details.language = props.language end
            end
        end
        if not cover_image then
            local cover = tmpPath("filecover") .. ".jpg"
            if require("nimbus_covers").extractLocalCoverToFile(local_copy, cover, nil, true) then cover_image = cover end
        end
    end

    on_step(0.5)

    -- The folder is named once the real title and author are known.
    local id = Hash.generateBookId()
    local folder = string.format("Books/%s - %s [%s]", folderPart(authors[1], "Unknown"), folderPart(title, "Untitled"), id)
    local has_cover = false
    if cover_image then
        has_cover = storeCover(folder, cover_image)
        os.remove(cover_image)
    end
    if local_copy then
        local ok_up, up_err = false, nil
        Cloud.uploadFile(folder .. "/" .. filename, local_copy, function(ok, e) ok_up, up_err = ok, e end)
        os.remove(local_copy)
        if not ok_up then return nil, "could not copy: " .. tostring(up_err) end
    else
        local ok_cp, cp_err = false, nil
        Cloud.copyIntoNimbus(book.path, folder .. "/" .. filename, tmpPath("copy"), function(ok, e) ok_cp, cp_err = ok, e end)
        if not ok_cp then return nil, "could not copy: " .. tostring(cp_err) end
    end

    on_step(0.9)

    local now = nowIso()
    local entry = {
        id = id,
        title = title,
        authors = authors,
        series = details.series,
        series_index = details.series_index,
        -- An empty list would be written as {}, which the web app does not expect.
        tags = (details.tags and #details.tags > 0) and details.tags or nil,
        language = details.language,
        isbn = details.isbn,
        calibre_uuid = details.calibre_uuid,
        metadata_source = source,
        folder = folder,
        filename = filename,
        -- Calibre sorts its books into a folder per author, which is no use as a library folder.
        relative_dir = book.opf and "" or book.relative_dir,
        format = Constants.SUPPORTED_FORMATS[book.format] and book.format or "epub",
        size_bytes = book.size,
        has_cover = has_cover,
        cover_etag = has_cover and ("v2_" .. tostring(os.time())) or nil,
        hashes = { partial_md5 = md5 },
        imported_from = book.path,
        added_at = now,
        updated_at = now,
        deleted = false,
    }
    Cloud.uploadString(folder .. "/metadata.json", Http.jsonEncode(entry), "application/json", function() end)
    known[md5] = true
    return entry
end

--- Imports some of a plan's books and saves them to the catalog in one write.
-- on_progress(i, fraction) says how far through book i of the plan it is.
-- @return { imported = n, already = n, failed = { {path, error} }, entries = {...} }
function Import.importBatch(plan, first, last, on_progress)
    local result = { imported = 0, already = 0, failed = {}, entries = {} }
    local catalog, err = loadCatalog()
    if not catalog then
        for i = first, last do result.failed[#result.failed + 1] = { path = plan.books[i].path, error = err } end
        return result
    end
    local known = {}
    for _, e in pairs(catalog.books) do
        if not e.deleted and e.hashes and e.hashes.partial_md5 then known[e.hashes.partial_md5] = true end
    end
    for i = first, last do
        local book = plan.books[i]
        local function step(fraction)
            if on_progress then on_progress(i, fraction) end
        end
        step(0)
        local ok, entry, why = pcall(Import.importBook, book, plan, known, step)
        step(1)
        if ok and entry then
            result.entries[#result.entries + 1] = entry
            result.imported = result.imported + 1
        elseif ok and why == "already" then
            result.already = result.already + 1
        else
            local reason = ok and why or entry
            Logger.warn("Import failed for " .. book.path .. ": " .. tostring(reason))
            result.failed[#result.failed + 1] = { path = book.path, error = tostring(reason) }
        end
        Sync.yieldIfNeeded()
    end
    if #result.entries > 0 then
        -- Saved on a freshly loaded catalog so other devices' changes stay.
        local fresh = loadCatalog() or catalog
        for _, entry in ipairs(result.entries) do fresh.books[entry.id] = entry end
        local ok_save, save_err = false, nil
        Sync.saveCatalog(fresh, function(ok_s, e) ok_save, save_err = ok_s, e end)
        if ok_save then
            local _, progress = Sync.loadCachedCatalog()
            Sync.saveCachedCatalog(fresh, progress, { catalog_etag = false })
        else
            for _, entry in ipairs(result.entries) do
                result.failed[#result.failed + 1] = { path = entry.imported_from, error = tostring(save_err) }
            end
            result.imported, result.entries = 0, {}
        end
    end
    return result
end

return Import
