import Dexie, { Table } from 'dexie';
import { scopedName } from '../cloud/accounts';
import type { PendingEdit } from './bookInfo';
import type { XRayFile } from '../features/reader/xray';
import {
  AnnotationRecord,
  BookCatalogEntry,
  BookInfoFields,
  ProgressRecord,
  ReadingSession,
} from '../cloud/types';

export interface OfflineBookBlob {
  book_id: string;
  filename: string;
  format: string;
  data: Blob;
  cached_at: number;
}

export interface OfflineCoverBlob {
  book_id: string;
  etag: string;
  data: Blob;
}

export interface PendingSyncOp {
  id?: number;
  kind: 'progress' | 'annotations' | 'sessions' | 'goals' | 'home';
  rel_path: string;
  payload_json: string;
  created_at: number;
}

export const DB_NAME = 'NimbusLibraryDB';

/** One database per account; each tab opens its own account's. */
export class NimbusDB extends Dexie {
  catalog!: Table<BookCatalogEntry, string>;
  books!: Table<OfflineBookBlob, string>;
  covers!: Table<OfflineCoverBlob, string>;
  progress!: Table<ProgressRecord, string>;
  annotations!: Table<{ book_id: string; items: AnnotationRecord[] }, string>;
  sessions!: Table<{ id: string; session: ReadingSession }, string>;
  pendingQueue!: Table<PendingSyncOp, number>;
  xray!: Table<{ book_id: string; file: XRayFile }, string>;
  /** The newest record of each field from every device's bookinfo.json. */
  bookinfo!: Table<{ book_id: string; fields: BookInfoFields }, string>;
  pendingEdits!: Table<PendingEdit, string>;
  /** Copies of the files under _sync, so a sync only downloads those that changed. */
  syncFiles!: Table<{ key: string; version: string; data: unknown }, string>;

  constructor(name = scopedName(DB_NAME)) {
    super(name);
    this.version(1).stores({
      catalog: 'id, title, updated_at',
      books: 'book_id, cached_at',
      covers: 'book_id',
      progress: 'book_id, updated_at',
      annotations: 'book_id',
      sessions: 'id',
      pendingQueue: '++id, kind, created_at',
    });
    this.version(2).stores({ xray: 'book_id' });
    this.version(3).stores({ bookinfo: 'book_id', pendingEdits: 'book_id' });
    this.version(4).stores({ syncFiles: 'key' });
  }
}

export const db = new NimbusDB();

export async function enqueueSyncOp(
  targetDb: NimbusDB,
  kind: PendingSyncOp['kind'],
  relPath: string,
  payload: unknown,
): Promise<number> {
  const op = { kind, rel_path: relPath, payload_json: JSON.stringify(payload), created_at: Date.now() };
  // Each op replaces a whole file, so an older one for the same file must not be sent later.
  return targetDb.transaction('rw', targetDb.pendingQueue, async () => {
    await targetDb.pendingQueue.filter((o) => o.rel_path === relPath).delete();
    return targetDb.pendingQueue.add(op);
  });
}
