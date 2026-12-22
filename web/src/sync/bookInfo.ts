/**
 * Which details and cover a book has, out of the catalog (written by Calibre and this app) and the
 * bookinfo.json of each device. Details and cover are judged apart, and the latest change wins.
 */
import SparkMD5 from 'spark-md5';
import { BookCatalogEntry, BookDetailsSnapshot, BookInfoFields, BookInfoRecord, BookInfoShard } from '../cloud/types';
import { bookDir } from './folders';

export interface EditableDetails {
  title: string;
  authors: string[];
  series: string;
  series_index: number | null;
  tags: string[];
  language: string;
  isbn: string;
  description: string;
}

/** Changes made in this browser that have not reached the cloud. A null value undoes earlier edits. */
export interface PendingEdit {
  book_id: string;
  details?: { at: number; value: EditableDetails | null };
  cover?: {
    at: number;
    value: { full: Blob; thumb: Blob } | null;
    /** The cover being replaced has been put aside, so a retry must not put the new one aside. */
    original?: boolean;
  };
}

/** Everything known about one book. */
export interface BookSources {
  entry: BookCatalogEntry;
  fields?: BookInfoFields;
  pending?: PendingEdit;
}

export interface CoverSource {
  path: string;
  etag: string;
  /** The catalog's own cover, already at thumbnail size. */
  thumbnail: boolean;
}

// KOReader can hand an empty list back as an object.
const list = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : []);
const lines = (v: unknown): string[] =>
  String(v ?? '')
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean);

export function mergeBookInfo(shards: BookInfoShard[]): Record<string, BookInfoFields> {
  const merged: Record<string, BookInfoFields> = {};
  for (const shard of shards) {
    const device = String(shard?.device_id || '');
    for (const [bookId, fields] of Object.entries(shard?.books || {})) {
      for (const [field, rec] of Object.entries(fields || {}) as [keyof BookInfoFields, BookInfoRecord<any>][]) {
        const at = Number(rec?.updated_at);
        if (!rec || !Number.isFinite(at) || at <= 0) continue;
        const book = (merged[bookId] ||= {});
        const cur = book[field];
        if (cur && (at < cur.updated_at || (at === cur.updated_at && device <= (cur.device_id || '')))) continue;
        book[field] = { ...rec, updated_at: at, device_id: device };
      }
    }
  }
  return merged;
}

export function snapshotOf(entry: BookCatalogEntry): BookDetailsSnapshot {
  const out: BookDetailsSnapshot = { title: entry.title, authors: list(entry.authors), tags: list(entry.tags) };
  if (entry.series) {
    out.series = entry.series;
    if (entry.series_index != null) out.series_index = Number(entry.series_index);
  }
  if (entry.language) out.language = entry.language;
  if (entry.isbn) out.isbn = entry.isbn;
  return out;
}

/** Puts details into a catalog entry, clearing what they leave out. */
export function putDetails(entry: BookCatalogEntry, d: BookDetailsSnapshot): void {
  const dir = bookDir(entry);
  entry.title = d.title || entry.title;
  entry.authors = list(d.authors);
  entry.tags = list(d.tags);
  entry.series = d.series || null;
  entry.series_index = d.series ? (d.series_index ?? null) : null;
  entry.language = d.language || null;
  entry.isbn = d.isbn || null;
  // A book nobody put in a folder is filed under its series. Editing it must not move it.
  if (bookDir(entry) !== dir) {
    entry.relative_dir = dir;
    entry.relative_dir_set_at = new Date().toISOString();
  }
}

/** Changes when anyone changes the details, including a Calibre plugin that keeps no edit times. */
export function detailsSignature(entry: BookCatalogEntry): string {
  const d = snapshotOf(entry);
  return SparkMD5.hash(
    JSON.stringify([d.title, d.authors, d.series || '', d.series_index ?? '', d.tags, d.language || '', d.isbn || '']),
  );
}

function catalogTime(entry: BookCatalogEntry, stamp: number | undefined, changedSince: boolean): number {
  const written = Math.floor((Date.parse(entry.updated_at) || 0) / 1000);
  if (stamp !== undefined) return changedSince ? Math.max(written, stamp + 1) : stamp;
  // Moving a book to a folder also sets updated_at, and says nothing about its details.
  return entry.metadata_source === 'calibre' && entry.updated_at !== entry.relative_dir_set_at ? written : 0;
}

export const detailsChangedElsewhere = (e: BookCatalogEntry): boolean =>
  !!e.details_sig && e.details_sig !== detailsSignature(e);
export const coverChangedElsewhere = (e: BookCatalogEntry): boolean =>
  e.cover_sig !== undefined && e.cover_sig !== (e.cover_etag || '');

export const catalogDetailsTime = (e: BookCatalogEntry): number =>
  catalogTime(e, e.details_updated_at, detailsChangedElsewhere(e));
export const catalogCoverTime = (e: BookCatalogEntry): number =>
  catalogTime(e, e.cover_updated_at, coverChangedElsewhere(e));

