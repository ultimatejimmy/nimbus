/**
 * Finding the books in a cloud folder for a one-time import: one file per book, the Calibre
 * details file beside it, and a title from the file name when there is nothing better.
 */
import { BookCatalogEntry } from '../cloud/types';

export interface ListedFile {
  path: string;
  size: number;
  mtime?: string | null;
}

export interface SourceBook {
  path: string;
  size: number;
  mtime: string;
  format: BookCatalogEntry['format'];
  relative_dir: string;
  opf?: string;
  cover?: string;
}

export interface BookDetails {
  title?: string;
  authors?: string[];
  series?: string | null;
  series_index?: number | null;
  isbn?: string | null;
  language?: string | null;
  tags?: string[];
  calibre_uuid?: string | null;
}

export const FORMAT_PREFERENCE = ['epub', 'azw3', 'mobi', 'fb2', 'pdf', 'cbz'] as const;

export function cleanPath(p: string): string {
  return String(p || '')
    .replace(/\\/g, '/')
    .split('/')
    .filter((s) => s && s !== '.' && s !== '..')
    .join('/');
}

function within(path: string, dir: string): boolean {
  const p = path.toLowerCase();
  const d = dir.toLowerCase();
  return d === '' || p === d || p.startsWith(`${d}/`);
}

/** An import folder must not hold, or sit inside, the Nimbus folder. */
export function sourceOverlapsRoot(sourcePath: string, nimbusRoot: string): boolean {
  const s = cleanPath(sourcePath);
  const r = cleanPath(nimbusRoot);
  return within(s, r) || within(r, s);
}

export function isSkippedName(name: string): boolean {
  return name.startsWith('.') || name.toLowerCase().endsWith('.sdr');
}

function dirOf(path: string): string {
  const i = path.lastIndexOf('/');
  return i < 0 ? '' : path.slice(0, i);
}

function nameOf(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1);
}

function extensionOf(name: string): string {
  const i = name.lastIndexOf('.');
  return i < 0 ? '' : name.slice(i + 1).toLowerCase();
}

function stemOf(name: string): string {
  const i = name.lastIndexOf('.');
  return i < 0 ? name : name.slice(0, i);
}

export function selectSourceBooks(files: ListedFile[], sourcePath: string): SourceBook[] {
  const root = cleanPath(sourcePath);
  const sidecars = new Map<string, string>();
  const visible = files.filter((f) => {
    if (!within(f.path, root)) return false;
    const rel = root ? f.path.slice(root.length + 1) : f.path;
    return !rel.split('/').some(isSkippedName);
  });
  for (const f of visible) {
    const name = nameOf(f.path).toLowerCase();
    if (name === 'metadata.opf' || name === 'cover.jpg') sidecars.set(`${dirOf(f.path)}/${name}`, f.path);
  }

  const rank = (f: ListedFile) => FORMAT_PREFERENCE.indexOf(extensionOf(f.path) as never);
  const groups = new Map<string, ListedFile>();
  for (const f of visible) {
    if (rank(f) < 0) continue;
    const dir = dirOf(f.path);
    const key = sidecars.has(`${dir}/metadata.opf`) ? dir : `${dir}/${stemOf(nameOf(f.path)).toLowerCase()}`;
    const best = groups.get(key);
    if (!best || rank(f) < rank(best) || (rank(f) === rank(best) && f.path < best.path)) groups.set(key, f);
  }

  return Array.from(groups.values())
    .map((f) => {
      const dir = dirOf(f.path);
      const opf = sidecars.get(`${dir}/metadata.opf`);
      // Neither a Calibre book folder nor one from a Nimbus library
      // ("Books/Author - Title [1a2b3c4d]") is a shelf of its own.
      const nimbusBook = !opf && / \[[0-9a-f]{8,}\]$/i.test(nameOf(dir)) && nameOf(dirOf(dir)) === 'Books';
      const shelf = opf ? dirOf(dir) : nimbusBook ? dirOf(dirOf(dir)) : dir;
      const book: SourceBook = {
        path: f.path,
        size: f.size,
        mtime: String(f.mtime || ''),
        format: extensionOf(f.path) as SourceBook['format'],
        relative_dir: within(shelf, root) ? shelf.slice(root.length).replace(/^\//, '') : '',
      };
      if (opf) book.opf = opf;
      const cover = sidecars.get(`${dir}/cover.jpg`);
      if (opf && cover) book.cover = cover;
      return book;
    })
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

export function detailsFromPath(path: string): BookDetails {
  const stem = stemOf(nameOf(path))
    .replace(/_/g, ' ')
    .replace(/\s*\(\d+\)$/, '')
    .replace(/\s+/g, ' ')
    .trim();
  const i = stem.indexOf(' - ');
  if (i > 0) {
    return { title: stem.slice(i + 3).trim(), authors: [stem.slice(0, i).trim()] };
  }
  return { title: stem || nameOf(path), authors: ['Unknown Author'] };
}
