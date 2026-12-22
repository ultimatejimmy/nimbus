export type CloudProviderId = 'none' | 'gdrive' | 'onedrive' | 'dropbox' | 'webdav';

export interface CloudEntry {
  name: string;
  path: string;
  is_dir: boolean;
  size: number;
  mtime?: string | null;
  /** Identifies the file's content: changes with every upload. */
  rev?: string;
  file_id?: string;
}

export class CloudNotFoundError extends Error {
  constructor(path: string) {
    super(`Remote path not found: ${path}`);
    this.name = 'CloudNotFoundError';
  }
}

/** Who is signed in. `key` stays the same for one account however it is signed in. */
export interface CloudIdentity {
  label: string;
  key?: string;
}

export interface CloudDriver {
  testConnection(): Promise<string>;
  identify(): Promise<CloudIdentity>;
  ensurePath(remoteDir: string): Promise<string>;
  uploadBytes(remotePath: string, data: Uint8Array | Blob, contentType?: string): Promise<void>;
  downloadBytes(remotePath: string): Promise<Uint8Array>;
  /** Part of a file. Missing where importing is not offered (Google Drive). */
  downloadRange?(remotePath: string, start: number, length: number): Promise<Uint8Array>;
  /** A reader for several pieces of one file, doing any lookup once. */
  openReader?(remotePath: string): Promise<(start: number, length: number) => Promise<Uint8Array>>;
  listDir(remoteDir: string): Promise<CloudEntry[]>;
  /** Copies a file inside the cloud without downloading it. Throws when the provider cannot. */
  copyFile?(fromPath: string, toPath: string): Promise<void>;
  deletePath(remotePath: string): Promise<void>;
}

/** Reads a ranged response, cutting the slice itself when the server sent the whole file. */
export async function rangeBody(resp: Response, start: number, length: number): Promise<Uint8Array> {
  const bytes = new Uint8Array(await resp.arrayBuffer());
  return resp.status === 206 ? bytes : bytes.slice(start, start + length);
}

export interface OAuthTokens {
  access_token: string;
  refresh_token?: string;
  expires_at: number;
  token_type?: string;
}

export interface WebDAVCreds {
  url: string;
  username?: string;
  password?: string;
  corsProxy?: string;
}

export interface BookCatalogEntry {
  id: string;
  title: string;
  authors: string[];
  series?: string | null;
  series_index?: number | null;
  tags?: string[];
  language?: string | null;
  isbn?: string | null;
  calibre_uuid?: string | null;
  folder: string;
  filename: string;
  relative_dir?: string;
  /** Set when someone chose the folder, so devices do not fill in an empty one. */
  relative_dir_set_at?: string;
  metadata_source?: string;
  /** Where an imported book came from, relative to the cloud account root. */
  imported_from?: string;
  format: 'epub' | 'pdf' | 'cbz' | 'mobi' | 'azw3' | 'fb2';
  size_bytes: number;
  has_cover: boolean;
  cover_etag?: string | null;
  hashes: {
    partial_md5: string;
    sha256?: string;
  };
  added_at: string;
  updated_at: string;
  deleted?: boolean;
  /** When the details and the cover were last changed (epoch seconds), whoever changed them. */
  details_updated_at?: number;
  cover_updated_at?: number;
  /** What this app wrote then, to notice a change by an app that does not set the times. */
  details_sig?: string;
  cover_sig?: string;
  /** The details from before the first edit here. */
  details_original?: BookDetailsSnapshot;
  /** Set once the cover was edited here: whether the book had one before, kept as cover_original.jpg. */
  cover_original?: boolean;
}

export interface BookDetailsSnapshot {
  title: string;
  authors: string[];
  tags: string[];
  series?: string;
  series_index?: number | null;
  language?: string;
  isbn?: string;
}

export interface BookInfoRecord<T> {
  updated_at: number;
  value?: T;
  removed?: boolean;
  /** Filled in when merging. */
  device_id?: string;
}

/** One book in a bookinfo.json. Names and lists follow KOReader: authors and keywords one per line. */
export interface BookInfoFields {
  rating?: BookInfoRecord<number>;
  note?: BookInfoRecord<string>;
  details?: BookInfoRecord<Record<string, string | number>>;
  cover?: BookInfoRecord<{ ext: string; sha256: string }>;
}

export interface BookInfoShard {
  version?: number;
  device_id: string;
  updated_at?: string;
  books: Record<string, BookInfoFields>;
}

export interface CatalogFile {
  version: number;
  updated_at: string;
  updated_by?: string;
  books: Record<string, BookCatalogEntry>;
}

export interface ProgressRecord {
  book_id: string;
  partial_md5?: string;
  percent: number;
  page?: number | null;
  total_pages?: number | null;
  chapter?: string | null;
  xpointer?: string | null;
  cfi?: string | null;
  text_anchor?: string | null;
  status?: 'unread' | 'reading' | 'finished' | 'abandoned';
  rating?: number | null;
  updated_at: number;
  device_id?: string;
}

export interface ProgressShard {
  version: number;
  device_id: string;
  updated_at: string;
  books: Record<string, ProgressRecord>;
}

export interface AnnotationRecord {
  id: string;
  book_id: string;
  type: 'highlight' | 'note' | 'bookmark';
  chapter?: string | null;
  page?: number | null;
  percent?: number | null;
  pos0?: string | null;
  pos1?: string | null;
  cfi_range?: string | null;
  /** Which match of `text` on a PDF page, when it appears more than once. */
  text_index?: number | null;
  /** Where KOReader has it in a PDF. */
  pdf?: { page: number; [key: string]: unknown };
  /** KOReader's highlight style: lighten, underscore, strikeout or invert. */
  drawer?: string | null;
  text: string;
  note?: string | null;
  color?: string | null;
  created_at: number;
  updated_at: number;
  deleted: boolean;
}

export interface AnnotationsShard {
  version: number;
  device_id: string;
  updated_at: string;
  books: Record<string, AnnotationRecord[]>;
}

export interface ReadingSession {
  book_id: string;
  partial_md5?: string;
  start_time: number;
  duration_sec: number;
  pages_read?: number;
  start_percent?: number;
  end_percent?: number;
  device_id?: string;
  /** KOReader page rows: [page, start_time, duration, total_pages]. Dropped once merged. */
  rows?: [number, number, number, number][];
}

export interface ReadingGoals {
  daily_minutes: number | null;
  yearly_books: number | null;
  updated_at: number;
}

export interface SessionsShard {
  version: number;
  device_id: string;
  month: string;
  sessions: ReadingSession[];
}
