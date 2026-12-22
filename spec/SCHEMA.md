# Nimbus Cloud Storage & Sync Specification (Schema v1)

This document defines the canonical cloud folder layout, hashing algorithms, JSON schemas, and deterministic cross-client merge rules for **Nimbus** across:
- **KOReader** (`nimbus.koplugin` — Lua)
- **Calibre** (`nimbus-calibre` — Python)
- **Web App / PWA** (`nimbus-web` — TypeScript)

All three clients **must** produce bit-identical hashes and identical merge outputs against the golden test vectors in `spec/fixtures/`.

---

## 1. Cloud Folder Layout

Under the user-configured root directory (default: `/Nimbus`):

```text
/Nimbus/
├── Books/
│   └── <Author> - <Title> [<book_id>]/
│       ├── <Filename>.<ext>                  # Supported: epub, pdf, cbz, mobi, azw3, fb2
│       ├── cover.jpg                         # Optional JPEG thumbnail (max 400px wide)
│       ├── cover_original.jpg                # Optional: the cover before it was changed in the web app
│       └── metadata.json                     # Per-book metadata snapshot
└── _sync/
    ├── schema_version.json                   # { "version": 1, "min_client": "0.1.0" }
    ├── catalog.json                          # Single-file library index of all books
    ├── library.json                          # Optional: { "name": "Fiction", "updated_at": 1796400000 }
    └── devices/
        └── <device_slug>/                    # e.g., "Kobo-Libra-2_9f2a"
            ├── device.json                   # Device identity, platform, last_sync_at
            ├── progress.json                 # Map: book_id -> latest position & status
            ├── annotations.json              # Map: book_id -> array of highlights/notes/tombstones
            ├── bookinfo.json                 # Map: book_id -> rating/review/details/cover records
            ├── goals.json                    # Web app: reading goals, newest updated_at wins
            ├── home.json                     # Web app: home screen modules and their styles, newest updated_at wins
            ├── covers/                       # Custom cover images named <book_id>.<ext>
            ├── xray/                         # X-Ray plugin data named <book_id>.json
            └── sessions/
                └── YYYY-MM.json              # Monthly reading sessions shard
```

### Write-Ownership Invariant (Zero Write-Write Collisions)
- **Device Shards (`_sync/devices/<device_slug>/...`)**: A client **only** writes to its own `<device_slug>` directory and **reads** from all sibling device directories. Offline devices can never overwrite each other's progress, annotations, or reading sessions.
- **Book Folders (`Books/...`)**: Created/updated when a book is uploaded or its metadata/cover is updated.
- **Library Name (`_sync/library.json`)**: The name a user gave this library, written when an account is added or renamed (newest wins). Clients only use it to suggest a name when the folder is added as an account; it never renames one.
- **Catalog (`_sync/catalog.json`)**: Updated via read-merge-write whenever a book is added, edited, or soft-deleted (`deleted: true`).
- **Library Folders (`relative_dir`)**: Virtual folders stored per catalog entry; moving a book rewrites only the catalog. `relative_dir_set_at` marks a folder chosen on purpose, so clients must not fill in an empty value from a local path or series name.

---

## 2. Book Identity & Hashing (`partial_md5`)

### `book_id`
- An immutable 8-character lowercase alphanumeric identifier (e.g. `a1b2c3d4`, derived from random UUID prefix or content hash prefix).
- Once assigned, `book_id` **never changes**, even if the book's title, author, or folder name is edited in Calibre or the Web App.

### `partial_md5` (KOReader `util.partialMD5` Parity)
To match KOReader's `util.partialMD5` (`frontend/util.lua`) bit-for-bit across Lua, Python, and TypeScript:
1. Open the ebook file in binary read mode.
2. Initialize an MD5 hasher.
3. Read up to `1024` bytes at each of the following byte offsets (in order), feeding any non-empty read into the MD5 hasher and stopping as soon as a seek/read yields EOF (`0` bytes):
   - `0`
   - `1024` (`1024 << 0`)
   - `4096` (`1024 << 2`)
   - `16384` (`1024 << 4`)
   - `65536` (`1024 << 6`)
   - `262144` (`1024 << 8`)
   - `1048576` (`1024 << 10`)
   - `4194304` (`1024 << 12`)
   - `16777216` (`1024 << 14`)
   - `67108864` (`1024 << 16`)
   - `268435456` (`1024 << 18`)
   - `1073741824` (`1024 << 20`)
4. Output lowercase 32-character hexadecimal MD5 digest.

