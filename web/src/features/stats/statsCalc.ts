// Pure calculations behind the statistics views. All day and hour grouping uses local time.
import { ProgressRecord, ReadingSession } from '../../cloud/types';

export type PeriodUnit = 'week' | 'month' | 'year' | 'all';

export interface Period {
  unit: PeriodUnit;
  start: Date;
  end: Date;
}

export interface DayStat {
  seconds: number;
  pages: number;
  byBook: Map<string, number>;
}

export type DayIndex = Map<string, DayStat>;

export const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];
export const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

export const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
export const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
export const sessionDate = (s: ReadingSession) => new Date(s.start_time * 1000);
/** Monday = 0. */
export const weekdayIndex = (d: Date) => (d.getDay() + 6) % 7;
export const startOfWeek = (d: Date) => addDays(d, -weekdayIndex(d));

export function dayKey(d: Date): string {
  const m = String(d.getMonth() + 1).padStart(2, '0');
  return `${d.getFullYear()}-${m}-${String(d.getDate()).padStart(2, '0')}`;
}

function keyDate(key: string): Date {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, m - 1, d);
}

export const shortDate = (d: Date) => `${MONTHS[d.getMonth()].slice(0, 3)} ${d.getDate()}`;
export const longDate = (d: Date) => `${shortDate(d)}, ${d.getFullYear()}`;

export function formatDuration(seconds: number): string {
  const min = Math.round(seconds / 60);
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  return min % 60 ? `${h} h ${min % 60} min` : `${h} h`;
}

export function indexByDay(sessions: ReadingSession[]): DayIndex {
  const out: DayIndex = new Map();
  for (const s of sessions) {
    const key = dayKey(sessionDate(s));
    let day = out.get(key);
    if (!day) {
      day = { seconds: 0, pages: 0, byBook: new Map() };
      out.set(key, day);
    }
    day.seconds += s.duration_sec || 0;
    day.pages += s.pages_read || 0;
    day.byBook.set(s.book_id, (day.byBook.get(s.book_id) || 0) + (s.duration_sec || 0));
  }
  return out;
}

export function firstReadingDay(days: DayIndex, today: Date): Date {
  let first: string | null = null;
  for (const key of days.keys()) if (!first || key < first) first = key;
  return first ? keyDate(first) : startOfDay(today);
}

/** The week, month or year that is `offset` periods before the one holding `today`. */
export function getPeriod(unit: PeriodUnit, offset: number, today: Date, first: Date): Period {
  const t = startOfDay(today);
  if (unit === 'week') {
    const start = addDays(startOfWeek(t), -7 * offset);
    return { unit, start, end: addDays(start, 6) };
  }
  if (unit === 'month') {
    const start = new Date(t.getFullYear(), t.getMonth() - offset, 1);
    return { unit, start, end: new Date(start.getFullYear(), start.getMonth() + 1, 0) };
  }
  if (unit === 'year') {
    const y = t.getFullYear() - offset;
    return { unit, start: new Date(y, 0, 1), end: new Date(y, 11, 31) };
  }
  return { unit, start: first < t ? first : t, end: t };
}

export function periodTitle(p: Period, offset: number): string {
  if (p.unit === 'week') {
    if (offset === 0) return 'This week';
    return offset === 1 ? 'Last week' : `Week of ${shortDate(p.start)}`;
  }
  if (p.unit === 'month') return `${MONTHS[p.start.getMonth()]} ${p.start.getFullYear()}`;
  return p.unit === 'year' ? String(p.start.getFullYear()) : 'All time';
}

export function periodRange(p: Period, today: Date): string {
  const from = p.start.getFullYear() === p.end.getFullYear() ? shortDate(p.start) : longDate(p.start);
  const running = p.unit !== 'all' && p.end > startOfDay(today);
  return `${from} – ${longDate(p.end)}${running ? ' · in progress' : ''}`;
}

export function eachDay(start: Date, end: Date): Date[] {
  const out: Date[] = [];
  for (let d = start; d <= end; d = addDays(d, 1)) out.push(d);
  return out;
}

export function totals(days: DayIndex, dates: Date[]) {
  let seconds = 0;
  let pages = 0;
  let readDays = 0;
  const byBook = new Map<string, number>();
  for (const date of dates) {
    const day = days.get(dayKey(date));
    if (!day) continue;
    seconds += day.seconds;
    pages += day.pages;
    readDays++;
    for (const [id, sec] of day.byBook) byBook.set(id, (byBook.get(id) || 0) + sec);
  }
  return { seconds, pages, readDays, byBook };
}

