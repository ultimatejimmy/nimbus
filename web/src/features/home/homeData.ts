// What the home screen's modules show, worked out from the synced library. No UI in here.
import { AnnotationRecord, BookCatalogEntry, ProgressRecord, ReadingSession } from '../../cloud/types';
import { addDays, bookStats, dayKey, DayIndex, hourGrid, MONTHS, shortDate, startOfDay, WEEKDAYS, weekdayIndex } from '../stats/statsCalc';

type Progress = Record<string, ProgressRecord>;

export interface CurrentBook {
  book: BookCatalogEntry;
  percent: number;
  chapter: string | null;
  deviceId: string | null;
  /** Unix seconds. */
  lastRead: number;
  secondsLeft: number | null;
}

/** Books being read, the latest first. */
export function currentBooks(
  books: BookCatalogEntry[],
  progress: Progress,
  sessions: ReadingSession[],
  today: Date,
): CurrentBook[] {
  const lastSession = new Map<string, number>();
  for (const s of sessions) lastSession.set(s.book_id, Math.max(lastSession.get(s.book_id) || 0, s.start_time));
  return books
    .filter((b) => {
      const p = progress[b.id];
      if (b.deleted || !p || p.percent >= 0.99) return false;
      return p.status === 'reading' || (!p.status && p.percent > 0);
    })
    .map((book) => {
      const p = progress[book.id];
      return {
        book,
        percent: p.percent || 0,
        chapter: p.chapter?.trim() || null,
        deviceId: p.device_id || null,
        lastRead: Math.max(p.updated_at || 0, lastSession.get(book.id) || 0),
        secondsLeft: bookStats(book.id, sessions, p, today).secondsLeft,
      };
    })
    .sort((a, b) => b.lastRead - a.lastRead);
}

export function recentlyAdded(books: BookCatalogEntry[]): BookCatalogEntry[] {
  return books.filter((b) => !b.deleted).sort((a, b) => (b.added_at || '').localeCompare(a.added_at || ''));
}

export interface SeriesNext {
  name: string;
  next: BookCatalogEntry;
  /** Finished books in the series, in order. */
  read: BookCatalogEntry[];
  /** The book just before `next`, when it is still being read. */
  reading: BookCatalogEntry | null;
  total: number;
}

/** The book after the furthest one finished or being read in each series, the most recently read series first. */
export function nextInSeries(
  books: BookCatalogEntry[],
  progress: Progress,
  finished: Map<string, Date>,
  current: CurrentBook[],
): SeriesNext[] {
  const open = new Map(current.map((c) => [c.book.id, c.lastRead * 1000]));
  const series = new Map<string, BookCatalogEntry[]>();
  for (const b of books) {
    const name = b.series?.trim();
    if (!name || b.deleted || b.series_index == null) continue;
    series.set(name, [...(series.get(name) || []), b]);
  }
  const out: (SeriesNext & { at: number })[] = [];
  for (const [name, list] of series) {
    list.sort((a, b) => a.series_index! - b.series_index!);
    const read = list.filter((b) => finished.has(b.id));
    const begun = list.filter((b) => finished.has(b.id) || open.has(b.id));
    if (begun.length === 0) continue;
    const last = begun[begun.length - 1];
    const next = list.find((b) => b.series_index! > last.series_index!);
    // Skip a book that was started and put on hold.
    if (!next || (progress[next.id]?.percent || 0) > 0 || progress[next.id]?.status === 'abandoned') continue;
    const at = Math.max(...begun.map((b) => open.get(b.id) ?? finished.get(b.id)!.getTime()));
    out.push({ name, next, read, reading: open.has(last.id) ? last : null, total: list.length, at });
  }
  return out.sort((a, b) => b.at - a.at);
}

/** Every series in the library in reading order, the ones being read first and the rest by name. */
export function allSeries(books: BookCatalogEntry[], first: string[]): { name: string; books: BookCatalogEntry[] }[] {
  const series = new Map<string, BookCatalogEntry[]>();
  for (const b of books) {
    const name = b.series?.trim();
    if (name && !b.deleted && b.series_index != null) series.set(name, [...(series.get(name) || []), b]);
  }
  const rank = (name: string) => (first.includes(name) ? first.indexOf(name) : first.length);
  return [...series]
    .map(([name, list]) => ({ name, books: list.sort((a, b) => a.series_index! - b.series_index!) }))
    .sort((a, b) => rank(a.name) - rank(b.name) || a.name.localeCompare(b.name, undefined, { numeric: true }));
}

/** Up to `count` neighbors in reading order around the next book, with the one before it when there is room. */
export function seriesWindow(books: BookCatalogEntry[], nextId: string, count: number): BookCatalogEntry[] {
  const at = Math.max(0, books.findIndex((b) => b.id === nextId));
  const start = Math.max(0, Math.min(at - 1, books.length - count));
  return books.slice(start, start + count);
}

/** The book in progress with the least time left, and how many others would take under two hours. */
export function closestToDone(current: CurrentBook[]): { first: CurrentBook | null; more: number } {
  const timed = current.filter((c) => c.secondsLeft != null).sort((a, b) => a.secondsLeft! - b.secondsLeft!);
  return { first: timed[0] ?? null, more: timed.slice(1).filter((c) => c.secondsLeft! <= 2 * 3600).length };
}

