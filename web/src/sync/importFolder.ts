/**
 * One-time import of books that are already in the user's cloud storage. Each book is copied into
 * the Nimbus folder as an ordinary Nimbus book; the folder it came from is only read.
 */
import SparkMD5 from 'spark-md5';
import { RootPrefixedCloudFS } from '../cloud';
import { BookCatalogEntry, CloudNotFoundError } from '../cloud/types';
import { db } from './db';
import { BookDetails, cleanPath, detailsFromPath, isSkippedName, ListedFile, selectSourceBooks, SourceBook, sourceOverlapsRoot } from './folderBooks';
import { generateBookId, PARTIAL_MD5_OFFSETS, partialMd5Bytes } from './hasher';
import { parseOpf } from './opf';
import { loadOrInitCatalog } from './syncEngine';

export interface ImportPlan {
  folder: string;
  calibre: boolean;
  /** Books in the folder that were not imported before. */
  books: SourceBook[];
  /** Books in the folder that an earlier import brought in. */
  alreadyImported: number;
  bytes: number;
}

export interface ImportResult {
  imported: number;
  /** Books Nimbus already had (the same file, uploaded some other way). */
  alreadyInNimbus: number;
  failed: { path: string; error: string }[];
  canceled: boolean;
}

export interface ImportProgress {
  done: number;
  total: number;
  current?: string;
}

/** How many books are read and copied at the same time. */
const PARALLEL = 3;
/** The catalog is saved after this many books, so an interrupted import keeps its progress. */
const SAVE_EVERY = 20;

export function importError(fs: RootPrefixedCloudFS, folder: string): string | null {
  if (!fs.canImport) return "Google Drive doesn't let Nimbus see books you added yourself. Upload them through Nimbus instead.";
  if (!cleanPath(folder)) return 'Choose a folder first.';
  if (sourceOverlapsRoot(folder, fs.rootPath)) return 'Choose a folder that does not hold, and is not inside, your Nimbus folder.';
  return null;
}

async function pool<T>(items: T[], size: number, work: (item: T) => Promise<void>, stop: () => boolean) {
  let next = 0;
  const worker = async () => {
    while (next < items.length && !stop()) await work(items[next++]);
  };
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, worker));
}

/** Every file under a folder, a level at a time. */
async function listFiles(
  account: RootPrefixedCloudFS,
  root: string,
  skip: string,
  onFolder: (count: number) => void,
): Promise<{ files: ListedFile[]; calibre: boolean }> {
  const files: ListedFile[] = [];
  let calibre = false;
  let pending = [root];
  let seen = 0;
  while (pending.length) {
    const next: string[] = [];
    await pool(
      pending,
      4,
      async (dir) => {
        const entries = await account.listDir(dir);
        onFolder(++seen);
        for (const entry of entries) {
          const path = dir ? `${dir}/${entry.name}` : entry.name;
          if (isSkippedName(entry.name) || path.toLowerCase() === skip.toLowerCase()) continue;
          if (entry.is_dir) next.push(path);
          else {
            if (entry.name === 'metadata.db') calibre = true;
            files.push({ path, size: entry.size, mtime: entry.mtime });
          }
        }
      },
      () => false,
    );
    pending = next;
  }
  return { files, calibre };
}

/** Looks through a folder and works out what an import would bring in. Changes nothing. */
export async function planImport(
  fs: RootPrefixedCloudFS,
  deviceId: string,
  folder: string,
  onFolder: (count: number) => void = () => {},
): Promise<ImportPlan> {
  const root = cleanPath(folder);
  const { files, calibre } = await listFiles(fs.account(), root, fs.rootPath, onFolder);
  const found = selectSourceBooks(files, root);
  const catalog = await loadOrInitCatalog(fs, deviceId);
  const imported = new Set(
    Object.values(catalog.books)
      .filter((b) => !b.deleted && b.imported_from)
      .map((b) => `${b.imported_from}|${b.size_bytes}`),
  );
  const books = found.filter((b) => !imported.has(`${b.path}|${b.size}`));
  return {
    folder: root,
    calibre,
    books,
    alreadyImported: found.length - books.length,
    bytes: books.reduce((sum, b) => sum + (b.size || 0), 0),
  };
}

/** partial_md5 from small ranged reads, so a book that is already in Nimbus is never downloaded. */
async function remotePartialMd5(account: RootPrefixedCloudFS, book: SourceBook): Promise<string> {
  try {
    const read = await account.openReader(book.path);
    const spark = new SparkMD5.ArrayBuffer();
    for (const offset of PARTIAL_MD5_OFFSETS) {
      if (offset >= book.size) break;
      spark.append((await read(offset, Math.min(1024, book.size - offset))).slice().buffer);
    }
    return spark.end();
  } catch (err) {
    if (err instanceof CloudNotFoundError) throw err;
    return partialMd5Bytes(await account.downloadBytes(book.path));
  }
}

