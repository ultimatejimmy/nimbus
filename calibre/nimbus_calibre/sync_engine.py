"""Nimbus Calibre sync engine (push books/covers/metadata & pull progress/highlights)."""

import datetime
import hashlib
import html
import os
import re
import time
from typing import Any, Dict, List, Optional, Tuple

from .cloud import RootPrefixedFS
from .cloud.base import CloudNotFoundError
from .hasher import generate_book_id, partial_md5, sha256_file
from .merge import merge_annotations, merge_book_info, merge_progress
from .templates import format_book_path

SCHEMA_VERSION = 1
PREFERRED_FORMATS = ("epub", "pdf", "cbz", "mobi", "azw3", "fb2")


def utc_now_iso() -> str:
    return datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def sanitize_folder_part(val: str, fallback: str = "Unknown") -> str:
    s = re.sub(r'[\\/:*?"<>|]', "_", str(val or fallback))
    s = re.sub(r"\s+", " ", s).strip()
    return (s or fallback)[:60]


def read_library_name(fs: RootPrefixedFS) -> str:
    """The name another device gave the library in this folder, or an empty string."""
    try:
        data = fs.download_json("_sync/library.json")
        name = data.get("name") if isinstance(data, dict) else None
        return name.strip() if isinstance(name, str) else ""
    except Exception:
        return ""


def write_library_name(fs: RootPrefixedFS, name: str) -> None:
    fs.upload_json("_sync/library.json", {"name": name, "updated_at": int(time.time())})


def load_or_init_catalog(fs: RootPrefixedFS, device_id: str) -> Dict[str, Any]:
    try:
        cat = fs.download_json("_sync/catalog.json")
        if isinstance(cat, dict) and isinstance(cat.get("books"), dict):
            return cat
    except CloudNotFoundError:
        pass
    return {
        "version": SCHEMA_VERSION,
        "updated_at": utc_now_iso(),
        "updated_by": device_id,
        "books": {},
    }


def save_catalog(fs: RootPrefixedFS, catalog: Dict[str, Any], device_id: str) -> None:
    catalog["version"] = SCHEMA_VERSION
    catalog["updated_at"] = utc_now_iso()
    catalog["updated_by"] = device_id
    fs.upload_json("_sync/catalog.json", catalog)


def _norm_key(val: Optional[str]) -> str:
    return re.sub(r"[^a-z0-9]+", "", str(val or "").lower())


def resolve_book_id(
    catalog: Dict[str, Any],
    pmd5: str,
    sha: str,
    existing_id: Optional[str] = None,
    book_meta: Optional[Dict[str, Any]] = None,
) -> Optional[str]:
    books = catalog.get("books") or {}
    if existing_id and existing_id in books and not books[existing_id].get("deleted"):
        return existing_id
    for bid, entry in books.items():
        if entry.get("deleted"):
            continue
        hashes = entry.get("hashes") or {}
        if pmd5 and hashes.get("partial_md5") == pmd5:
            return bid
        if sha and hashes.get("sha256") == sha:
            return bid

    if book_meta:
        cuuid = str(book_meta.get("calibre_uuid") or "").strip()
        isbn = _norm_key(book_meta.get("isbn"))
        title_k = _norm_key(book_meta.get("title"))
        authors = book_meta.get("authors") or []
        if isinstance(authors, str):
            authors = [authors]
        author_k = _norm_key(authors[0] if authors else "")

        for bid, entry in books.items():
            if entry.get("deleted"):
                continue
            if cuuid and entry.get("calibre_uuid") == cuuid:
                return bid
            if isbn and len(isbn) >= 10 and _norm_key(entry.get("isbn")) == isbn:
                return bid
            if title_k and author_k:
                e_authors = entry.get("authors") or []
                if isinstance(e_authors, str):
                    e_authors = [e_authors]
                e_author_k = _norm_key(e_authors[0] if e_authors else "")
                if _norm_key(entry.get("title")) == title_k and e_author_k == author_k:
                    return bid
    return None


