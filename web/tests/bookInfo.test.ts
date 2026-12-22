import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { RootPrefixedCloudFS } from '../src/cloud';
import { BookCatalogEntry, BookInfoShard, CatalogFile, CloudDriver, CloudNotFoundError } from '../src/cloud/types';
import { flushBookEdits, loadBookSources, storeBookChange } from '../src/sync/bookEdits';
import { canReset, coverSource, currentDetails, EditableDetails, mergeBookInfo, shownEntry } from '../src/sync/bookInfo';
import { db } from '../src/sync/db';
import { applyLibraryChange, bookDir } from '../src/sync/folders';
import { syncAllFromCloud } from '../src/sync/syncEngine';

const OLD = '2026-01-01T00:00:00Z';
const LATER = '2099-01-01T00:00:00Z';
const LATER_S = Date.parse(LATER) / 1000;

function book(extra: Partial<BookCatalogEntry> = {}): BookCatalogEntry {
  return {
    id: 'b1', title: 'Dnue', authors: ['F Herbert'], series: 'Dune', series_index: 1, tags: ['x'], folder: 'Books/b1',
    filename: 'b1.epub', format: 'epub', size_bytes: 1, has_cover: true, cover_etag: 'v2_cal_aa', metadata_source: 'calibre',
    hashes: { partial_md5: 'm' }, added_at: OLD, updated_at: OLD, ...extra,
  };
}

const EDIT: EditableDetails = {
  title: 'Dune', authors: ['Frank Herbert', 'Someone'], series: '', series_index: null, tags: ['Sci-Fi', 'Classic'],
  language: 'en', isbn: '9780441013593', description: 'Sand.',
};

class Memory {
  files = new Map<string, Uint8Array>();
  fail: string | null = null;
  driver = {
    uploadBytes: async (p: string, d: Uint8Array | Blob) => {
      if (this.fail && p.endsWith(this.fail)) throw new Error('offline');
      this.files.set(p, d instanceof Uint8Array ? d : new Uint8Array(await d.arrayBuffer()));
    },
    downloadBytes: async (p: string) => {
      const f = this.files.get(p);
      if (!f) throw new CloudNotFoundError(p);
      return f;
    },
    listDir: async (dir: string) => {
      const names = new Set<string>();
      for (const p of this.files.keys()) if (p.startsWith(`${dir}/`)) names.add(p.slice(dir.length + 1).split('/')[0]);
      return Array.from(names, (name) => ({ name, path: `${dir}/${name}`, is_dir: !name.includes('.'), size: 1 }));
    },
    deletePath: async (p: string) => void this.files.delete(p),
  } as unknown as CloudDriver;
  fs = new RootPrefixedCloudFS(this.driver, 'N');
  put(p: string, v: unknown) {
    this.files.set(`N/${p}`, new TextEncoder().encode(typeof v === 'string' ? v : JSON.stringify(v)));
  }
  text(p: string) {
    const f = this.files.get(`N/${p}`);
    return f && new TextDecoder().decode(f);
  }
  json<T = any>(p: string): T {
    return JSON.parse(this.text(p)!);
  }
  catalog = () => this.json<CatalogFile>('_sync/catalog.json').books.b1;
  setBook(b: BookCatalogEntry) {
    this.put('_sync/catalog.json', { version: 1, updated_at: OLD, books: { b1: b } });
  }
}

const cfg = { provider: 'webdav' as const, remoteRoot: 'N', deviceId: 'Web_1' };
const pic = (s: string) => ({ full: new Blob([`${s}-full`]), thumb: new Blob([`${s}-thumb`]) });
let cloud: Memory;

beforeEach(async () => {
  await Promise.all(db.tables.map((t) => t.clear()));
  cloud = new Memory();
  cloud.setBook(book());
  cloud.put('Books/b1/cover.jpg', 'first');
  await syncAllFromCloud(cloud.fs, cfg);
});

const shown = async () => shownEntry((await loadBookSources('b1'))!);

