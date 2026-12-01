import { useEffect, useRef, useState } from 'react';
import { RootPrefixedCloudFS } from '../../cloud';
import { BookCatalogEntry } from '../../cloud/types';
import {
  allFolders,
  applyLibraryChange,
  baseName,
  booksInFolder,
  ConflictAnswer,
  folderNameError,
  joinDir,
  LibraryItem,
  parentDir,
  PasteConflict,
  planPaste,
  planRename,
  remapDir,
} from '../../sync/folders';
import { loadOrInitCatalog } from '../../sync/syncEngine';

export interface Clipboard {
  items: LibraryItem[];
  sourceDir: string;
}

export interface PendingConflict {
  dest: string;
  conflict: PasteConflict;
  remaining: number;
  reply: (answer: ConflictAnswer) => void;
}

interface Options {
  books: BookCatalogEntry[];
  fs: RootPrefixedCloudFS | null;
  deviceId: string;
  /** Identifies the connected library; folder state is dropped when it changes. */
  libraryKey: string;
  syncing: boolean;
  onNeedConnect: () => void;
  onChanged: () => Promise<void>;
}

const EMPTY_KEY = 'nimbus_web_empty_folders_v1';

function readEmptyFolders(libraryKey: string): string[] {
  try {
    const all = JSON.parse(localStorage.getItem(EMPTY_KEY) || '{}');
    return Array.isArray(all[libraryKey]) ? all[libraryKey] : [];
  } catch {
    return [];
  }
}

function writeEmptyFolders(libraryKey: string, folders: string[]): void {
  try {
    const all = JSON.parse(localStorage.getItem(EMPTY_KEY) || '{}');
    all[libraryKey] = folders;
    localStorage.setItem(EMPTY_KEY, JSON.stringify(all));
  } catch {
    // ignore
  }
}