def compute_cover_etag(cover_bytes: Optional[bytes]) -> Optional[str]:
    """Return a deterministic Calibre v2 cover ETag from cover bytes, or None if empty."""
    if not cover_bytes:
        return None
    digest = hashlib.sha256(cover_bytes).hexdigest()[:12]
    return f"v2_cal_{digest}"


def _keep_folder_choice(entry: Dict[str, Any], prev: Dict[str, Any], folder_template: str) -> None:
    """Keep the mark of a folder chosen in the web app, unless a folder template decides it."""
    if not folder_template and prev.get("relative_dir_set_at"):
        entry["relative_dir_set_at"] = prev["relative_dir_set_at"]


def _keep_unknown_fields(entry: Dict[str, Any], prev: Dict[str, Any]) -> Dict[str, Any]:
    """Fields written by other apps (such as `imported_from`) survive an update from Calibre."""
    kept = {k: v for k, v in prev.items() if k not in entry and k != "relative_dir_set_at"}
    return {**kept, **entry}


BookInfo = Dict[str, Dict[str, Dict[str, Any]]]


def pull_book_info(fs: RootPrefixedFS) -> BookInfo:
    """The newest details, cover, rating and review of each book from every device."""
    shards = []
    for dev in fs.list_dir("_sync/devices"):
        if not dev.is_dir:
            continue
        try:
            shard = fs.download_json(f"_sync/devices/{dev.name}/bookinfo.json")
        except CloudNotFoundError:
            continue
        if isinstance(shard, dict):
            shards.append({**shard, "device_id": dev.name})
    return merge_book_info(shards)


def _edit_record(entry: Dict[str, Any], info: Optional[Dict[str, Any]], field: str) -> Optional[Dict[str, Any]]:
    """The record of a change made on a device since the catalog was last written, if any."""
    rec = (info or {}).get(field)
    if rec and rec["updated_at"] > (entry.get(f"{field}_updated_at") or 0):
        return rec
    return None


def _shown_details(entry: Dict[str, Any], rec: Optional[Dict[str, Any]]) -> Dict[str, Any]:
    """Details as Nimbus shows them: the catalog's, with what a device changed on top."""
    shown = {k: entry.get(k) for k in ("title", "authors", "series", "series_index", "tags", "language", "isbn")}
    value = rec.get("value") if rec and not rec.get("removed") else None
    if isinstance(value, dict):
        for key in ("title", "series", "series_index", "language"):
            if value.get(key):
                shown[key] = value[key]
        for key, name in (("authors", "authors"), ("keywords", "tags")):
            if value.get(key):
                shown[name] = str(value[key]).split("\n")
    return shown


def _comparable(details: Dict[str, Any]) -> List[Any]:
    def names(val: Any) -> List[str]:
        items = [val] if isinstance(val, str) else val if isinstance(val, (list, tuple)) else []
        return [str(v).strip() for v in items if str(v).strip()]

    series = details.get("series") or ""
    index = details.get("series_index")
    return [
        (details.get("title") or "").strip(),
        names(details.get("authors")),
        series,
        float(index) if series and index is not None else None,
        sorted(names(details.get("tags"))),
        (details.get("language") or "").lower(),
        details.get("isbn") or "",
    ]


def would_replace_edits(
    entry: Dict[str, Any],
    info: Optional[Dict[str, Any]],
    book_meta: Dict[str, Any],
    cover_bytes: Optional[bytes],
) -> bool:
    """Whether sending this book would replace details or a cover changed in Nimbus or KOReader."""
    rec = _edit_record(entry, info, "details")
    if rec or entry.get("details_original"):
        if _comparable(_shown_details(entry, rec)) != _comparable(book_meta):
            return True
    if not cover_bytes:
        return False
    rec = _edit_record(entry, info, "cover")
    if rec and not rec.get("removed"):
        value = rec.get("value")
        return not isinstance(value, dict) or value.get("sha256") != hashlib.sha256(cover_bytes).hexdigest()
    return "cover_original" in entry and entry.get("cover_etag") != compute_cover_etag(cover_bytes)