/** A length of time as a number to show large and its unit. An estimate, so over an hour it is rounded. */
export function timeParts(seconds: number): [value: string, unit: string] {
  const exact = Math.max(1, Math.round(seconds / 60));
  if (exact < 60) return [String(exact), 'min'];
  const minutes = Math.round(exact / 5) * 5;
  if (minutes >= 120) return [String(Math.round(minutes / 60)), 'h'];
  return minutes === 60 ? ['1', 'h'] : [`1 h ${minutes - 60}`, 'min'];
}

/** The first letter of each of the last seven weekdays, today last. */
export const weekLetters = (today: Date): string[] =>
  Array.from({ length: 7 }, (_, i) => WEEKDAYS[weekdayIndex(addDays(startOfDay(today), i - 6))][0]);

export interface Passage {
  book: BookCatalogEntry;
  highlight: AnnotationRecord;
}

/** Whether a highlight stands on its own, and is not cut out of the middle of a sentence. */
export function readsWell(raw: string): boolean {
  const text = raw.trim();
  return text.length >= 25 && text.length <= 320 && (!/^\p{Ll}/u.test(text) || /[.!?…]["'”’»)]*$/u.test(text));
}

/** Highlights that read well on their own, or all of them when none do. */
export function passages(books: BookCatalogEntry[], annotations: Record<string, AnnotationRecord[]>): Passage[] {
  const all: Passage[] = [];
  for (const book of books) {
    if (book.deleted) continue;
    for (const highlight of annotations[book.id] || []) {
      if (highlight.deleted || highlight.type === 'bookmark' || !highlight.text?.trim()) continue;
      all.push({ book, highlight });
    }
  }
  const good = all.filter(({ highlight }) => readsWell(highlight.text));
  return (good.length ? good : all).sort((a, b) => a.highlight.id.localeCompare(b.highlight.id));
}

/** The same place in the list all day, and `skip` places further on when someone asks for another. */
export function dailyIndex(count: number, today: Date, skip = 0): number {
  if (count === 0) return -1;
  let hash = 7;
  for (const c of dayKey(today)) hash = (hash * 31 + c.charCodeAt(0)) >>> 0;
  return (hash + skip) % count;
}

export function lastSevenDays(days: DayIndex, today: Date): { label: string; name: string; minutes: number }[] {
  return Array.from({ length: 7 }, (_, i) => {
    const date = addDays(startOfDay(today), i - 6);
    const label = i === 6 ? 'Today' : WEEKDAYS[weekdayIndex(date)];
    return { label, name: label, minutes: Math.round((days.get(dayKey(date))?.seconds || 0) / 60) };
  });
}

/** Whether each of the last 35 days had any reading, oldest first. */
export function lastFiveWeeks(days: DayIndex, today: Date): boolean[] {
  return Array.from({ length: 35 }, (_, i) => days.has(dayKey(addDays(startOfDay(today), i - 34))));
}

export function finishedIn(year: number, books: BookCatalogEntry[], finished: Map<string, Date>): BookCatalogEntry[] {
  return books
    .filter((b) => !b.deleted && finished.get(b.id)?.getFullYear() === year)
    .sort((a, b) => finished.get(b.id)!.getTime() - finished.get(a.id)!.getTime());
}

/** Seconds read in each hour of the day over the last 90 days. */
export function hoursOfDay(sessions: ReadingSession[], today: Date): number[] {
  const end = startOfDay(today);
  const grid = hourGrid(sessions, { unit: 'all', start: addDays(end, -89), end });
  return Array.from({ length: 24 }, (_, hour) => grid.reduce((sum, day) => sum + day[hour], 0));
}

export const hourName = (h: number) => `${h % 12 || 12} ${h < 12 ? 'am' : 'pm'}`;

const HOURS = ['twelve', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven'];

export function hourWords(h: number): string {
  if (h % 12 === 0) return h ? 'noon' : 'midnight';
  return `${HOURS[h % 12]} ${h < 12 ? 'in the morning' : h < 18 ? 'in the afternoon' : h < 21 ? 'in the evening' : 'at night'}`;
}

/** "Two days in a row". */
export function streakWords(days: number): string {
  if (days === 0) return 'No streak right now';
  const count = days < 12 ? HOURS[days] : String(days);
  return `${count[0].toUpperCase()}${count.slice(1)} ${days === 1 ? 'day' : 'days in a row'}`;
}

/** When a book was added: "Today", a weekday in the last week, or a date. */
export function dayWords(date: Date, today: Date): string {
  if (Number.isNaN(date.getTime())) return '';
  const day = startOfDay(date);
  if (day >= startOfDay(today)) return 'Today';
  if (day >= addDays(startOfDay(today), -1)) return 'Yesterday';
  if (day > addDays(startOfDay(today), -7)) return weekday(date);
  return date.getFullYear() === today.getFullYear() ? shortDate(date) : `${MONTHS[date.getMonth()].slice(0, 3)} ${date.getFullYear()}`;
}

export const weekday = (date: Date) => date.toLocaleDateString('en-US', { weekday: 'long' });

export function greeting(now: Date): string {
  const h = now.getHours();
  if (h >= 5 && h < 12) return 'Good morning';
  return h >= 12 && h < 18 ? 'Good afternoon' : 'Good evening';
}

export function timeAgo(seconds: number, now: Date): string {
  const minutes = Math.max(0, Math.floor(now.getTime() / 60000 - seconds / 60));
  if (minutes < 2) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return days === 1 ? 'yesterday' : `${days} days ago`;
  const months = Math.floor(days / 30);
  if (months < 12) return months === 1 ? 'a month ago' : `${months} months ago`;
  return 'over a year ago';
}
