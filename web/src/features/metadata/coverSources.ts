/** Where covers can be looked up. Each source works straight from the browser, without a key. */
import SparkMD5 from 'spark-md5';

export type CoverSourceId = 'openlibrary' | 'apple' | 'amazon';

export const SOURCE_NAMES: Record<CoverSourceId, string> = {
  openlibrary: 'Open Library',
  apple: 'Apple Books',
  amazon: 'Amazon',
};

export interface CoverQuery {
  title: string;
  author: string;
  isbn: string;
  /** As in the book's details, such as "en" or "eng". */
  language?: string;
}

export interface CoverCandidate {
  source: CoverSourceId;
  url: string;
  /** The page the cover belongs to. */
  link: string;
}

export interface FoundCover extends CoverCandidate {
  blob: Blob;
  objectUrl: string;
  width: number;
  height: number;
}

export interface CoverSettings {
  apple: boolean;
  amazon: boolean;
  /** Apple Books store, as a two-letter country code. */
  country: string;
  /** The offer to turn on more sources has been answered. */
  asked: boolean;
}

const SETTINGS_KEY = 'nimbus_web_cover_sources_v1';
const MAX_OPEN_LIBRARY = 24;
const MAX_AMAZON = 12;
/** Anything narrower is a placeholder or too small to be useful. */
const MIN_WIDTH = 100;

export function loadCoverSettings(): CoverSettings {
  const region = /-([A-Z]{2})\b/.exec(typeof navigator === 'undefined' ? '' : navigator.language)?.[1] || 'US';
  const defaults: CoverSettings = { apple: false, amazon: false, country: region, asked: false };
  try {
    return { ...defaults, ...JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}') };
  } catch {
    return defaults;
  }
}

export function storeCoverSettings(settings: CoverSettings): void {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // ignore
  }
}

