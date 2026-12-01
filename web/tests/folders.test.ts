import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { RootPrefixedCloudFS } from '../src/cloud';
import { BookCatalogEntry, CatalogFile, CloudDriver, CloudNotFoundError } from '../src/cloud/types';
import {
  applyLibraryChange,
  bookDir,
  ConflictAnswer,
  listFolder,
  pasteBlocker,
  planPaste,
  planRename,
} from '../src/sync/folders';

function book(id: string, dir: string, extra: Partial<BookCatalogEntry> = {}): BookCatalogEntry {
  return {
    id,
    title: id,
    authors: ['A'],
    folder: `Books/${id}`,
    filename: `${id}.epub`,
    relative_dir: dir,
    format: 'epub',
    size_bytes: 1,
    has_cover: false,
    hashes: { partial_md5: id },
    added_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    ...extra,
  };
}

const never = async (): Promise<ConflictAnswer> => {
  throw new Error('no conflict expected');
};

describe('cloud folders', () => {
  it('lists folders, parents and empty folders', () => {
    const books = [book('a', ''), book('b', 'Sci-Fi/Dune'), book('c', '', { series: 'Saga: One' })];
    const root = listFolder(books, '', ['New']);
    expect(root.folders.map((f) => f.path)).toEqual(['New', 'Saga_ One', 'Sci-Fi']);
    expect(root.books.map((b) => b.id)).toEqual(['a']);
    expect(listFolder(books, 'Sci-Fi').folders.map((f) => f.path)).toEqual(['Sci-Fi/Dune']);
  });

  it('keeps a series book at the top once it was moved there', () => {
    expect(bookDir(book('a', '', { series: 'Saga', relative_dir_set_at: 'x' }))).toBe('');
  });

  it('blocks pasting into itself or where the items already are', () => {
    const books = [book('a', 'X')];
    expect(pasteBlocker([{ kind: 'folder', path: 'X' }], books, 'X/Y')).toBe('inside');
    expect(pasteBlocker([{ kind: 'book', id: 'a' }], books, 'X')).toBe('same');
    expect(pasteBlocker([{ kind: 'book', id: 'a' }], books, '')).toBeNull();
  });

  it('moves a folder with its sub-folders and books', async () => {
    const books = [book('a', 'X'), book('b', 'X/Y'), book('c', 'Other')];
    const plan = await planPaste(books, ['X/Empty'], [{ kind: 'folder', path: 'X' }], 'Other', never);
    expect(plan.moves).toEqual({ a: { dir: 'Other/X' }, b: { dir: 'Other/X/Y' } });
    expect(plan.folderMoves).toEqual([{ from: 'X', to: 'Other/X' }]);
    expect(plan.left).toEqual([]);
  });

  it('numbers a folder whose name is taken, and never offers to replace it', async () => {
    const books = [book('a', 'X'), book('b', 'Dest/x')];
    const plan = await planPaste(books, [], [{ kind: 'folder', path: 'X' }], 'Dest', async (c) => {
      expect(c.canReplace).toBe(false);
      return { choice: 'keep' };
    });
    expect(plan.moves.a).toEqual({ dir: 'Dest/X (2)' });
  });

  it('applies one answer to the remaining conflicts', async () => {
    const books = [
      book('a', 'S', { filename: 'one.epub' }),
      book('b', 'S', { filename: 'two.epub' }),
      book('c', 'D', { filename: 'one.epub' }),
      book('d', 'D', { filename: 'two.epub' }),
    ];
    let asked = 0;
    const items = [
      { kind: 'book' as const, id: 'a' },
      { kind: 'book' as const, id: 'b' },
    ];
    const plan = await planPaste(books, [], items, 'D', async (_c, remaining) => {
      asked++;
      expect(remaining).toBe(1);
      return { choice: 'replace', applyToAll: true };
    });
    expect(asked).toBe(1);
    expect(plan.deleteIds).toEqual(['c', 'd']);
    expect(Object.keys(plan.moves)).toEqual(['a', 'b']);
  });

  it('leaves skipped and unreached items on the clipboard', async () => {
    const books = [
      book('a', 'S', { filename: 'one.epub' }),
      book('b', 'S'),
      book('c', 'S', { filename: 'two.epub' }),
      book('d', 'D', { filename: 'one.epub' }),
      book('e', 'D', { filename: 'two.epub' }),
    ];
    const answers: ConflictAnswer[] = [{ choice: 'skip' }, { choice: 'cancel' }];
    const items = ['a', 'b', 'c'].map((id) => ({ kind: 'book' as const, id }));
    const plan = await planPaste(books, [], items, 'D', async () => answers.shift()!);
    expect(plan.canceled).toBe(true);
    expect(Object.keys(plan.moves)).toEqual(['b']);
    expect(plan.left.map((i) => (i as { id: string }).id)).toEqual(['a', 'c']);
  });

  it('renames a folder in place', () => {
    const books = [book('a', 'P/Old'), book('b', 'P/Old/Sub'), book('c', 'P/Older')];
    expect(planRename(books, 'P/Old', 'New').moves).toEqual({ a: { dir: 'P/New' }, b: { dir: 'P/New/Sub' } });
  });

  it('writes moves, renames and replacements to the cloud', async () => {
    const files = new Map<string, Uint8Array>();
    const driver: CloudDriver = {
      testConnection: async () => 'ok',
      ensurePath: async (p) => p,
      uploadBytes: async (p, data) => {
        files.set(p, data as Uint8Array);
      },
      downloadBytes: async (p) => {
        const hit = files.get(p);
        if (!hit) throw new CloudNotFoundError(p);
        return hit;
      },
      listDir: async () => [],
      deletePath: async (p) => {
        for (const key of Array.from(files.keys())) if (key === p || key.startsWith(`${p}/`)) files.delete(key);
      },
    };
    const fs = new RootPrefixedCloudFS(driver, 'Nimbus');
    const catalog: CatalogFile = {
      version: 1,
      updated_at: 'x',
      books: { a: book('a', 'S'), b: book('b', 'D'), other: book('other', 'Z') },
    };
    await fs.uploadJson('_sync/catalog.json', catalog);
    await fs.uploadBytes('Books/a/a.epub', new Uint8Array([1]));
    await fs.uploadBytes('Books/b/b.epub', new Uint8Array([2]));

    await applyLibraryChange(fs, 'web', { moves: { a: { dir: 'D', filename: 'a (2).epub' } }, deleteIds: ['b'] });

    const saved = await fs.downloadJson<CatalogFile>('_sync/catalog.json');
    expect(saved.books.a.relative_dir).toBe('D');
    expect(saved.books.a.filename).toBe('a (2).epub');
    expect(saved.books.a.relative_dir_set_at).toBeTruthy();
    expect(saved.books.b.deleted).toBe(true);
    expect(saved.books.other.relative_dir).toBe('Z');
    expect(files.has('Nimbus/Books/a/a (2).epub')).toBe(true);
    expect(files.has('Nimbus/Books/a/a.epub')).toBe(false);
    expect(files.has('Nimbus/Books/b/b.epub')).toBe(false);
  });
});
