import { ReadingSession } from '../../cloud/types';

export interface ContentsItem {
  id: number;
  label: string;
  href: string;
  depth: number;
  /** Where the item's file starts, as a fraction of the book. */
  start: number | null;
}

interface RawItem {
  id?: number;
  label?: string;
  href?: string;
  subitems?: RawItem[] | null;
}

/** Every entry of the table of contents, nested ones included, in reading order. */
export function flattenContents(items: RawItem[] | null | undefined, depth = 0): ContentsItem[] {
  return (items || []).flatMap((item) => [
    { id: item.id ?? -1, label: (item.label || '').trim(), href: item.href || '', depth, start: null },
    ...flattenContents(item.subitems, depth + 1),
  ]);
}

/** Where the chapter with this id ends: the start of the next one in a later file. */
export function chapterEnd(items: ContentsItem[], id: number | null): number | null {
  const at = items.findIndex((i) => i.id === id);
  const start = items[at]?.start;
  if (start == null) return null;
  return items.slice(at + 1).find((i) => i.start != null && i.start > start)?.start ?? 1;
}

const MIN_SECONDS = 10 * 60;
const MIN_PROGRESS = 0.01;
/** Faster than this through a whole book is skipping, not reading. */
const FASTEST_BOOK_SECONDS = 40 * 60;

/** Seconds this reader takes for the whole book, or null without enough reading to tell. */
export function secondsPerBook(sessions: ReadingSession[]): number | null {
  let seconds = 0;
  let progress = 0;
  for (const s of sessions) {
    const moved = (s.end_percent ?? 0) - (s.start_percent ?? 0);
    if (!(moved > 0) || !(s.duration_sec > 0) || s.duration_sec / moved < FASTEST_BOOK_SECONDS) continue;
    seconds += s.duration_sec;
    progress += moved;
  }
  return seconds >= MIN_SECONDS && progress >= MIN_PROGRESS ? seconds / progress : null;
}

export function formatTimeLeft(seconds: number): string {
  const minutes = Math.round(seconds / 60);
  if (minutes < 1) return 'under a minute';
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest && hours < 10 ? `${hours} h ${rest} min` : `${hours} h`;
}