function plain(text: string): string {
  return text
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/['’]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/^(the|a|an) /, '');
}

/** The title without a subtitle or series, which stores add in their own ways. */
const mainTitle = (title: string) => plain(title.split(/[:(\[]| [-–—] /)[0]) || plain(title);

/** Stores also return study guides, summaries and other books in the series. */
export function matchesBook(query: Pick<CoverQuery, 'title' | 'author'>, title: string, authors: string[]): boolean {
  if (query.title && plain(query.title) !== plain(title) && mainTitle(query.title) !== mainTitle(title)) return false;
  const wanted = plain(query.author)
    .split(' ')
    .filter((w) => w.length > 2);
  if (wanted.length === 0 || authors.length === 0) return true;
  const have = new Set(plain(authors.join(' ')).split(' '));
  // The whole name: series are often continued by a relative with the same surname.
  return wanted.every((w) => have.has(w));
}

export const cleanIsbn = (isbn: string) => isbn.replace(/[^0-9Xx]/g, '').toUpperCase();

/** Amazon files its pictures under the older ISBN. Those starting with 979 have none. */
export function isbn10(isbn: string): string | null {
  const s = cleanIsbn(isbn);
  if (/^\d{9}[\dX]$/.test(s)) return s;
  if (!/^978\d{10}$/.test(s)) return null;
  const body = s.slice(3, 12);
  const sum = Array.from(body).reduce((acc, d, i) => acc + Number(d) * (10 - i), 0);
  const check = (11 - (sum % 11)) % 11;
  return body + (check === 10 ? 'X' : check);
}

export async function getJson(url: string, signal: AbortSignal): Promise<any> {
  const resp = await fetch(url, { signal, referrerPolicy: 'no-referrer' });
  if (!resp.ok) throw new Error(resp.status === 429 || resp.status === 403 ? 'Too many searches. Try again in a minute.' : `Error ${resp.status}`);
  return resp.json();
}

// Open Library codes languages with three letters, books mostly use two.
export const LANGUAGES: Record<string, string> = {
  en: 'eng', de: 'ger', fr: 'fre', es: 'spa', it: 'ita', pt: 'por', nl: 'dut', sv: 'swe', da: 'dan', no: 'nor',
  nb: 'nor', fi: 'fin', pl: 'pol', cs: 'cze', ru: 'rus', uk: 'ukr', tr: 'tur', el: 'gre', hu: 'hun', ro: 'rum',
  ja: 'jpn', zh: 'chi', ko: 'kor', ar: 'ara', he: 'heb', deu: 'ger', fra: 'fre', nld: 'dut', ces: 'cze',
};

export function languageKey(language?: string): string {
  const code = (language || '').toLowerCase().split(/[-_]/)[0];
  return code ? `/languages/${LANGUAGES[code] || code}` : '';
}

export interface OpenLibraryResult {
  covers: CoverCandidate[];
  isbns: string[];
}

interface Edition {
  covers?: number[];
  isbn_10?: string[];
  isbn_13?: string[];
  languages?: { key: string }[];
}

/** Covers and ISBNs of a book's editions, those in the book's own language first. */
export function fromEditions(editions: Edition[], link: string, language?: string): OpenLibraryResult {
  const key = languageKey(language);
  const rank = (e: Edition) => (!key || !e.languages?.length ? 1 : e.languages.some((l) => l.key === key) ? 0 : 2);
  const sorted = [...editions].sort((a, b) => rank(a) - rank(b));
  const ids = new Set(sorted.flatMap((e) => e.covers || []).filter((id) => id > 0));
  return {
    covers: Array.from(ids, (id) => ({
      source: 'openlibrary' as const,
      // Without a size letter this is the original, which can be much larger than "L" (500px).
      url: `https://covers.openlibrary.org/b/id/${id}.jpg`,
      link,
    })),
    // Amazon would only repeat other languages' covers.
    isbns: sorted.filter((e) => rank(e) < 2).flatMap((e) => [...(e.isbn_10 || []), ...(e.isbn_13 || [])]),
  };
}

export async function searchOpenLibrary(query: CoverQuery, signal: AbortSignal): Promise<OpenLibraryResult> {
  const search = async (params: Record<string, string>) => {
    const qs = new URLSearchParams({ ...params, limit: '10', fields: 'key,title,author_name' });
    const data = await getJson(`https://openlibrary.org/search.json?${qs}`, signal);
    return (data.docs || []) as { key: string; title: string; author_name?: string[] }[];
  };
  const isbn = cleanIsbn(query.isbn);
  let works = isbn ? await search({ isbn }) : [];
  if (works.length === 0 && query.title) {
    const found = await search({ title: query.title, ...(query.author ? { author: query.author } : {}) });
    works = found.filter((w) => matchesBook(query, w.title, w.author_name || []));
  }
  const out: OpenLibraryResult = { covers: [], isbns: [] };
  // One after another: Open Library asks for about one request a second.
  for (const work of works.slice(0, 2)) {
    const data = await getJson(`https://openlibrary.org${work.key}/editions.json?limit=100`, signal);
    const found = fromEditions(data.entries || [], `https://openlibrary.org${work.key}`, query.language);
    out.covers.push(...found.covers);
    out.isbns.push(...found.isbns);
  }
  out.covers = out.covers.slice(0, MAX_OPEN_LIBRARY);
  return out;
}

interface AppleBook {
  trackName?: string;
  artistName?: string;
  artworkUrl100?: string;
  trackViewUrl?: string;
}

export function fromApple(results: AppleBook[], query: CoverQuery, exact: boolean): CoverCandidate[] {
  return results
    .filter((r) => r.artworkUrl100 && (exact || matchesBook(query, r.trackName || '', r.artistName ? [r.artistName] : [])))
    .map((r) => ({
      source: 'apple' as const,
      // The size is part of the address: this asks for the cover to fit in 1800 x 1800.
      url: r.artworkUrl100!.replace(/\/[^/]+$/, '/1800x1800bb.jpg'),
      link: r.trackViewUrl || 'https://books.apple.com/',
    }));
}

export async function searchApple(query: CoverQuery, country: string, signal: AbortSignal): Promise<CoverCandidate[]> {
  const isbn = cleanIsbn(query.isbn);
  if (isbn) {
    const data = await getJson(`https://itunes.apple.com/lookup?${new URLSearchParams({ isbn, country })}`, signal);
    const found = fromApple(data.results || [], query, true);
    if (found.length > 0) return found;
  }
  const term = `${query.title} ${query.author}`.trim();
  if (!term) return [];
  const qs = new URLSearchParams({ term, country, entity: 'ebook', limit: '20' });
  const data = await getJson(`https://itunes.apple.com/search?${qs}`, signal);
  return fromApple(data.results || [], query, false);
}

export function amazonCovers(isbns: string[]): CoverCandidate[] {
  const ids = Array.from(new Set(isbns.map(isbn10).filter((i): i is string => !!i))).slice(0, MAX_AMAZON);
  return ids.map((id) => ({
    source: 'amazon' as const,
    url: `https://m.media-amazon.com/images/P/${id}.01._SCRM_SL1200_.jpg`,
    link: `https://www.amazon.com/dp/${id}`,
  }));
}

async function loadCover(candidate: CoverCandidate, seen: Set<string>, signal: AbortSignal): Promise<FoundCover | null> {
  const resp = await fetch(candidate.url, { signal, referrerPolicy: 'no-referrer' });
  if (!resp.ok) return null;
  const blob = await resp.blob();
  const hash = SparkMD5.ArrayBuffer.hash(await blob.arrayBuffer());
  if (seen.has(hash)) return null;
  seen.add(hash);
  const bitmap = await createImageBitmap(blob);
  const { width, height } = bitmap;
  bitmap.close();
  if (width < MIN_WIDTH || height < MIN_WIDTH || signal.aborted) return null;
  return { ...candidate, blob, objectUrl: URL.createObjectURL(blob), width, height };
}

export interface CoverSearch {
  onCover: (cover: FoundCover) => void;
  onSourceDone: (source: CoverSourceId, error?: string) => void;
  signal: AbortSignal;
}

/** Searches every source that is on, handing over covers as they arrive. */
export async function searchCovers(query: CoverQuery, settings: CoverSettings, run: CoverSearch): Promise<void> {
  const seen = new Set<string>();
  const load = async (candidates: CoverCandidate[]) => {
    let next = 0;
    const worker = async () => {
      while (next < candidates.length && !run.signal.aborted) {
        const cover = await loadCover(candidates[next++], seen, run.signal).catch(() => null);
        if (cover) run.onCover(cover);
      }
    };
    await Promise.all([worker(), worker(), worker()]);
  };
  const source = async (id: CoverSourceId, find: () => Promise<CoverCandidate[]>) => {
    try {
      await load(await find());
      if (!run.signal.aborted) run.onSourceDone(id);
    } catch (err: any) {
      if (!run.signal.aborted) run.onSourceDone(id, err instanceof TypeError ? 'Could not be reached.' : err?.message || String(err));
    }
  };

  const library = searchOpenLibrary(query, run.signal);
  const jobs = [source('openlibrary', async () => (await library).covers)];
  if (settings.apple) jobs.push(source('apple', () => searchApple(query, settings.country, run.signal)));
  if (settings.amazon) {
    jobs.push(
      source('amazon', async () => {
        // Its pictures go by print ISBN, which ebooks rarely carry, so Open Library supplies more.
        const more = await library.then((r) => r.isbns, () => [] as string[]);
        return amazonCovers([query.isbn, ...more]);
      }),
    );
  }
  await Promise.all(jobs);
}