/** Records how old both are before a save, which would otherwise make the untouched one look new. */
export function stampTimes(entry: BookCatalogEntry): void {
  const [details, cover] = [catalogDetailsTime(entry), catalogCoverTime(entry)];
  if (entry.details_updated_at === undefined) {
    entry.details_updated_at = details;
    entry.details_sig = detailsSignature(entry);
  }
  if (entry.cover_updated_at === undefined) {
    entry.cover_updated_at = cover;
    entry.cover_sig = entry.cover_etag || '';
  }
}

export function toRecordValue(d: EditableDetails): Record<string, string | number> {
  const out: Record<string, string | number> = { title: d.title };
  if (d.authors.length) out.authors = d.authors.join('\n');
  if (d.series) {
    out.series = d.series;
    if (d.series_index != null) out.series_index = d.series_index;
  }
  if (d.language) out.language = d.language;
  if (d.tags.length) out.keywords = d.tags.join('\n');
  if (d.description) out.description = d.description;
  return out;
}

function editable(d: BookDetailsSnapshot, description: string): EditableDetails {
  return {
    title: d.title,
    authors: list(d.authors),
    series: d.series || '',
    series_index: d.series ? (d.series_index ?? null) : null,
    tags: list(d.tags),
    language: d.language || '',
    isbn: d.isbn || '',
    description,
  };
}

export function currentDetails({ entry, fields, pending }: BookSources): EditableDetails {
  const rec = fields?.details;
  const catalogAt = catalogDetailsTime(entry);
  const recAt = rec?.updated_at || 0;
  const edit = pending?.details;
  const original = !detailsChangedElsewhere(entry) && entry.details_original;

  if (edit && edit.at >= recAt && edit.at >= catalogAt) {
    return edit.value || editable(original || snapshotOf(entry), '');
  }
  const value = rec && !rec.removed ? rec.value : undefined;
  const description = String(value?.description || '');
  if (!rec || recAt <= catalogAt) return editable(snapshotOf(entry), description);
  if (!value) return editable(original || snapshotOf(entry), '');

  // KOReader only records what was changed there; the rest still comes from the catalog.
  const d = editable(snapshotOf(entry), description);
  if (value.title) d.title = String(value.title);
  if (value.authors) d.authors = lines(value.authors);
  if (value.series) {
    d.series = String(value.series);
    d.series_index = value.series_index != null ? Number(value.series_index) : null;
  }
  if (value.keywords) d.tags = lines(value.keywords);
  if (value.language) d.language = String(value.language);
  return d;
}

/** The catalog entry as it should be shown. Never save the result: the catalog keeps its own values. */
export function shownEntry(sources: BookSources): BookCatalogEntry {
  if (!sources.fields?.details && !sources.pending?.details) return sources.entry;
  const shown = { ...sources.entry };
  putDetails(shown, currentDetails(sources));
  return shown;
}

/** Where to get a book's cover. Null when it has none, or when this browser holds a newer one. */
export function coverSource({ entry, fields, pending }: BookSources): CoverSource | null {
  const rec = fields?.cover;
  const recAt = rec?.updated_at || 0;
  const catalogAt = catalogCoverTime(entry);
  if (pending?.cover && pending.cover.at >= recAt && pending.cover.at >= catalogAt) return null;
  if (rec && recAt > catalogAt) {
    const ext = String(rec.value?.ext || '').toLowerCase();
    if (!rec.removed && rec.device_id && /^[a-z]+$/.test(ext)) {
      return {
        path: `_sync/devices/${rec.device_id}/covers/${entry.id}.${ext}`,
        etag: `info_${rec.value?.sha256}`,
        thumbnail: false,
      };
    }
    if (rec.removed && entry.cover_original !== undefined && !coverChangedElsewhere(entry)) {
      return entry.cover_original
        ? { path: `${entry.folder}/cover_original.jpg`, etag: `original_${entry.cover_updated_at}`, thumbnail: true }
        : null;
    }
  }
  return entry.has_cover
    ? { path: `${entry.folder}/cover.jpg`, etag: entry.cover_etag || '', thumbnail: true }
    : null;
}

export function canReset({ entry, fields, pending }: BookSources): { details: boolean; cover: boolean } {
  const edited = (edit: { value: unknown } | undefined, inCatalog: boolean, rec?: BookInfoRecord<unknown>) =>
    edit ? edit.value !== null : inCatalog || (!!rec && !rec.removed);
  return {
    details: edited(
      pending?.details,
      !!entry.details_original && !detailsChangedElsewhere(entry),
      (fields?.details?.updated_at || 0) >= catalogDetailsTime(entry) ? fields?.details : undefined,
    ),
    cover: edited(
      pending?.cover,
      entry.cover_original !== undefined && !coverChangedElsewhere(entry),
      (fields?.cover?.updated_at || 0) >= catalogCoverTime(entry) ? fields?.cover : undefined,
    ),
  };
}