describe('merging book details', () => {
  it('lets the newest record of each field win, and the greater device on a tie', () => {
    const shard = (device_id: string, at: number, title: string): BookInfoShard => ({
      device_id, books: { a: { details: { updated_at: at, value: { title } } } },
    });
    expect(mergeBookInfo([shard('x', 5, 'old'), shard('a', 6, 'new')]).a.details?.value?.title).toBe('new');
    expect(mergeBookInfo([shard('x', 5, 'x'), shard('a', 5, 'a')]).a.details?.value?.title).toBe('x');
  });

  it('shows only what KOReader changed, and only while it is newer than Calibre', () => {
    const fields = { details: { updated_at: Date.parse(OLD) / 1000 + 5, value: { title: 'Dune' } } };
    expect(shownEntry({ entry: book(), fields })).toMatchObject({ title: 'Dune', authors: ['F Herbert'], series: 'Dune' });
    expect(shownEntry({ entry: book({ updated_at: LATER }), fields }).title).toBe('Dnue');
  });

  it('does not take a folder move for a newer edit', () => {
    const fields = { details: { updated_at: 100, value: { title: 'Dune' } } };
    expect(shownEntry({ entry: book({ updated_at: LATER, relative_dir_set_at: LATER }), fields }).title).toBe('Dune');
  });

  it('copes with lists that KOReader wrote back as objects', () => {
    expect(currentDetails({ entry: book({ tags: {} as any }) }).tags).toEqual([]);
  });
});

