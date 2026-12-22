/** Saving changes to a book's details and cover: kept in this browser first, then sent to the cloud. */
import { RootPrefixedCloudFS } from '../cloud';
import { BookInfoFields, BookInfoShard, CloudNotFoundError } from '../cloud/types';
import {
  BookSources,
  catalogCoverTime,
  catalogDetailsTime,
  coverChangedElsewhere,
  detailsChangedElsewhere,
  detailsSignature,
  EditableDetails,
  mergeBookInfo,
  PendingEdit,
  putDetails,
  snapshotOf,
  stampTimes,
  toRecordValue,
} from './bookInfo';
import { db } from './db';
import { sha256Hex } from './hasher';
import { loadOrInitCatalog } from './syncEngine';

export interface BookChange {
  /** Null goes back to the details from before any edit. */
  details?: EditableDetails | null;
  cover?: { full: Blob; thumb: Blob } | null;
}

export async function loadBookSources(bookId: string): Promise<BookSources | null> {
  const [entry, info, pending] = await Promise.all([
    db.catalog.get(bookId),
    db.bookinfo.get(bookId),
    db.pendingEdits.get(bookId),
  ]);
  return entry ? { entry, fields: info?.fields, pending } : null;
}

/** Keeps a change in this browser. It is newer than anything known here, even if a clock is wrong. */
export async function storeBookChange(bookId: string, change: BookChange): Promise<void> {
  const known = await loadBookSources(bookId);
  if (!known) throw new Error('This book is no longer in the library.');
  const { entry, fields, pending } = known;
  const after = (...times: (number | undefined)[]) =>
    Math.max(Math.floor(Date.now() / 1000), ...times.map((t) => (t || 0) + 1));

  const next: PendingEdit = { ...pending, book_id: bookId };
  if (change.details !== undefined) {
    next.details = {
      at: after(catalogDetailsTime(entry), fields?.details?.updated_at, pending?.details?.at),
      value: change.details,
    };
  }
  if (change.cover !== undefined) {
    const at = after(catalogCoverTime(entry), fields?.cover?.updated_at, pending?.cover?.at);
    next.cover = { at, value: change.cover, original: pending?.cover?.original };
    if (change.cover) await db.covers.put({ book_id: bookId, etag: coverEtag(at), data: change.cover.thumb });
    else await db.covers.delete(bookId);
  }
  await db.pendingEdits.put(next);
}

async function downloadIfThere(fs: RootPrefixedCloudFS, path: string): Promise<Uint8Array | null> {
  try {
    return await fs.downloadBytes(path);
  } catch (err) {
    if (err instanceof CloudNotFoundError) return null;
    throw err;
  }
}

const coverEtag = (at: number) => `v2_web_${at}`;

// The catalog and bookinfo.json are read, changed and written back, so sends must not overlap.
let flushing: Promise<unknown> = Promise.resolve();

export function flushBookEdits(fs: RootPrefixedCloudFS, deviceId: string): Promise<void> {
  const run = flushing.then(() => sendEdits(fs, deviceId));
  flushing = run.catch(() => undefined);
  return run;
}