function folderPart(value: string, fallback: string): string {
  const clean = (value || fallback).replace(/[\\/:*?"<>|]/g, '_').replace(/\s+/g, ' ').trim();
  return (clean || fallback).slice(0, 60).trim();
}

const FORMATS = ['epub', 'pdf', 'cbz', 'mobi', 'azw3', 'fb2'];

export async function runImport(
  fs: RootPrefixedCloudFS,
  deviceId: string,
  plan: ImportPlan,
  opts: { onProgress?: (p: ImportProgress) => void; isCanceled?: () => boolean } = {},
): Promise<ImportResult> {
  const account = fs.account();
  const result: ImportResult = { imported: 0, alreadyInNimbus: 0, failed: [], canceled: false };
  const stop = () => !!opts.isCanceled?.();
  const known = new Set(
    Object.values((await loadOrInitCatalog(fs, deviceId)).books)
      .filter((b) => !b.deleted && b.hashes?.partial_md5)
      .map((b) => b.hashes.partial_md5),
  );
  const { coverThumbnail, readFileDetails } = await import('./bookFileDetails');
  let pending: BookCatalogEntry[] = [];
  let saving: Promise<void> = Promise.resolve();
  let done = 0;

  // Saves run one after another, each on a freshly loaded catalog so other devices' changes stay.
  const save = () => {
    const batch = pending;
    pending = [];
    if (!batch.length) return saving;
    saving = saving.then(async () => {
      const catalog = await loadOrInitCatalog(fs, deviceId);
      for (const entry of batch) catalog.books[entry.id] = entry;
      catalog.updated_at = new Date().toISOString();
      catalog.updated_by = deviceId;
      await fs.uploadJson('_sync/catalog.json', catalog);
      await db.catalog.bulkPut(batch);
    });
    return saving;
  };

  await pool(
    plan.books,
    PARALLEL,
    async (book) => {
      opts.onProgress?.({ done, total: plan.books.length, current: book.path });
      try {
        const md5 = await remotePartialMd5(account, book);
        if (known.has(md5)) {
          result.alreadyInNimbus++;
          return;
        }
        known.add(md5);

        let details: BookDetails = detailsFromPath(book.path);
        let source = 'filename';
        if (book.opf) {
          const read = parseOpf(new TextDecoder().decode(await account.downloadBytes(book.opf)));
          if (read.title) {
            details = { ...details, ...read, authors: read.authors?.length ? read.authors : details.authors };
            source = 'opf';
          }
        }

        // Without Calibre's details and cover, the book itself has to be read for them.
        let bytes: Uint8Array | null = null;
        let cover: Blob | null = null;
        if (book.cover) {
          const image = await account.downloadBytes(book.cover);
          cover = await coverThumbnail(new Blob([image.slice().buffer], { type: 'image/jpeg' })).catch(() => null);
        }
        if (!book.opf || !cover) {
          bytes = await account.downloadBytes(book.path);
          const name = book.path.slice(book.path.lastIndexOf('/') + 1);
          const inside = await readFileDetails(bytes, name).catch(() => null);
          if (inside && source === 'filename' && inside.title) {
            details = {
              ...details,
              title: inside.title,
              authors: inside.authors?.length ? inside.authors : details.authors,
              language: inside.language || null,
              tags: inside.tags || [],
            };
            source = 'file';
          }
          cover = cover || inside?.cover || null;
        }

        const id = generateBookId();
        const title = details.title || 'Untitled';
        const authors = details.authors?.length ? details.authors : ['Unknown Author'];
        const filename = book.path.slice(book.path.lastIndexOf('/') + 1);
        const folder = `Books/${folderPart(authors[0], 'Unknown')} - ${folderPart(title, 'Untitled')} [${id}]`;
        if (bytes) await fs.uploadBytes(`${folder}/${filename}`, bytes, 'application/octet-stream');
        else await fs.copyIntoNimbus(book.path, `${folder}/${filename}`);
        if (cover) await fs.uploadBytes(`${folder}/cover.jpg`, cover, 'image/jpeg');

        const now = new Date().toISOString();
        const entry: BookCatalogEntry = {
          id,
          title,
          authors,
          series: details.series || null,
          series_index: details.series_index ?? null,
          tags: details.tags || [],
          language: details.language || null,
          isbn: details.isbn || null,
          calibre_uuid: details.calibre_uuid || null,
          metadata_source: source,
          folder,
          filename,
          // Calibre sorts its books into a folder per author, which is no use as a library folder.
          relative_dir: book.opf ? '' : book.relative_dir,
          format: (FORMATS.includes(book.format) ? book.format : 'epub') as BookCatalogEntry['format'],
          size_bytes: book.size,
          has_cover: !!cover,
          cover_etag: cover ? `v2_${Date.now()}` : null,
          hashes: { partial_md5: md5 },
          imported_from: book.path,
          added_at: now,
          updated_at: now,
          deleted: false,
        };
        await fs.uploadJson(`${folder}/metadata.json`, entry);
        pending.push(entry);
        result.imported++;
        if (pending.length >= SAVE_EVERY) await save();
      } catch (err: any) {
        result.failed.push({ path: book.path, error: err?.message || String(err) });
      } finally {
        done++;
        opts.onProgress?.({ done, total: plan.books.length });
      }
    },
    stop,
  );

  await save();
  result.canceled = stop();
  return result;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(0)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(1)} GB`;
}