export function comparePeriod(days: DayIndex, unit: PeriodUnit, offset: number, today: Date, first: Date): string {
  if (unit === 'all') return `Since ${longDate(first)}`;
  const now = startOfDay(today);
  const cur = getPeriod(unit, offset, today, first);
  const prev = getPeriod(unit, offset + 1, today, first);
  const running = cur.end > now;
  let prevDates = eachDay(prev.start, prev.end);
  // A period still in progress is compared with the same number of days of the one before.
  if (running) prevDates = prevDates.slice(0, eachDay(cur.start, now).length);
  // A period that began before the first recorded reading would make any change look huge.
  const before = prev.start < first ? 0 : totals(days, prevDates).seconds;
  if (!before) return 'Nothing earlier to compare';
  const diff = Math.round(((totals(days, eachDay(cur.start, cur.end)).seconds - before) / before) * 100);
  const name =
    unit === 'week' ? 'the week before'
    : unit === 'month' ? MONTHS[prev.start.getMonth()]
    : String(prev.start.getFullYear());
  return `${diff >= 0 ? 'Up' : 'Down'} ${Math.abs(diff)}% vs ${running ? 'same days of ' : ''}${name}`;
}

export interface Bucket {
  label: string;
  name: string;
  seconds: number;
}

/** Chart bars: days for a week or month, months for a year, years for all time. */
export function buckets(days: DayIndex, p: Period): Bucket[] {
  const sum = (dates: Date[]) => totals(days, dates).seconds;
  if (p.unit === 'week' || p.unit === 'month') {
    return eachDay(p.start, p.end).map((d) => ({
      label: p.unit === 'week' ? `${WEEKDAYS[weekdayIndex(d)]} ${d.getDate()}` : String(d.getDate()),
      name: `${WEEKDAYS[weekdayIndex(d)]}, ${longDate(d)}`,
      seconds: sum([d]),
    }));
  }
  if (p.unit === 'year') {
    const y = p.start.getFullYear();
    return MONTHS.map((month, i) => ({
      label: month.slice(0, 3),
      name: `${month} ${y}`,
      seconds: sum(eachDay(new Date(y, i, 1), new Date(y, i + 1, 0))),
    }));
  }
  const out: Bucket[] = [];
  for (let y = p.start.getFullYear(); y <= p.end.getFullYear(); y++) {
    out.push({
      label: String(y),
      name: String(y),
      seconds: sum(eachDay(new Date(y, 0, 1), new Date(y, 11, 31))),
    });
  }
  return out;
}

export function streaks(days: DayIndex, today: Date) {
  const now = startOfDay(today);
  const dates = Array.from(days.keys()).sort().map(keyDate);
  let best: { length: number; start: Date; end: Date } | null = null;
  let runStart: Date | null = null;
  let runEnd: Date | null = null;
  let runLength = 0;
  for (const d of dates) {
    if (runEnd && dayKey(addDays(runEnd, 1)) === dayKey(d)) {
      runLength++;
    } else {
      runStart = d;
      runLength = 1;
    }
    runEnd = d;
    if (!best || runLength > best.length) best = { length: runLength, start: runStart!, end: d };
  }
  // A streak stays alive until a whole day passes without reading.
  const alive = runEnd !== null && runEnd >= addDays(now, -1);

  const weeks = new Set(dates.map((d) => dayKey(startOfWeek(d))));
  let week = startOfWeek(now);
  if (!weeks.has(dayKey(week))) week = addDays(week, -7);
  let weekStreak = 0;
  while (weeks.has(dayKey(week))) {
    weekStreak++;
    week = addDays(week, -7);
  }

  let longestDay: { date: Date; seconds: number } | null = null;
  for (const [key, day] of days) {
    if (!longestDay || day.seconds > longestDay.seconds) longestDay = { date: keyDate(key), seconds: day.seconds };
  }

  return {
    current: alive ? { length: runLength, start: runStart! } : null,
    best,
    weekStreak,
    longestDay,
  };
}

/** Seconds read per weekday (Monday first) and hour; long sessions are spread over the hours they cover. */
export function hourGrid(sessions: ReadingSession[], p: Period): number[][] {
  const grid = Array.from({ length: 7 }, () => new Array<number>(24).fill(0));
  const limit = addDays(p.end, 1);
  for (const s of sessions) {
    const begin = sessionDate(s);
    if (begin < p.start || begin >= limit) continue;
    let at = s.start_time;
    let left = s.duration_sec || 0;
    while (left > 0) {
      const d = new Date(at * 1000);
      const toNextHour = 3600 - (d.getMinutes() * 60 + d.getSeconds());
      const take = Math.min(left, toNextHour);
      grid[weekdayIndex(d)][d.getHours()] += take;
      at += take;
      left -= take;
    }
  }
  return grid;
}

export function deviceTotals(sessions: ReadingSession[], p: Period): { id: string; seconds: number }[] {
  const out = new Map<string, number>();
  const limit = addDays(p.end, 1);
  for (const s of sessions) {
    const d = sessionDate(s);
    if (d < p.start || d >= limit) continue;
    const id = s.device_id || 'Unknown device';
    out.set(id, (out.get(id) || 0) + (s.duration_sec || 0));
  }
  return Array.from(out, ([id, seconds]) => ({ id, seconds })).sort((a, b) => b.seconds - a.seconds);
}

