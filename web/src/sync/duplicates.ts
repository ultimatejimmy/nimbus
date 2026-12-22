/**
 * Foresees KOReader's own clean-up: up to plugin 26.12.21-beta it takes two books for one when
 * their details match, and deletes one from the cloud. An edit must not cause that unnoticed.
 */
import { BookCatalogEntry } from '../cloud/types';
import { EditableDetails } from './bookInfo';

type Fields = Pick<EditableDetails, 'title' | 'authors' | 'isbn'> & { size: number };

// The same as normalizeText and canonicalTitleKeys in the plugin, which only know ASCII.
const normalize = (text: string) =>
  text
    .replace(/[A-Z]/g, (c) => c.toLowerCase())
    .replace(/[\x00-\x1f\x7f!-/:-@[-`{-~]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

function keys({ title, authors, isbn, size }: Fields) {
  const full = normalize(title);
  const base = normalize(title.replace(/\([^()]*\)/g, ' ').replace(/\[[^[\]]*\]/g, ' ').replace(/:[\s\S]*$/, '')) || full;
  const name = normalize(authors[0] || '');
  const author = ['unknown', 'unknown author', 'various'].includes(name) ? '' : (name.match(/[a-z0-9]+/g) || []).sort().join(' ');
  return { full, base, author, isbn: isbn.replace(/[^a-z0-9]/gi, ''), size };
}

export function looksLikeSameBook(a: Fields, b: Fields): boolean {
  const [x, y] = [keys(a), keys(b)];
  if (x.isbn && x.isbn === y.isbn) return true;
  if (x.full && x.full === y.full && x.size > 0 && x.size === y.size) return true;
  if (x.author && x.author === y.author) {
    return (!!x.full && x.full === y.full) || (x.base.length >= 4 && x.base === y.base);
  }
  return (!x.author || !y.author) && x.base === y.base && (x.base.length >= 6 || x.base.includes(' '));
}

const fieldsOf = (b: BookCatalogEntry): Fields => ({
  title: b.title || '',
  authors: Array.isArray(b.authors) ? b.authors : [],
  isbn: b.isbn || '',
  size: Number(b.size_bytes) || 0,
});

/** Pairs of titles that an edit would make look like one book. */
export function newDuplicates(
  books: BookCatalogEntry[],
  changes: { id: string; details: EditableDetails }[],
): [string, string][] {
  const changed = new Map(changes.map((c) => [c.id, c.details]));
  const live = books
    .filter((b) => !b.deleted)
    .map((b) => {
      const before = fieldsOf(b);
      const details = changed.get(b.id);
      return { id: b.id, before, after: details ? { ...before, ...details } : before };
    });
  const pairs: [string, string][] = [];
  live.forEach((a, i) => {
    if (!changed.has(a.id)) return;
    live.forEach((b, j) => {
      if (i === j || (changed.has(b.id) && j < i)) return;
      if (looksLikeSameBook(a.after, b.after) && !looksLikeSameBook(a.before, b.before)) pairs.push([a.after.title, b.after.title]);
    });
  });
  return pairs;
}