def find_replaced_edits(
    catalog: Dict[str, Any], info: BookInfo, items: List[Dict[str, Any]]
) -> List[Tuple[Any, str]]:
    """(cid, title in Nimbus) of the items whose newer changes would be replaced."""
    found = []
    for item in items:
        identifiers = item.get("identifiers") or {}
        book_id = _resolve_linked_book_id(
            catalog,
            explicit_id=identifiers.get(item.get("id_key") or "nimbus"),
            calibre_uuid=item["meta"].get("calibre_uuid"),
            book_meta=item["meta"],
        )
        entry = catalog.get("books", {}).get(book_id) if book_id else None
        if not entry or entry.get("deleted"):
            continue
        if would_replace_edits(entry, info.get(book_id), item["meta"], item.get("cover_bytes")):
            shown = _shown_details(entry, _edit_record(entry, info.get(book_id), "details"))
            found.append((item["cid"], shown.get("title") or "Untitled"))
    return found


def _stamp_update(
    entry: Dict[str, Any],
    prev: Dict[str, Any],
    info: Optional[Dict[str, Any]],
    cover_bytes: Optional[bytes],
) -> Dict[str, Dict[str, Any]]:
    """Mark the entry as changed by Calibre now, later than any other change.

    Returns the records KOReader needs to follow: it goes by each device's bookinfo.json, so a book
    changed there before would otherwise keep that older change.
    """
    info = info or {}

    def now_after(field: str) -> int:
        last = max((info.get(field) or {}).get("updated_at") or 0, prev.get(f"{field}_updated_at") or 0)
        return max(int(time.time()), int(last) + 1)

    records: Dict[str, Dict[str, Any]] = {}
    entry["details_updated_at"] = now_after("details")
    # What the web app keeps to undo its own edits no longer applies.
    entry.pop("details_sig", None)
    entry.pop("details_original", None)
    rec = info.get("details")
    if rec and not rec.get("removed"):
        value: Dict[str, Any] = {"title": entry["title"], "authors": "\n".join(entry["authors"])}
        if entry.get("series"):
            value["series"] = entry["series"]
            if entry.get("series_index") is not None:
                value["series_index"] = entry["series_index"]
        if entry.get("language"):
            value["language"] = entry["language"]
        if entry.get("tags"):
            value["keywords"] = "\n".join(entry["tags"])
        # Calibre does not send its comments, so a description from elsewhere stays.
        old = rec.get("value")
        if isinstance(old, dict) and old.get("description"):
            value["description"] = old["description"]
        records["details"] = {"updated_at": entry["details_updated_at"], "value": value}

    if cover_bytes:
        entry["cover_updated_at"] = now_after("cover")
        entry.pop("cover_sig", None)
        entry.pop("cover_original", None)
        rec = info.get("cover")
        if rec and not rec.get("removed"):
            records["cover"] = {
                "updated_at": entry["cover_updated_at"],
                "value": {"ext": "jpg", "sha256": hashlib.sha256(cover_bytes).hexdigest()},
            }
    return records


def _keep_edited_cover(entry: Dict[str, Any], prev: Dict[str, Any], cover_bytes: Optional[bytes]) -> None:
    """A book without a cover in Calibre has no newer one to offer, so one chosen in Nimbus stays."""
    if not cover_bytes and "cover_original" in prev:
        entry["has_cover"] = bool(prev.get("has_cover"))
        entry["cover_etag"] = prev.get("cover_etag")


def publish_book_info(
    fs: RootPrefixedFS, device_id: str, updates: Dict[str, Tuple[Dict[str, Dict[str, Any]], Optional[bytes]]]
) -> None:
    """Add records to this device's bookinfo.json. `updates` maps book_id -> (records, cover bytes)."""
    updates = {book_id: u for book_id, u in updates.items() if u[0]}
    if not updates:
        return
    base = f"_sync/devices/{device_id}"
    try:
        shard = fs.download_json(f"{base}/bookinfo.json")
    except CloudNotFoundError:
        shard = {}
    if not isinstance(shard, dict) or not isinstance(shard.get("books"), dict):
        shard = {"books": {}}
    for book_id, (records, cover_bytes) in updates.items():
        if "cover" in records and cover_bytes:
            fs.upload_bytes(f"{base}/covers/{book_id}.jpg", cover_bytes, "image/jpeg")
        shard["books"][book_id] = {**(shard["books"].get(book_id) or {}), **records}
    shard.update({"version": SCHEMA_VERSION, "device_id": device_id, "updated_at": utc_now_iso()})
    fs.upload_json(f"{base}/bookinfo.json", shard)


