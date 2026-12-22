/** The quote module: famous lines, the reader's own highlights, or both. */
import { BookCatalogEntry } from '../../cloud/types';
import { shortDate } from '../stats/statsCalc';
import { FAMOUS } from './famousQuotes';
import { dailyIndex, Passage, readsWell } from './homeData';

export type QuoteSource = 'mix' | 'famous' | 'own';
export const QUOTE_SOURCES: [QuoteSource, string][] = [
  ['mix', 'Both'],
  ['famous', 'Famous books'],
  ['own', 'My highlights'],
];

export interface Quote {
  text: string;
  title: string;
  /** The author, or where in the book a highlight is. */
  detail: string;
  /** The library's copy, when there is one. */
  book?: BookCatalogEntry;
  highlightId?: string;
}

const LINES: Pick<Quote, 'text' | 'title' | 'detail'>[] = FAMOUS.flatMap(([author, title, lines]) => lines.map((text) => ({ text, title, detail: author })));
/** Those that fit a small module without being cut off. */
const SHORT = LINES.filter((l) => l.text.length <= 70);
/** A prime, so it shares no factor with the number of lines, so every line comes up and neighbors come from different books. */
const STEP = 7919;

const plain = (text: string) => text.normalize('NFKD').replace(/[^\p{L}\p{N} ]/gu, '').toLowerCase().trim();

function inLibrary(books: BookCatalogEntry[], title: string, author: string): BookCatalogEntry | undefined {
  const surname = plain(author).split(' ').pop()!;
  return books.find((b) => !b.deleted && plain(b.title) === plain(title) && b.authors.some((a) => plain(a).includes(surname)));
}

/** The same quote all day; each `skip` moves on to another. `mix` takes turns when there are highlights. */
export function quoteOfTheDay(source: QuoteSource, own: Passage[], books: BookCatalogEntry[], today: Date, skip = 0, short = false): Quote | null {
  let turn = dailyIndex(1_000_000, today, skip);
  let mine = source === 'own';
  if (source === 'mix') own = own.filter((p) => readsWell(p.highlight.text));
  if (source === 'mix' && own.length) {
    mine = turn % 2 === 1;
    turn = Math.floor(turn / 2);
  }
  if (!mine) {
    const lines = short ? SHORT : LINES;
    const line = lines[(turn * STEP) % lines.length];
    return { ...line, book: inLibrary(books, line.title, line.detail) };
  }
  const pick = own[turn % own.length];
  if (!pick) return null;
  const { book, highlight } = pick;
  return {
    text: highlight.text.trim(),
    title: book.title,
    detail: highlight.chapter?.trim() || `Highlighted ${shortDate(new Date(highlight.created_at * 1000))}`,
    book,
    highlightId: highlight.id,
  };
}
