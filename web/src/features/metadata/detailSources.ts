/** Where a book's details can be looked up: the same sources as covers, apart from Amazon. */
import { EditableDetails } from '../../sync/bookInfo';
import { cleanIsbn, CoverQuery, getJson, languageKey, LANGUAGES, matchesBook } from './coverSources';

export type DetailSourceId = 'openlibrary' | 'apple';

/** What a source knows about a book. Anything it does not know is left out. */
export interface FoundDetails extends Partial<EditableDetails> {
  source: DetailSourceId;
  link: string;
  title: string;
  thumbnail?: string;
  year?: string;
}

const MAX_RESULTS = 5;
const MAX_TAGS = 6;

/** Descriptions come as HTML or with Markdown links; books here keep plain text. */
export function plainText(html: string): string {
  const text = html
    .replace(/\r\n?/g, '\n')
    .replace(/<br\s*\/?>\s*/gi, '\n')
    .replace(/<\/(p|div|li|h\d)>\s*/gi, '\n\n')
    .replace(/<[a-z/!][^>]*>/gi, '')
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => fromCode(parseInt(n, 16)))
    .replace(/&#(\d+);/g, (_, n) => fromCode(Number(n)))
    .replace(/&(nbsp|quot|apos|lt|gt|amp);/g, (_, n) => ENTITIES[n]);
  return text
    .replace(/\u00a0/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

const ENTITIES: Record<string, string> = { nbsp: ' ', quot: '"', apos: "'", lt: '<', gt: '>', amp: '&' };
const fromCode = (n: number) => (n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '');

/** Open Library's notes on where a text came from follow a rule or a "([source][1])" link. */
const openLibraryText = (raw: unknown): string => {
  const text = typeof raw === 'string' ? raw : String((raw as { value?: string } | undefined)?.value || '');
  return plainText(text.split(/\n\s*-{4,}|\n?\s*\(\[source\]/i)[0].replace(/\[([^\]]+)\]\((?:https?:)?[^)]*\)/g, '$1'));
};

// Notes for librarians rather than what a book is about.
const NOT_A_TAG = /[:=,()/]|\d{4}|best ?sellers?|reviewed|award|accessible|daisy|library|large type|reading level|staff picks|open_syllabus|translations|^(books|ebooks|general|fiction in|.* literature$)/i;

export function cleanTags(raw: string[]): string[] {
  const seen = new Map<string, string>();
  for (const tag of raw.map((t) => t.trim())) {
    if (tag.length < 3 || tag.length > 30 || NOT_A_TAG.test(tag)) continue;
    const key = tag.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
    if (!seen.has(key)) seen.set(key, tag);
  }
  return Array.from(seen.values()).slice(0, MAX_TAGS);
}

const twoLetters = (code: string) => Object.entries(LANGUAGES).find(([two, three]) => two.length === 2 && three === code)?.[0] || code;

interface LibraryDoc {
  key: string;
  title: string;
  author_name?: string[];
  cover_i?: number;
  first_publish_year?: number;
  series_name?: string[];
  series_position?: string[];
  subject?: string[];
  editions?: { docs?: { title?: string; isbn?: string[]; language?: string[]; cover_i?: number }[] };
}

export function fromLibraryDoc(doc: LibraryDoc, isbn: string): FoundDetails {
  // The edition Open Library finds closest to the search.
  const edition = doc.editions?.docs?.[0];
  const position = Number(doc.series_position?.[0]);
  const cover = edition?.cover_i || doc.cover_i;
  const out: FoundDetails = {
    source: 'openlibrary',
    link: `https://openlibrary.org${doc.key}`,
    title: edition?.title || doc.title,
    authors: doc.author_name || [],
    tags: cleanTags(doc.subject || []),
    isbn: isbn || edition?.isbn?.find((i) => i.length === 13) || edition?.isbn?.[0] || '',
  };
  if (doc.series_name?.[0]) {
    out.series = doc.series_name[0];
    out.series_index = doc.series_position?.[0] && Number.isFinite(position) ? position : null;
  }
  if (edition?.language?.length === 1) out.language = twoLetters(edition.language[0]);
  if (cover && cover > 0) out.thumbnail = `https://covers.openlibrary.org/b/id/${cover}-M.jpg`;
  if (doc.first_publish_year) out.year = String(doc.first_publish_year);
  return out;
}

const FIELDS =
  'key,title,author_name,cover_i,first_publish_year,series_name,series_position,subject,' +
  'editions,editions.title,editions.isbn,editions.language,editions.cover_i';

async function searchLibrary(query: CoverQuery, signal: AbortSignal): Promise<FoundDetails[]> {
  const isbn = cleanIsbn(query.isbn);
  const language = languageKey(query.language).replace('/languages/', '');
  const search = async (params: Record<string, string>): Promise<LibraryDoc[]> => {
    const qs = new URLSearchParams({ ...params, limit: '10', fields: FIELDS });
    // Prefers an edition in the book's language; other books are still found.
    if (language) qs.set('lang', twoLetters(language));
    return (await getJson(`https://openlibrary.org/search.json?${qs}`, signal)).docs || [];
  };
  let byIsbn = true;
  let docs = isbn ? await search({ isbn }) : [];
  if (docs.length === 0 && query.title) {
    byIsbn = false;
    docs = (await search({ title: query.title, ...(query.author ? { author: query.author } : {}) })).filter(
      (d) => matchesBook(query, d.title, d.author_name || []) || matchesBook(query, d.editions?.docs?.[0]?.title || '', d.author_name || []),
    );
  }
  return docs.slice(0, MAX_RESULTS).map((d) => fromLibraryDoc(d, byIsbn ? isbn : ''));
}

/** Open Library keeps descriptions apart from its search, so this is asked for the chosen book only. */
export async function loadDescription(found: FoundDetails, signal: AbortSignal): Promise<string> {
  if (found.source !== 'openlibrary') return found.description || '';
  const work = await getJson(`${found.link}.json`, signal);
  return openLibraryText(work.description);
}

interface AppleBook {
  trackName?: string;
  artistName?: string;
  artworkUrl100?: string;
  trackViewUrl?: string;
  genres?: string[];
  description?: string;
  releaseDate?: string;
}

export function fromAppleBook(b: AppleBook): FoundDetails {
  return {
    source: 'apple',
    link: b.trackViewUrl || 'https://books.apple.com/',
    title: b.trackName || '',
    authors: (b.artistName || '').split(/\s*&\s*|,\s+(?!(?:jr|sr|md|phd)\b)/i).map((a) => a.trim()).filter(Boolean),
    tags: cleanTags(b.genres || []),
    description: plainText(b.description || ''),
    ...(b.artworkUrl100 ? { thumbnail: b.artworkUrl100.replace(/\/[^/]+$/, '/200x200bb.jpg') } : {}),
    ...(b.releaseDate ? { year: b.releaseDate.slice(0, 4) } : {}),
  };
}

async function searchAppleBooks(query: CoverQuery, country: string, signal: AbortSignal): Promise<FoundDetails[]> {
  const isbn = cleanIsbn(query.isbn);
  if (isbn) {
    const data = await getJson(`https://itunes.apple.com/lookup?${new URLSearchParams({ isbn, country })}`, signal);
    const found = ((data.results || []) as AppleBook[]).filter((b) => b.trackName);
    if (found.length > 0) return found.slice(0, MAX_RESULTS).map((b) => ({ ...fromAppleBook(b), isbn }));
  }
  const term = `${query.title} ${query.author}`.trim();
  if (!term) return [];
  const qs = new URLSearchParams({ term, country, entity: 'ebook', limit: '20' });
  const data = await getJson(`https://itunes.apple.com/search?${qs}`, signal);
  return ((data.results || []) as AppleBook[])
    .filter((b) => b.trackName && matchesBook(query, b.trackName, b.artistName ? [b.artistName] : []))
    .slice(0, MAX_RESULTS)
    .map(fromAppleBook);
}

export const searchDetails = (
  source: DetailSourceId,
  query: CoverQuery,
  country: string,
  signal: AbortSignal,
): Promise<FoundDetails[]> =>
  source === 'apple' ? searchAppleBooks(query, country, signal) : searchLibrary(query, signal);

export const DETAIL_FIELDS = ['title', 'authors', 'series', 'tags', 'language', 'isbn', 'description'] as const;
export type DetailField = (typeof DETAIL_FIELDS)[number];

const isEmpty = (d: Partial<EditableDetails>, key: DetailField) =>
  key === 'authors' ? !d.authors?.length || d.authors.join() === 'Unknown Author' : key === 'tags' ? !d.tags?.length : !d[key];

/** The details with one field taken from a source. Tags are added to the ones already there. */
export function takeField(current: EditableDetails, found: FoundDetails, key: DetailField): EditableDetails {
  if (isEmpty(found, key)) return current;
  if (key === 'tags') {
    const have = new Set(current.tags.map((t) => t.toLowerCase()));
    return { ...current, tags: [...current.tags, ...found.tags!.filter((t) => !have.has(t.toLowerCase()))] };
  }
  if (key === 'series') {
    const same = current.series.toLowerCase() === found.series!.toLowerCase();
    return { ...current, series: found.series!, series_index: found.series_index ?? (same ? current.series_index : null) };
  }
  return { ...current, [key]: found[key] };
}

/** Fields a source would change, and whether the book has nothing there yet. */
export function differences(current: EditableDetails, found: FoundDetails): { key: DetailField; missing: boolean }[] {
  return DETAIL_FIELDS.filter((key) => JSON.stringify(takeField(current, found, key)) !== JSON.stringify(current)).map(
    (key) => ({ key, missing: isEmpty(current, key) }),
  );
}
