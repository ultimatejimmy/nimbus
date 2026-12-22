// What the home screen's modules show, worked out from the synced library. No UI in here.
import { AnnotationRecord, BookCatalogEntry, ProgressRecord, ReadingSession } from '../../cloud/types';
import { addDays, bookStats, dayKey, DayIndex, hourGrid, startOfDay, WEEKDAYS, weekdayIndex } from '../stats/statsCalc';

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
  total: number;
}

/** The next unread book of each series someone has finished part of, the most recent series first. */
export function nextInSeries(books: BookCatalogEntry[], progress: Progress, finished: Map<string, Date>): SeriesNext[] {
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
    if (read.length === 0) continue;
    const reached = read[read.length - 1].series_index!;
    const next = list.find((b) => b.series_index! > reached);
    // A book already open belongs to Continue reading, not here.
    if (!next || (progress[next.id]?.percent || 0) > 0 || progress[next.id]?.status === 'abandoned') continue;
    const at = Math.max(...read.map((b) => finished.get(b.id)!.getTime()));
    out.push({ name, next, read, total: list.length, at });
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

export interface Passage {
  book: BookCatalogEntry;
  highlight: AnnotationRecord;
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
  const good = all.filter(({ highlight }) => highlight.text.length >= 25 && highlight.text.length <= 320);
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
