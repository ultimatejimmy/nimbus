/**
 * Cloud library folders. A folder is virtual: it is the `relative_dir` shared by catalog
 * entries, so moving books only rewrites the catalog (book files stay where they are).
 * Mirrors the cut/paste rules of the KOReader plugin (nimbus_clipboard.lua).
 */
import { RootPrefixedCloudFS } from '../cloud';
import { BookCatalogEntry, CloudNotFoundError } from '../cloud/types';
import { db } from './db';
import { loadOrInitCatalog } from './syncEngine';

export type LibraryItem = { kind: 'folder'; path: string } | { kind: 'book'; id: string };

export interface FolderListing {
  folders: { path: string; name: string; books: BookCatalogEntry[] }[];
  books: BookCatalogEntry[];
}

export interface PasteConflict {
  name: string;
  /** Only a book may replace a book; folders are never overwritten. */
  canReplace: boolean;
  incoming: BookCatalogEntry | null;
  existing: BookCatalogEntry | null;
}

export type ConflictChoice = 'keep' | 'replace' | 'skip' | 'cancel';

export interface ConflictAnswer {
  choice: ConflictChoice;
  applyToAll?: boolean;
}

export interface LibraryChange {
  /** Book id -> new folder, and new file name when it had to be renamed. */
  moves: Record<string, { dir: string; filename?: string }>;
  deleteIds: string[];
}

export interface PastePlan extends LibraryChange {
  /** Old and new paths of every folder that moves, including empty ones. */
  folderMoves: { from: string; to: string }[];
  moved: LibraryItem[];
  /** Items not moved, which stay on the clipboard. */
  left: LibraryItem[];
  canceled: boolean;
}

export function normalizeDir(path?: string | null): string {
  return String(path || '')
    .replace(/\\/g, '/')
    .split('/')
    .filter((s) => s && s !== '.' && s !== '..')
    .join('/');
}

export function parentDir(path: string): string {
  const i = path.lastIndexOf('/');
  return i < 0 ? '' : path.slice(0, i);
}

export function baseName(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1);
}

export function joinDir(dir: string, name: string): string {
  return dir ? `${dir}/${name}` : name;
}

function isWithin(path: string, dir: string): boolean {
  return path === dir || path.startsWith(`${dir}/`);
}