/** Current folder, cut clipboard and folder actions. Held by App so it outlives tab switches. */
export function useLibraryFolders(opts: Options) {
  const { books, fs, deviceId, libraryKey } = opts;
  const [dir, setDir] = useState('');
  const [clipboard, setClipboard] = useState<Clipboard | null>(null);
  const [empty, setEmpty] = useState(() => ({ key: libraryKey, folders: readEmptyFolders(libraryKey) }));
  const [working, setWorking] = useState(false);
  const [notice, setNotice] = useState<{ text: string; isError: boolean } | null>(null);
  const [pendingConflict, setPendingConflict] = useState<PendingConflict | null>(null);
  const running = useRef(false);

  if (empty.key !== libraryKey) {
    setEmpty({ key: libraryKey, folders: readEmptyFolders(libraryKey) });
    setDir('');
    setClipboard(null);
  }
  const emptyFolders = empty.folders;

  const saveEmpty = (folders: string[]) => {
    writeEmptyFolders(libraryKey, folders);
    setEmpty({ key: libraryKey, folders });
  };

  // Once a new folder holds a book it lives in the catalog, so the local placeholder goes.
  useEffect(() => {
    const used = allFolders(books);
    const still = empty.folders.filter((f) => !used.has(f));
    if (still.length !== empty.folders.length) {
      writeEmptyFolders(empty.key, still);
      setEmpty({ key: empty.key, folders: still });
    }
  }, [books, empty]);

  useEffect(() => {
    if (!notice || notice.isError) return;
    const timer = setTimeout(() => setNotice(null), 3500);
    return () => clearTimeout(timer);
  }, [notice]);

  /** Runs one cloud change at a time, against a freshly loaded catalog. */
  const run = async (
    failure: string,
    task: (cloud: RootPrefixedCloudFS, fresh: BookCatalogEntry[]) => Promise<void>,
  ) => {
    if (!fs) {
      opts.onNeedConnect();
      return;
    }
    if (running.current) return;
    running.current = true;
    setWorking(true);
    setNotice(null);
    try {
      const catalog = await loadOrInitCatalog(fs, deviceId);
      await task(fs, Object.values(catalog.books).filter((b) => !b.deleted));
      await opts.onChanged();
    } catch (e: any) {
      console.error(failure, e);
      setNotice({ text: `${failure} ${e?.message || String(e)}`, isError: true });
    } finally {
      running.current = false;
      setWorking(false);
      setPendingConflict(null);
    }
  };

  const cut = (items: LibraryItem[]) => {
    if (items.length > 0) setClipboard({ items, sourceDir: dir });
  };

  const paste = (dest: string) => {
    if (!clipboard) return;
    return run('Could not move.', async (cloud, fresh) => {
      const plan = await planPaste(fresh, emptyFolders, clipboard.items, dest, (conflict, remaining) =>
        new Promise<ConflictAnswer>((resolve) => {
          setPendingConflict({
            dest,
            conflict,
            remaining,
            reply: (answer) => {
              setPendingConflict(null);
              resolve(answer);
            },
          });
        }),
      );
      await applyLibraryChange(cloud, deviceId, plan);
      saveEmpty(emptyFolders.map((f) => remapDir(f, plan.folderMoves)));
      setClipboard(plan.left.length > 0 ? { ...clipboard, items: plan.left } : null);
      if (plan.moved.length > 0) setNotice({ text: `Moved ${plan.moved.length} item(s).`, isError: false });
    });
  };

  /** @returns an error to show next to the name field, or null when the folder was made. */
  const newFolder = (parent: string, name: string): string | null => {
    const clean = name.trim();
    const invalid = folderNameError(clean);
    if (invalid) return invalid;
    const taken = Array.from(allFolders(books, emptyFolders)).some(
      (f) => parentDir(f) === parent && baseName(f).toLowerCase() === clean.toLowerCase(),
    );
    if (taken) return 'A folder with that name is already here.';
    saveEmpty([...emptyFolders, joinDir(parent, clean)]);
    return null;
  };

  const renameError = (path: string, name: string): string | null => {
    const clean = name.trim();
    const invalid = folderNameError(clean);
    if (invalid) return invalid;
    const taken = Array.from(allFolders(books, emptyFolders)).some(
      (f) => f !== path && parentDir(f) === parentDir(path) && baseName(f).toLowerCase() === clean.toLowerCase(),
    );
    return taken ? 'A folder with that name is already here.' : null;
  };

  const rename = (path: string, name: string) => {
    const clean = name.trim();
    if (clean === baseName(path)) return;
    return run('Rename failed.', async (cloud, fresh) => {
      await applyLibraryChange(cloud, deviceId, planRename(fresh, path, clean));
      const moves = [{ from: path, to: joinDir(parentDir(path), clean) }];
      saveEmpty(emptyFolders.map((f) => remapDir(f, moves)));
      setClipboard(null);
      setNotice({ text: `Renamed to “${clean}”.`, isError: false });
    });
  };

  /** Books to delete for a selection: the chosen books and everything inside the chosen folders. */
  const idsForDelete = (items: LibraryItem[]): string[] => {
    const ids = new Set<string>();
    for (const item of items) {
      if (item.kind === 'book') ids.add(item.id);
      else for (const b of booksInFolder(books, item.path)) ids.add(b.id);
    }
    return Array.from(ids);
  };

  const remove = (items: LibraryItem[]) => {
    const ids = idsForDelete(items);
    const folderPaths = items.flatMap((i) => (i.kind === 'folder' ? [i.path] : []));
    const kept = emptyFolders.filter((f) => !folderPaths.some((p) => f === p || f.startsWith(`${p}/`)));
    // Folders that never held a book exist only in this browser.
    if (ids.length === 0) {
      saveEmpty(kept);
      return;
    }
    return run('Failed to delete from cloud.', async (cloud) => {
      await applyLibraryChange(cloud, deviceId, { moves: {}, deleteIds: ids });
      saveEmpty(kept);
      setNotice({ text: `Deleted ${ids.length} book(s) from Cloud.`, isError: false });
    });
  };

  return {
    dir,
    setDir,
    emptyFolders,
    clipboard,
    clearClipboard: () => setClipboard(null),
    cut,
    paste,
    newFolder,
    renameError,
    rename,
    remove,
    idsForDelete,
    busy: working || opts.syncing,
    working,
    notice,
    dismissNotice: () => setNotice(null),
    pendingConflict,
  };
}

export type LibraryFolders = ReturnType<typeof useLibraryFolders>;