export function deviceName(id: string): string {
  const web = /^Web-Browser_(.+)$/.exec(id);
  return web ? `Web Reader (${web[1]})` : id.replace(/_/g, ' ');
}

/**
 * When each finished book was finished. Nimbus stores no finish date, so this is the first session
 * that reached the end, or failing that the last session, or the progress record's own date.
 * Reaching the end isn't enough by itself: someone may only have jumped there, so a book whose
 * progress says it is still being read doesn't count. Reading a finished book again keeps its status.
 */
export function finishDates(
  sessions: ReadingSession[],
  progressByBook: Record<string, ProgressRecord>,
): Map<string, Date> {
  const reachedEnd = new Map<string, number>();
  const lastRead = new Map<string, number>();
  for (const s of sessions) {
    lastRead.set(s.book_id, Math.max(lastRead.get(s.book_id) || 0, s.start_time));
    if ((s.end_percent || 0) >= 0.99) {
      reachedEnd.set(s.book_id, Math.min(reachedEnd.get(s.book_id) || Infinity, s.start_time));
    }
  }
  const out = new Map<string, Date>();
  for (const [id, at] of reachedEnd) {
    const p = progressByBook[id];
    if (p && p.status !== 'finished' && (p.percent || 0) < 0.99) continue;
    out.set(id, new Date(at * 1000));
  }
  for (const [id, p] of Object.entries(progressByBook)) {
    if (p.status !== 'finished' || out.has(id)) continue;
    const at = lastRead.get(id) || p.updated_at;
    if (at) out.set(id, new Date(at * 1000));
  }
  return out;
}

export function countBetween(dates: Iterable<Date>, start: Date, end: Date): number {
  const limit = addDays(end, 1);
  let n = 0;
  for (const d of dates) if (d >= start && d < limit) n++;
  return n;
}

export function yearPace(finished: number, goal: number, today: Date): string {
  const y = today.getFullYear();
  const dayOfYear = eachDay(new Date(y, 0, 1), startOfDay(today)).length;
  const yearDays = eachDay(new Date(y, 0, 1), new Date(y, 11, 31)).length;
  if (finished >= goal) return 'Goal reached';
  const diff = finished - Math.floor((goal * dayOfYear) / yearDays);
  const pace = diff === 0 ? 'On pace' : `${Math.abs(diff)} ${diff > 0 ? 'ahead of' : 'behind'} pace`;
  const left = yearDays - dayOfYear;
  return `${pace} with ${left} ${left === 1 ? 'day' : 'days'} left`;
}

export interface BookStats {
  sessions: ReadingSession[];
  seconds: number;
  pagesPerHour: number | null;
  percent: number;
  first: Date | null;
  last: Date | null;
  secondsLeft: number | null;
  expectedFinish: Date | null;
  progress: { time: number; percent: number }[];
}

export function bookStats(
  bookId: string,
  allSessions: ReadingSession[],
  progress: ProgressRecord | undefined,
  today: Date,
): BookStats {
  const sessions = allSessions.filter((s) => s.book_id === bookId).sort((a, b) => a.start_time - b.start_time);
  let seconds = 0;
  let pages = 0;
  let movedSeconds = 0;
  let moved = 0;
  for (const s of sessions) {
    seconds += s.duration_sec || 0;
    pages += s.pages_read || 0;
    const delta = (s.end_percent || 0) - (s.start_percent || 0);
    if (delta > 0) {
      moved += delta;
      movedSeconds += s.duration_sec || 0;
    }
  }
  const lastSession = sessions[sessions.length - 1];
  const percent = progress?.percent ?? lastSession?.end_percent ?? 0;
  const done = progress?.status === 'finished' || percent >= 0.99;

  // Time left comes from the sessions that moved forward; under 2% of the book is too little to judge.
  const secondsLeft = !done && moved >= 0.02 ? (movedSeconds / moved) * (1 - percent) : null;
  let expectedFinish: Date | null = null;
  if (secondsLeft !== null) {
    const since = addDays(startOfDay(today), -13);
    const recent = sessions
      .filter((s) => sessionDate(s) >= since)
      .reduce((sum, s) => sum + (s.duration_sec || 0), 0);
    if (recent > 0) expectedFinish = addDays(startOfDay(today), Math.ceil(secondsLeft / (recent / 14)));
  }

  return {
    sessions,
    seconds,
    pagesPerHour: seconds >= 60 && pages > 0 ? Math.round((pages / seconds) * 3600) : null,
    percent,
    first: sessions.length ? sessionDate(sessions[0]) : null,
    last: lastSession ? sessionDate(lastSession) : null,
    secondsLeft,
    expectedFinish,
    progress: sessions
      .filter((s) => s.end_percent != null)
      .map((s) => ({ time: s.start_time * 1000, percent: Math.round((s.end_percent as number) * 100) })),
  };
}