/** The folder a book is shown in, the same way the KOReader Cloud tab decides it. */
export function bookDir(book: BookCatalogEntry): string {
  const dir = normalizeDir(book.relative_dir);
  if (dir || book.relative_dir_set_at) return dir;
  return String(book.series || '')
    .replace(/[\\/:*?"<>|]/g, '_')
    .replace(/\s+/g, ' ')
    .replace(/^[\s.]+/, '')
    .trimEnd();
}

/** Every folder in the library, including parents and folders that are still empty. */
export function allFolders(books: BookCatalogEntry[], emptyFolders: string[] = []): Set<string> {
  const out = new Set<string>();
  const add = (path: string) => {
    for (let p = path; p; p = parentDir(p)) out.add(p);
  };
  for (const b of books) if (!b.deleted) add(bookDir(b));
  for (const f of emptyFolders) add(normalizeDir(f));
  return out;
}

export function booksInFolder(books: BookCatalogEntry[], path: string): BookCatalogEntry[] {
  return books.filter((b) => !b.deleted && path !== '' && isWithin(bookDir(b), path));
}

export function listFolder(books: BookCatalogEntry[], dir: string, emptyFolders: string[] = []): FolderListing {
  const folders = Array.from(allFolders(books, emptyFolders))
    .filter((p) => parentDir(p) === dir)
    .map((path) => ({ path, name: baseName(path), books: booksInFolder(books, path) }))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  return { folders, books: books.filter((b) => !b.deleted && bookDir(b) === dir) };
}

/** Why the clipboard cannot be pasted into `dest`, or null when it can. */
export function pasteBlocker(
  items: LibraryItem[],
  books: BookCatalogEntry[],
  dest: string,
): 'none' | 'inside' | 'same' | null {
  if (items.length === 0) return 'none';
  let elsewhere = false;
  for (const item of items) {
    if (item.kind === 'folder') {
      if (isWithin(dest, item.path)) return 'inside';
      if (parentDir(item.path) !== dest) elsewhere = true;
    } else {
      const book = books.find((b) => b.id === item.id);
      if (book && bookDir(book) !== dest) elsewhere = true;
    }
  }
  return elsewhere ? null : 'same';
}

/** A free name, numbered like "Book (2).epub". */
export function availableName(name: string, isFolder: boolean, taken: (candidate: string) => boolean): string {
  const dot = isFolder ? -1 : name.lastIndexOf('.');
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : '';
  for (let n = 2; ; n++) {
    const candidate = `${stem} (${n})${ext}`;
    if (!taken(candidate)) return candidate;
  }
}

export function folderNameError(name: string): string | null {
  if (!name) return 'Enter a folder name.';
  if (/[\\/:*?"<>|]/.test(name) || name.startsWith('.')) return 'Folder name contains invalid characters.';
  return null;
}

/** Works out what pasting cut items into `dest` changes, asking about each name already taken. */
export async function planPaste(
  allBooks: BookCatalogEntry[],
  emptyFolders: string[],
  items: LibraryItem[],
  dest: string,
  ask: (conflict: PasteConflict, remaining: number) => Promise<ConflictAnswer>,
): Promise<PastePlan> {
  const plan: PastePlan = { moves: {}, deleteIds: [], folderMoves: [], moved: [], left: [], canceled: false };
  // The library as it will look, so that later items collide with earlier ones.
  const books = allBooks.filter((b) => !b.deleted).map((b) => ({ ...b, relative_dir: bookDir(b), relative_dir_set_at: 'planned' }));
  let empties = emptyFolders.map(normalizeDir);
  let standing: ConflictChoice | null = null;

  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  const bookNamed = (name: string, self?: string) =>
    books.find((b) => b.id !== self && b.relative_dir === dest && same(b.filename, name));
  const folderNamed = (name: string) =>
    Array.from(allFolders(books, empties)).find((p) => parentDir(p) === dest && same(baseName(p), name));
  const nameOf = (item: LibraryItem) =>
    item.kind === 'folder' ? baseName(item.path) : books.find((b) => b.id === item.id)?.filename;

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const book = item.kind === 'book' ? books.find((b) => b.id === item.id) : undefined;
    const exists = item.kind === 'folder' ? allFolders(books, empties).has(item.path) : !!book;
    if (!exists) continue; // gone since it was cut
    const from = item.kind === 'folder' ? parentDir(item.path) : book!.relative_dir;
    if (from === dest || (item.kind === 'folder' && isWithin(dest, item.path))) {
      plan.left.push(item);
      continue;
    }

    let name = nameOf(item)!;
    const taken = (candidate: string) => !!bookNamed(candidate, book?.id) || !!folderNamed(candidate);
    if (taken(name)) {
      const existing = bookNamed(name, book?.id) || null;
      const canReplace = item.kind === 'book' && !!existing && !folderNamed(name);
      let choice: ConflictChoice;
      if (standing && (standing !== 'replace' || canReplace)) {
        choice = standing;
      } else {
        const remaining = items.slice(i + 1).filter((next) => {
          const n = nameOf(next);
          return !!n && taken(n);
        }).length;
        const answer = await ask({ name, canReplace, incoming: book || null, existing }, remaining);
        choice = answer.choice;
        if (answer.applyToAll && choice !== 'cancel') standing = choice;
      }
      if (choice === 'cancel') {
        plan.canceled = true;
        plan.left.push(...items.slice(i));
        break;
      }
      if (choice === 'replace' && canReplace) {
        plan.deleteIds.push(existing!.id);
        delete plan.moves[existing!.id];
        books.splice(books.indexOf(existing!), 1);
      } else if (choice === 'keep') {
        name = availableName(name, item.kind === 'folder', taken);
      } else {
        plan.left.push(item);
        continue;
      }
    }

    if (item.kind === 'book') {
      const renamed = name !== book!.filename;
      book!.relative_dir = dest;
      if (renamed) book!.filename = name;
      plan.moves[book!.id] = renamed ? { dir: dest, filename: name } : { dir: dest };
    } else {
      const to = joinDir(dest, name);
      const remap = (path: string) => (isWithin(path, item.path) ? to + path.slice(item.path.length) : path);
      for (const b of books) {
        if (!isWithin(b.relative_dir, item.path)) continue;
        b.relative_dir = remap(b.relative_dir);
        plan.moves[b.id] = { ...plan.moves[b.id], dir: b.relative_dir };
      }
      empties = empties.map(remap);
      plan.folderMoves.push({ from: item.path, to });
    }
    plan.moved.push(item);
  }
  return plan;
}

/** The change that renames a folder in place. */
export function planRename(books: BookCatalogEntry[], path: string, newName: string): LibraryChange {
  const to = joinDir(parentDir(path), newName);
  const moves: LibraryChange['moves'] = {};
  for (const b of booksInFolder(books, path)) moves[b.id] = { dir: to + bookDir(b).slice(path.length) };
  return { moves, deleteIds: [] };
}

/** Rewrites folder paths kept outside the catalog (empty folders, current folder). */
export function remapDir(path: string, moves: { from: string; to: string }[]): string {
  return moves.reduce((p, m) => (isWithin(p, m.from) ? m.to + p.slice(m.from.length) : p), path);
}

/**
 * Saves moves and deletions to the cloud in one catalog write, on a freshly loaded catalog
 * so that other devices' changes are kept.
 */
export async function applyLibraryChange(
  fs: RootPrefixedCloudFS,
  deviceId: string,
  change: LibraryChange,
): Promise<void> {
  if (Object.keys(change.moves).length === 0 && change.deleteIds.length === 0) return;
  const before = await loadOrInitCatalog(fs, deviceId);

  // A renamed book is uploaded under its new name first; the old file goes once the catalog points away from it.
  for (const [id, move] of Object.entries(change.moves)) {
    const entry = before.books[id];
    if (!move.filename || !entry || entry.deleted || move.filename === entry.filename) continue;
    const bytes = await fs.downloadBytes(`${entry.folder}/${entry.filename}`);
    await fs.uploadBytes(`${entry.folder}/${move.filename}`, bytes, 'application/octet-stream');
  }

  const catalog = await loadOrInitCatalog(fs, deviceId);
  const now = new Date().toISOString();
  const changed: BookCatalogEntry[] = [];
  const oldPaths: string[] = [];

  for (const [id, move] of Object.entries(change.moves)) {
    const entry = catalog.books[id];
    if (!entry || entry.deleted) continue;
    if (move.filename && move.filename !== entry.filename) {
      oldPaths.push(`${entry.folder}/${entry.filename}`);
      entry.filename = move.filename;
    }
    entry.relative_dir = move.dir;
    entry.relative_dir_set_at = now;
    entry.updated_at = now;
    changed.push(entry);
  }

  const deleted: BookCatalogEntry[] = [];
  for (const id of change.deleteIds) {
    const entry = catalog.books[id];
    if (!entry || entry.deleted) continue;
    entry.deleted = true;
    entry.updated_at = now;
    deleted.push(entry);
  }

  catalog.updated_at = now;
  catalog.updated_by = deviceId;
  await fs.uploadJson('_sync/catalog.json', catalog);

  const liveFolders = new Set(Object.values(catalog.books).filter((b) => !b.deleted).map((b) => b.folder));
  for (const entry of deleted) {
    if (entry.folder && !liveFolders.has(entry.folder)) oldPaths.push(entry.folder);
  }
  for (const path of oldPaths) {
    try {
      await fs.deletePath(path);
    } catch (err) {
      if (!(err instanceof CloudNotFoundError)) console.warn('Cloud delete failed for', path, err);
    }
  }

  await db.transaction('rw', [db.catalog, db.books, db.covers], async () => {
    await db.catalog.bulkPut(changed);
    for (const entry of deleted) {
      await db.catalog.delete(entry.id);
      await db.books.delete(entry.id);
      await db.covers.delete(entry.id);
    }
  });
}
