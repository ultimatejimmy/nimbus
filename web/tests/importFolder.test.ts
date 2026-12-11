import { describe, expect, it } from 'vitest';
import 'fake-indexeddb/auto';
import { RootPrefixedCloudFS } from '../src/cloud';
import { CloudDriver, CloudEntry, CloudNotFoundError } from '../src/cloud/types';
import { selectSourceBooks } from '../src/sync/folderBooks';
import { planImport, runImport } from '../src/sync/importFolder';

/** A cloud held in memory, with paths from the account root. */
class MemoryDriver implements CloudDriver {
  files = new Map<string, Uint8Array>();
  copies = 0;
  async testConnection() {
    return 'memory';
  }
  async ensurePath(dir: string) {
    return dir;
  }
  async uploadBytes(path: string, data: Uint8Array | Blob) {
    this.files.set(path, data instanceof Blob ? new Uint8Array(await data.arrayBuffer()) : data);
  }
  async downloadBytes(path: string) {
    const data = this.files.get(path);
    if (!data) throw new CloudNotFoundError(path);
    return data;
  }
  async downloadRange(path: string, start: number, length: number) {
    return (await this.downloadBytes(path)).slice(start, start + length);
  }
  async copyFile(from: string, to: string) {
    this.copies++;
    this.files.set(to, await this.downloadBytes(from));
  }
  async listDir(dir: string): Promise<CloudEntry[]> {
    const out = new Map<string, CloudEntry>();
    for (const [path, data] of this.files) {
      if (dir && !path.startsWith(`${dir}/`)) continue;
      const rest = dir ? path.slice(dir.length + 1) : path;
      const name = rest.split('/')[0];
      const isDir = rest.includes('/');
      out.set(name, { name, path: dir ? `${dir}/${name}` : name, is_dir: isDir, size: isDir ? 0 : data.length });
    }
    return [...out.values()];
  }
  async deletePath(path: string) {
    this.files.delete(path);
  }
}

const text = (s: string) => new TextEncoder().encode(s);
const book = (seed: string) => text(seed.repeat(300));

describe('importing a cloud folder', () => {
  it('copies new books into Nimbus once and leaves the folder alone', async () => {
    const drv = new MemoryDriver();
    drv.files.set('Library/metadata.db', text('db'));
    drv.files.set('Library/Frank Herbert/Dune (1)/Dune.epub', book('dune'));
    drv.files.set('Library/Frank Herbert/Dune (1)/Dune.mobi', book('dune-mobi'));
    drv.files.set(
      'Library/Frank Herbert/Dune (1)/metadata.opf',
      text('<dc:title>Dune</dc:title><dc:creator>Frank Herbert</dc:creator><meta name="calibre:series" content="Dune"/>'),
    );
    drv.files.set('Library/Frank Herbert/Dune (1)/cover.jpg', text('jpg'));
    drv.files.set('Library/Jane Austen/Emma (2)/Emma.epub', book('emma'));
    drv.files.set('Library/Jane Austen/Emma (2)/metadata.opf', text('<dc:title>Emma</dc:title><dc:creator>Jane Austen</dc:creator>'));
    const original = new Map(drv.files);
    const fs = new RootPrefixedCloudFS(drv, 'Nimbus');

    const plan = await planImport(fs, 'Web-Test', 'Library');
    expect(plan.calibre).toBe(true);
    expect(plan.books.map((b) => b.path)).toEqual([
      'Library/Frank Herbert/Dune (1)/Dune.epub',
      'Library/Jane Austen/Emma (2)/Emma.epub',
    ]);

    const result = await runImport(fs, 'Web-Test', plan);
    expect(result).toMatchObject({ imported: 2, alreadyInNimbus: 0, failed: [] });
    for (const [path, data] of original) expect(drv.files.get(path)).toEqual(data);

    const catalog = JSON.parse(new TextDecoder().decode(drv.files.get('Nimbus/_sync/catalog.json')!));
    const entries = Object.values<any>(catalog.books).sort((a, b) => a.title.localeCompare(b.title));
    expect(entries.map((e) => [e.title, e.authors[0], e.relative_dir, e.imported_from])).toEqual([
      ['Dune', 'Frank Herbert', '', 'Library/Frank Herbert/Dune (1)/Dune.epub'],
      ['Emma', 'Jane Austen', '', 'Library/Jane Austen/Emma (2)/Emma.epub'],
    ]);
    expect(entries[0].series).toBe('Dune');
    expect(drv.files.get(`Nimbus/${entries[0].folder}/Dune.epub`)).toEqual(book('dune'));

    // Running it again finds nothing new.
    const again = await planImport(fs, 'Web-Test', 'Library');
    expect(again.books).toEqual([]);
    expect(again.alreadyImported).toBe(2);
  });

  it('skips a book Nimbus already has under another name', async () => {
    const drv = new MemoryDriver();
    drv.files.set('Old/a.epub', book('same'));
    drv.files.set('New/Some Author - Same Book.epub', book('same'));
    const fs = new RootPrefixedCloudFS(drv, 'Nimbus');
    await runImport(fs, 'Web-Test', await planImport(fs, 'Web-Test', 'Old'));
    const result = await runImport(fs, 'Web-Test', await planImport(fs, 'Web-Test', 'New'));
    expect(result).toMatchObject({ imported: 0, alreadyInNimbus: 1 });
  });
});

describe('importing an old Nimbus library', () => {
  it('does not turn its book folders into shelves', () => {
    const file = (path: string) => ({ path, size: 1, mtime: '' });
    const books = selectSourceBooks(
      [
        file('Old/Books/C. S. Lewis - Mere Christianity [d65a1ca4]/Mere Christianity.epub'),
        file('Old/Books/My Shelf/Emma.epub'),
      ],
      'Old',
    );
    expect(books.map((b) => b.relative_dir)).toEqual(['', 'Books/My Shelf']);
  });
});