async function sendEdits(fs: RootPrefixedCloudFS, deviceId: string): Promise<void> {
  const edits = await db.pendingEdits.toArray();
  if (edits.length === 0) return;

  const dir = `_sync/devices/${deviceId}`;
  let own: BookInfoShard = { version: 1, device_id: deviceId, updated_at: '', books: {} };
  try {
    own = await fs.downloadJson<BookInfoShard>(`${dir}/bookinfo.json`);
  } catch (err) {
    // Sending after any other failure would wipe what is there.
    if (!(err instanceof CloudNotFoundError)) throw err;
  }
  const records: Record<string, BookInfoFields> = {};

  // Pictures go first, so nothing ever points at one that is missing.
  const before = await loadOrInitCatalog(fs, deviceId);
  for (const edit of edits) {
    const entry = before.books[edit.book_id];
    if (!edit.cover || !entry || entry.deleted || edit.cover.at < catalogCoverTime(entry)) continue;
    const { at, value } = edit.cover;
    if (!value) {
      if (entry.cover_original && !coverChangedElsewhere(entry)) {
        const bytes = await downloadIfThere(fs, `${entry.folder}/cover_original.jpg`);
        if (bytes) await fs.uploadBytes(`${entry.folder}/cover.jpg`, bytes, 'image/jpeg');
      }
      (records[edit.book_id] ||= {}).cover = { updated_at: at, removed: true };
      continue;
    }
    const firstEdit = entry.cover_original === undefined || coverChangedElsewhere(entry);
    if (entry.has_cover && firstEdit && !edit.cover.original) {
      const bytes = await downloadIfThere(fs, `${entry.folder}/cover.jpg`);
      if (bytes) await fs.uploadBytes(`${entry.folder}/cover_original.jpg`, bytes, 'image/jpeg');
      await db.pendingEdits
        .where('book_id')
        .equals(edit.book_id)
        .modify((row) => {
          if (row.cover) row.cover.original = true;
        });
    }
    const full = new Uint8Array(await value.full.arrayBuffer());
    await fs.uploadBytes(`${dir}/covers/${edit.book_id}.jpg`, full, 'image/jpeg');
    await fs.uploadBytes(`${entry.folder}/cover.jpg`, value.thumb, 'image/jpeg');
    (records[edit.book_id] ||= {}).cover = { updated_at: at, value: { ext: 'jpg', sha256: await sha256Hex(full) } };
  }

  const catalog = await loadOrInitCatalog(fs, deviceId);
  const now = new Date().toISOString();
  const changed = new Set<string>();
  for (const edit of edits) {
    const entry = catalog.books[edit.book_id];
    if (!entry || entry.deleted) continue;
    stampTimes(entry);
    // A change made elsewhere after this one was made is the one to keep.
    if (edit.details && edit.details.at >= catalogDetailsTime(entry)) {
      const { at, value } = edit.details;
      if (detailsChangedElsewhere(entry)) delete entry.details_original;
      if (value) {
        entry.details_original ||= snapshotOf(entry);
        putDetails(entry, value);
      } else if (entry.details_original) {
        putDetails(entry, entry.details_original);
        delete entry.details_original;
      }
      entry.details_updated_at = at;
      entry.details_sig = detailsSignature(entry);
      (records[edit.book_id] ||= {}).details = value
        ? { updated_at: at, value: toRecordValue(value) }
        : { updated_at: at, removed: true };
      changed.add(edit.book_id);
    }
    if (edit.cover && records[edit.book_id]?.cover) {
      const { at, value } = edit.cover;
      const firstEdit = entry.cover_original === undefined || coverChangedElsewhere(entry);
      if (value) {
        if (firstEdit) entry.cover_original = entry.has_cover;
        entry.has_cover = true;
        entry.cover_etag = coverEtag(at);
      } else if (!firstEdit) {
        entry.has_cover = !!entry.cover_original;
        entry.cover_etag = entry.has_cover ? coverEtag(at) : null;
      }
      if (!value) delete entry.cover_original;
      entry.cover_updated_at = at;
      entry.cover_sig = entry.cover_etag || '';
      changed.add(edit.book_id);
    }
    if (changed.has(edit.book_id)) {
      entry.updated_at = now;
      await fs.uploadJson(`${entry.folder}/metadata.json`, entry);
    }
  }

  if (changed.size > 0) {
    const mine = { ...own, version: 1, device_id: deviceId, updated_at: now, books: { ...(own.books || {}) } };
    for (const [id, fields] of Object.entries(records)) mine.books[id] = { ...mine.books[id], ...fields };
    await fs.uploadJson(`${dir}/bookinfo.json`, mine);
    catalog.updated_at = now;
    catalog.updated_by = deviceId;
    await fs.uploadJson('_sync/catalog.json', catalog);
  }

  await db.transaction('rw', [db.catalog, db.bookinfo, db.pendingEdits], async () => {
    for (const id of changed) {
      await db.catalog.put(catalog.books[id]);
      const known = await db.bookinfo.get(id);
      const merged = mergeBookInfo([
        { device_id: deviceId, books: { [id]: records[id] } },
        // Each field already knows its device, so they are merged one device at a time.
        ...Object.entries(known?.fields || {}).map(([field, rec]) => ({
          device_id: rec?.device_id || '',
          books: { [id]: { [field]: rec } },
        })),
      ]);
      await db.bookinfo.put({ book_id: id, fields: merged[id] || {} });
    }
    for (const sent of edits) {
      const row = await db.pendingEdits.get(sent.book_id);
      if (!row) continue;
      // Anything changed again while this was being sent waits for the next round.
      if (row.details?.at === sent.details?.at) delete row.details;
      if (row.cover?.at === sent.cover?.at) delete row.cover;
      else if (row.cover) row.cover.original = undefined;
      if (row.details || row.cover) await db.pendingEdits.put(row);
      else await db.pendingEdits.delete(sent.book_id);
    }
  });
}