*(Note: In KOReader's LuaJIT `for i = -1, 10`, `bit.lshift(1024, 2 * -1)` wraps 5-bit shift count `-2` to `30`, evaluating `1024 << 30` in 32-bit as `0`. Explicitly starting at offset `0` followed by `1024 << (2 * i)` for `i = 0..10` produces identical behavior in Python, TypeScript, and Lua.)*

### `sha256`
Standard lowercase 64-character hexadecimal SHA-256 digest of the entire ebook file.

### Book Matching Priority Order
1. Local linked `book_id` (stored in client's local link map / Calibre `nimbus:<book_id>` identifier / IndexedDB).
2. Exact match on `hashes.partial_md5`.
3. Exact match on `hashes.sha256`.
4. Fallback candidate match on normalized `(title, primary_author)` or `isbn` (prompting user to confirm link).

---

## 3. Deterministic Merge Rules

### A. Reading Progress (`progress.json`)
Given all device progress maps `{ device_id -> { books: { book_id -> ProgressRecord } } }`:
- For each `book_id`, collect all non-null `ProgressRecord` entries across all devices.
- Select the winner by:
  1. Highest `updated_at` (Unix epoch seconds, integer).
  2. Tie-breaker: highest `percent` (float `0.0 .. 1.0`).
  3. Tie-breaker: lexicographically greatest `device_id`.

#### Cross-Engine Position Resolution
- **KOReader → KOReader**: Prefer exact `xpointer` (reflowable) or `page` (fixed-layout PDF/CBZ).
- **Web → Web**: Prefer exact `cfi` (EPUB) or `page` (PDF/CBZ).
- **KOReader ↔ Web**: Use `percent` to seek to the approximate location, then search nearby text for `text_anchor` (a normalized ~40-character snippet around the reading position) to snap to the exact paragraph.

### B. Annotations & Highlights (`annotations.json`)
Each annotation has a stable `id` (e.g. `ann_<10hex>`). If an annotation is imported without an `id`, compute a deterministic ID:
`ann_` + first 10 hex chars of `sha256(book_id + "|" + normalized_text + "|" + (pos0 || cfi_range || round(percent, 4)))`.

Given all device annotation maps `{ device_id -> { books: { book_id -> Annotation[] } } }`:
- For each `book_id`, group all annotation records across all devices by `annotation.id`.
- For each `id`, select the record with:
  1. Highest `updated_at` (Unix epoch seconds).
  2. Tie-breaker: `deleted == true` wins if `updated_at` is equal (safe tombstone propagation).
  3. Tie-breaker: record with non-empty `note`, then lexicographically greatest `device_id`.
- KOReader also writes `drawer` (highlight style), `text_edited`, and for PDFs `pdf` (`page`, `pos0`, `pos1`, `pboxes`, and for multi-page highlights `ext`, a list of `page`, `pos0`, `pos1`, `pboxes`) in place of the `pos0`/`pos1` strings. Other clients keep these fields as they are.
- Tombstone records (`"deleted": true`) are retained in the merged state so deletions propagate to offline devices, and filtered out when displaying active highlights in the UI.
- Sort active annotations for a book by `percent` ascending, then `created_at` ascending, then `id` ascending.

### C. Reading Sessions (`sessions/YYYY-MM.json`)
Given all session records across all devices and months:
- Deduplicate by composite key `(device_id, book_id, start_time)`.
  - If an identical key appears more than once, keep the record with the largest `duration_sec` (then `pages_read`).
- Sort merged sessions by `start_time` ascending, then `book_id` ascending, then `device_id` ascending.

### D. Ratings, Reviews, Covers & Details (`bookinfo.json`)
Written by the KOReader plugin, the web app and Calibre: `{ version, device_id, updated_at, books: { <book_id>: { <field>: record } } }`.
- Fields are `rating` (1-5), `note` (review text), `details` (the custom `title`, `authors`, `series`, `series_index`, `language`, `keywords`, `description`) and `cover` (`{ ext, sha256 }`).
- A record is `{ updated_at, value }`, or `{ updated_at, removed: true }`.
- Each field of each book merges on its own: the newest `updated_at` wins, ties go to the greater `device_id`.
- A cover's image is at `_sync/devices/<device_slug>/covers/<book_id>.<ext>` of the device whose record wins.

**Latest change wins.** Details and covers can also change in the catalog, so a catalog entry records when that happened:
- `details_updated_at` and `cover_updated_at` (Unix seconds) are compared with the winning record of that field. The newer one is shown. A client saving a change uses a time later than both.
- `details_sig` and `cover_sig` are written by the web app: a fingerprint of the details, and the `cover_etag`, as of that time. If the entry no longer matches, a client that does not write these times changed it since, and the entry's `updated_at` is used instead.
- `details_original` and `cover_original` (whether there was a cover before; if so it is kept as `cover_original.jpg`) let the web app undo its edits.
- Calibre sets both times when it sends a book, and removes the `_sig` and `_original` fields it replaces. If a device already has a record for the book, Calibre also writes a newer one to its own `bookinfo.json`, because KOReader follows those records. It asks first when it would replace a newer change.
- The book file itself is never changed.
- An entry with `details_original` was edited by hand, so matching titles, authors or ISBNs do not make it a duplicate of another book. Only the file's hashes, name and size, its Calibre id or its folder do.

Sidecar files themselves are never uploaded.

### E. X-Ray Data (`xray/<book_id>.json`)

Written by the KOReader plugin when the separate X-Ray plugin has data for a book, and only read by the web reader.

- `toc` is KOReader's flattened table of contents as `{ title, percent }`. Every `chapter_index` (1-based) refers to it.
- `characters`, `locations`, `terms` and `historical_figures` hold the entries. `visible_from`, `alias_visible_from` and `states[]` say where in the book each part may be shown. Without `visible_from` an entry is visible from the start.
- The newest `updated_at` wins. Files from other devices only add names it lacks, and only when their `toc` titles match.

---

## 4. Importing Books Already in the Cloud

The web app can import a folder of books that is already in the user's cloud storage, such as a Calibre library. Each book is copied into `Books/` as an ordinary book (copied inside the cloud where the provider allows, otherwise through the browser); the folder it came from is only read. Not offered on Google Drive, where `drive.file` cannot see files Nimbus did not create.

- `imported_from` (catalog): the original file, relative to the cloud account root. A later import skips a file whose path and size match a live entry, and any file whose `partial_md5` is already in the catalog.
- Details come from Calibre's `metadata.opf` and `cover.jpg` beside the book when present, otherwise from the book file, otherwise from the file name.
- Books with a Calibre `metadata.opf` get an empty `relative_dir`, since Calibre sorts books into one folder per author. Other books keep the subfolder they were in as their library folder.