def push_book(
    fs: RootPrefixedFS,
    device_id: str,
    book_meta: Dict[str, Any],
    file_path: str,
    cover_bytes: Optional[bytes] = None,
    catalog: Optional[Dict[str, Any]] = None,
    folder_template: str = "",
    calibre_mi: Any = None,
    book_info: Optional[BookInfo] = None,
) -> Tuple[str, Dict[str, Any], Dict[str, Any]]:
    """Upload a book, cover, and metadata.json to Nimbus Cloud and update catalog.json."""
    if catalog is None:
        catalog = load_or_init_catalog(fs, device_id)

    pmd5 = partial_md5(file_path)
    sha = sha256_file(file_path)
    book_id = resolve_book_id(catalog, pmd5, sha, existing_id=book_meta.get("nimbus_id"), book_meta=book_meta) or generate_book_id()

    title = book_meta.get("title") or "Untitled"
    authors = book_meta.get("authors") or ["Unknown Author"]
    if isinstance(authors, str):
        authors = [authors]
    primary_author = authors[0] if authors else "Unknown Author"

    fmt = (book_meta.get("format") or "epub").lower()
    rel_dir = ""
    tpl_filename = None
    if folder_template:
        rel_dir, tpl_filename = format_book_path(folder_template, book_meta, fmt, calibre_mi=calibre_mi)

    prev = catalog.get("books", {}).get(book_id, {})
    filename = book_meta.get("filename") or tpl_filename or f"{sanitize_folder_part(title, 'Book')}.{fmt}"
    folder = prev.get("folder") or f"Books/{sanitize_folder_part(primary_author, 'Unknown')} - {sanitize_folder_part(title, 'Untitled')} [{book_id}]"

    fs.upload_file(f"{folder}/{filename}", file_path)

    has_cover = False
    if cover_bytes:
        fs.upload_bytes(f"{folder}/cover.jpg", cover_bytes, "image/jpeg")
        has_cover = True

    now_iso = utc_now_iso()
    final_rel_dir = rel_dir if folder_template else (book_meta.get("relative_dir") or prev.get("relative_dir") or "")
    entry = {
        "id": book_id,
        "title": title,
        "authors": list(authors),
        "series": book_meta.get("series"),
        "series_index": book_meta.get("series_index"),
        "tags": list(book_meta.get("tags") or []),
        "language": book_meta.get("language"),
        "isbn": book_meta.get("isbn"),
        "calibre_uuid": book_meta.get("calibre_uuid"),
        "metadata_source": "calibre",
        "folder": folder,
        "filename": filename,
        "relative_dir": final_rel_dir,
        "format": fmt,
        "size_bytes": os.path.getsize(file_path),
        "has_cover": has_cover,
        "cover_etag": compute_cover_etag(cover_bytes) if has_cover else None,
        "hashes": {
            "partial_md5": pmd5,
            "sha256": sha,
        },
        "added_at": prev.get("added_at") or now_iso,
        "updated_at": now_iso,
        "deleted": False,
    }
    _keep_folder_choice(entry, prev, folder_template)
    _keep_edited_cover(entry, prev, cover_bytes)
    entry = _keep_unknown_fields(entry, prev)
    records = _stamp_update(entry, prev, (book_info or {}).get(book_id), cover_bytes)
    publish_book_info(fs, device_id, {book_id: (records, cover_bytes)})
    fs.upload_json(f"{folder}/metadata.json", entry)
    catalog.setdefault("books", {})[book_id] = entry
    save_catalog(fs, catalog, device_id)
    return book_id, entry, catalog