describe('editing a book', () => {
  it('shows an edit at once and sends it to the catalog and to KOReader', async () => {
    await storeBookChange('b1', { details: EDIT, cover: pic('new') });
    expect(await shown()).toMatchObject({ title: 'Dune', series: null });

    await flushBookEdits(cloud.fs, 'Web_1');
    expect(await db.pendingEdits.count()).toBe(0);
    expect(cloud.catalog()).toMatchObject({ title: 'Dune', series: null, isbn: '9780441013593', has_cover: true });
    expect(cloud.json('Books/b1/metadata.json').title).toBe('Dune');
    expect(cloud.text('Books/b1/cover.jpg')).toBe('new-thumb');
    expect(cloud.text('Books/b1/cover_original.jpg')).toBe('first');
    const { details, cover } = cloud.json<BookInfoShard>('_sync/devices/Web_1/bookinfo.json').books.b1;
    expect(details?.value).toEqual({
      title: 'Dune', authors: 'Frank Herbert\nSomeone', language: 'en', keywords: 'Sci-Fi\nClassic', description: 'Sand.',
    });
    expect(cover?.value?.ext).toBe('jpg');
    expect(cloud.text('_sync/devices/Web_1/covers/b1.jpg')).toBe('new-full');
    expect(currentDetails((await loadBookSources('b1'))!)).toEqual(EDIT);
    await syncAllFromCloud(cloud.fs, cfg);
    expect(currentDetails((await loadBookSources('b1'))!)).toEqual(EDIT);
  });

  it('keeps an edit that could not be sent, and still saves the first cover on a retry', async () => {
    await storeBookChange('b1', { cover: pic('new') });
    cloud.fail = 'catalog.json';
    await expect(flushBookEdits(cloud.fs, 'Web_1')).rejects.toThrow('offline');
    expect(await db.pendingEdits.count()).toBe(1);
    cloud.fail = null;
    await flushBookEdits(cloud.fs, 'Web_1');
    expect(cloud.text('Books/b1/cover_original.jpg')).toBe('first');
    expect(cloud.text('Books/b1/cover.jpg')).toBe('new-thumb');
  });

  it('goes back to the first details and cover after several edits', async () => {
    for (const title of ['One', 'Two']) {
      await storeBookChange('b1', { details: { ...EDIT, title }, cover: pic(title) });
      await flushBookEdits(cloud.fs, 'Web_1');
    }
    expect(canReset((await loadBookSources('b1'))!)).toEqual({ details: true, cover: true });
    await storeBookChange('b1', { details: null, cover: null });
    expect((await shown()).title).toBe('Dnue');
    await flushBookEdits(cloud.fs, 'Web_1');
    expect(cloud.catalog()).toMatchObject({ title: 'Dnue', authors: ['F Herbert'], series: 'Dune', series_index: 1, tags: ['x'] });
    expect(cloud.text('Books/b1/cover.jpg')).toBe('first');
    expect(cloud.json('_sync/devices/Web_1/bookinfo.json').books.b1.details.removed).toBe(true);
    expect(canReset((await loadBookSources('b1'))!)).toEqual({ details: false, cover: false });
  });

  it('gives way to a later Calibre update, even from a plugin without edit times', async () => {
    await storeBookChange('b1', { details: EDIT, cover: pic('new') });
    await flushBookEdits(cloud.fs, 'Web_1');
    // Older Calibre plugins write their own fields and keep the ones they do not know.
    cloud.setBook({ ...cloud.catalog(), title: 'From Calibre', cover_etag: 'v2_cal_bb', updated_at: LATER });
    await syncAllFromCloud(cloud.fs, cfg);
    expect((await shown()).title).toBe('From Calibre');
    const sources = (await loadBookSources('b1'))!;
    expect(coverSource(sources)?.path).toBe('Books/b1/cover.jpg');
    expect(canReset(sources)).toEqual({ details: false, cover: false });

    // The next edit remembers Calibre's version as the one to go back to.
    await storeBookChange('b1', { details: EDIT });
    await flushBookEdits(cloud.fs, 'Web_1');
    expect(cloud.catalog()).toMatchObject({ title: 'Dune', details_original: { title: 'From Calibre' } });
    expect(cloud.catalog().details_updated_at).toBeGreaterThan(LATER_S);
  });

  it('drops an unsent edit when a later one was made elsewhere', async () => {
    await storeBookChange('b1', { details: EDIT });
    cloud.setBook(book({ title: 'From Calibre', updated_at: LATER }));
    await flushBookEdits(cloud.fs, 'Web_1');
    expect(cloud.catalog().title).toBe('From Calibre');
    expect(await db.pendingEdits.count()).toBe(0);
  });

  it('leaves the book in its folder when the series changes', async () => {
    const folder = bookDir(await shown());
    await storeBookChange('b1', { details: { ...EDIT, series: 'Another' } });
    expect(bookDir(await shown())).toBe(folder);
    await flushBookEdits(cloud.fs, 'Web_1');
    expect(cloud.catalog().series).toBe('Another');
    expect(bookDir(cloud.catalog())).toBe(folder);
  });

  it('survives moving the book to a folder', async () => {
    await storeBookChange('b1', { details: EDIT });
    await flushBookEdits(cloud.fs, 'Web_1');
    await applyLibraryChange(cloud.fs, 'Web_1', { moves: { b1: { dir: 'Shelf' } }, deleteIds: [] });
    expect(await shown()).toMatchObject({ title: 'Dune', relative_dir: 'Shelf' });
  });

  it('does not let a details edit bring back an older cover', async () => {
    cloud.put('_sync/devices/Kobo_1/bookinfo.json', {
      device_id: 'Kobo_1', books: { b1: { cover: { updated_at: Date.parse(OLD) / 1000 + 9, value: { ext: 'png', sha256: 'ab' } } } },
    });
    await syncAllFromCloud(cloud.fs, cfg);
    await storeBookChange('b1', { details: EDIT });
    await syncAllFromCloud(cloud.fs, cfg);
    expect(coverSource((await loadBookSources('b1'))!)?.etag).toBe('info_ab');
    expect(cloud.catalog().cover_updated_at).toBe(Date.parse(OLD) / 1000);
  });

  it('takes a newer cover from KOReader out of its own folder', async () => {
    cloud.put('_sync/devices/Kobo_1/bookinfo.json', {
      device_id: 'Kobo_1', books: { b1: { cover: { updated_at: LATER_S, value: { ext: 'png', sha256: 'ab' } } } },
    });
    await syncAllFromCloud(cloud.fs, cfg);
    expect(coverSource((await loadBookSources('b1'))!)).toEqual({
      path: '_sync/devices/Kobo_1/covers/b1.png', etag: 'info_ab', thumbnail: false,
    });
  });
});