def _resolve_linked_book_id(
    catalog: Dict[str, Any],
    explicit_id: Optional[str] = None,
    calibre_uuid: Optional[str] = None,
    book_meta: Optional[Dict[str, Any]] = None,
) -> Optional[str]:
    return resolve_book_id(
        catalog,
        pmd5="",
        sha="",
        existing_id=explicit_id,
        book_meta={**(book_meta or {}), "calibre_uuid": calibre_uuid or (book_meta or {}).get("calibre_uuid")},
    )


def update_metadata_and_covers(
    fs: RootPrefixedFS,
    device_id: str,
    items: List[Dict[str, Any]],
    catalog: Optional[Dict[str, Any]] = None,
    folder_template: str = "",
    book_info: Optional[BookInfo] = None,
) -> Tuple[List[Tuple[Any, str, str, str]], int, Dict[str, Any]]:
    """Update metadata.json, cover.jpg (if ETag changed), and catalog.json for already-linked books."""
    if catalog is None:
        catalog = load_or_init_catalog(fs, device_id)

    updated: List[Tuple[Any, str, str, str]] = []
    skipped = 0
    info_updates: Dict[str, Tuple[Dict[str, Dict[str, Any]], Optional[bytes]]] = {}

    for item in items:
        cid = item["cid"]
        book_meta = item["meta"]
        cover_bytes = item.get("cover_bytes")
        identifiers = item.get("identifiers") or {}
        id_key = item.get("id_key") or "nimbus"
        acc_tag = (item.get("acc_tag") or "").strip()
        calibre_mi = item.get("calibre_mi")

        book_id = _resolve_linked_book_id(
            catalog,
            explicit_id=identifiers.get(id_key),
            calibre_uuid=book_meta.get("calibre_uuid"),
            book_meta=book_meta,
        )
        if not book_id:
            skipped += 1
            continue

        prev = catalog.get("books", {}).get(book_id, {})
        folder = prev.get("folder")
        if not folder:
            skipped += 1
            continue

        title = book_meta.get("title") or prev.get("title") or "Untitled"
        authors = book_meta.get("authors") or prev.get("authors") or ["Unknown Author"]
        if isinstance(authors, str):
            authors = [authors]
        fmt = (prev.get("format") or book_meta.get("format") or "epub").lower()

        if folder_template:
            rel_dir, _ = format_book_path(folder_template, book_meta, fmt, calibre_mi=calibre_mi)
        else:
            rel_dir = prev.get("relative_dir") or ""

        new_etag = compute_cover_etag(cover_bytes)
        has_cover = bool(cover_bytes)
        if has_cover and (new_etag != prev.get("cover_etag") or not prev.get("has_cover")):
            fs.upload_bytes(f"{folder}/cover.jpg", cover_bytes, "image/jpeg")

        now_iso = utc_now_iso()
        entry = {
            "id": book_id,
            "title": title,
            "authors": list(authors),
            "series": book_meta.get("series"),
            "series_index": book_meta.get("series_index"),
            "tags": list(book_meta.get("tags") or []),
            "language": book_meta.get("language"),
            "isbn": book_meta.get("isbn"),
            "calibre_uuid": book_meta.get("calibre_uuid") or prev.get("calibre_uuid"),
            "metadata_source": "calibre",
            "folder": folder,
            "filename": prev.get("filename"),
            "relative_dir": rel_dir,
            "format": fmt,
            "size_bytes": prev.get("size_bytes"),
            "has_cover": has_cover,
            "cover_etag": new_etag if has_cover else None,
            "hashes": dict(prev.get("hashes") or {}),
            "added_at": prev.get("added_at") or now_iso,
            "updated_at": now_iso,
            "deleted": False,
        }
        _keep_folder_choice(entry, prev, folder_template)
        _keep_edited_cover(entry, prev, cover_bytes)
        entry = _keep_unknown_fields(entry, prev)
        records = _stamp_update(entry, prev, (book_info or {}).get(book_id), cover_bytes)
        info_updates[book_id] = (records, cover_bytes)
        fs.upload_json(f"{folder}/metadata.json", entry)
        catalog.setdefault("books", {})[book_id] = entry
        updated.append((cid, id_key, book_id, acc_tag))

    if updated:
        publish_book_info(fs, device_id, info_updates)
        save_catalog(fs, catalog, device_id)
    return updated, skipped, catalog


def pull_merged_state(fs: RootPrefixedFS, device_id: str) -> Tuple[Dict[str, Any], Dict[str, Any], Dict[str, Any]]:
    """Fetch catalog + all device shards and return (catalog, merged_progress, merged_annotations)."""
    catalog = load_or_init_catalog(fs, device_id)
    device_entries = [e for e in fs.list_dir("_sync/devices") if e.is_dir]

    prog_shards: List[Dict[str, Any]] = []
    ann_shards: List[Dict[str, Any]] = []

    for dev in device_entries:
        try:
            p = fs.download_json(f"_sync/devices/{dev.name}/progress.json")
            if isinstance(p, dict):
                p.setdefault("device_id", dev.name)
                prog_shards.append(p)
        except CloudNotFoundError:
            pass
        try:
            a = fs.download_json(f"_sync/devices/{dev.name}/annotations.json")
            if isinstance(a, dict):
                a.setdefault("device_id", dev.name)
                ann_shards.append(a)
        except CloudNotFoundError:
            pass

    return catalog, merge_progress(prog_shards), merge_annotations(ann_shards)


def format_highlights_html(annotations: List[Dict[str, Any]]) -> str:
    """Format active annotations as clean HTML for Calibre comments/HTML custom columns."""
    if not annotations:
        return ""
    parts = ["<div class='nimbus-highlights'>"]
    for ann in annotations:
        chapter = html.escape(str(ann.get("chapter") or ""))
        pct = ann.get("percent")
        pct_str = f" ({pct * 100:.1f}%)" if pct is not None else ""
        text = html.escape(str(ann.get("text") or ""))
        note = ann.get("note")
        parts.append("<blockquote>")
        if chapter or pct_str:
            parts.append(f"<p><strong>{chapter}{pct_str}</strong></p>")
        parts.append(f"<p>{text}</p>")
        if note:
            parts.append(f"<p><em>Note: {html.escape(str(note))}</em></p>")
        parts.append("</blockquote>")
    parts.append("</div>")
    return "\n".join(parts)


def find_uuid_matches(catalog: Dict[str, Any], books: List[Tuple[int, str]]) -> Dict[int, str]:
    """Map Calibre book ids to catalog ids by Calibre UUID only (never by title or author).

    `books` is a list of (calibre_book_id, calibre_uuid) for books with no link yet.
    Deleted catalog entries never match.
    """
    by_uuid: Dict[str, str] = {}
    for bid, entry in (catalog.get("books") or {}).items():
        if entry.get("deleted"):
            continue
        cuuid = str(entry.get("calibre_uuid") or "").strip()
        if cuuid:
            by_uuid.setdefault(cuuid, bid)
    matches: Dict[int, str] = {}
    for cid, cuuid in books:
        cuuid = str(cuuid or "").strip()
        if cuuid and cuuid in by_uuid:
            matches[cid] = by_uuid[cuuid]
    return matches


def compute_indicator_values(
    accounts: List[Tuple[str, str, Optional[Dict[str, Any]]]],
    identifiers: Dict[int, Dict[str, str]],
    current: Dict[int, List[str]],
) -> Dict[int, List[str]]:
    """Work out which accounts each book is in, for the "In Nimbus" column.

    `accounts` is a list of (identifier_key, account_name, catalog) in display order.
    A catalog of None means that account could not be read this time: its names are
    kept as they were in `current`, so a failed sync never clears them.
    `identifiers` maps each book id to its {identifier_key: catalog_id} links.
    Returns {book_id: [account_name, ...]} for every book in `identifiers`.
    """
    result: Dict[int, List[str]] = {}
    for cid, links in identifiers.items():
        names: List[str] = []
        for id_key, name, catalog in accounts:
            if catalog is None:
                if name in (current.get(cid) or []):
                    names.append(name)
                continue
            bid = (links or {}).get(id_key)
            if not bid:
                continue
            entry = (catalog.get("books") or {}).get(bid)
            if entry and not entry.get("deleted"):
                names.append(name)
        result[cid] = names
    return result
