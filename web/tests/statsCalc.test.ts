import { describe, expect, it } from 'vitest';
import { ReadingSession } from '../src/cloud/types';
import {
  bookStats,
  buckets,
  comparePeriod,
  dayKey,
  finishDates,
  getPeriod,
  hourGrid,
  indexByDay,
  periodRange,
  periodTitle,
  streaks,
  yearPace,
} from '../src/features/stats/statsCalc';

const today = new Date(2026, 11, 2, 15, 0);

function session(y: number, m: number, d: number, extra: Partial<ReadingSession> = {}, hour = 12): ReadingSession {
  return {
    book_id: 'a',
    start_time: Math.floor(new Date(y, m - 1, d, hour, 0).getTime() / 1000),
    duration_sec: 600,
    pages_read: 10,
    ...extra,
  };
}

describe('periods', () => {
  const first = new Date(2025, 0, 1);

  it('labels calendar periods and steps back through them', () => {
    const week = getPeriod('week', 0, today, first);
    expect([dayKey(week.start), dayKey(week.end)]).toEqual(['2026-11-30', '2026-12-06']);
    expect(periodTitle(week, 0)).toBe('This week');
    const month = getPeriod('month', 1, today, first);
    expect(periodTitle(month, 1)).toBe('November 2026');
    expect(periodRange(month, today)).toBe('Nov 1 – Nov 30, 2026');
    expect(periodRange(getPeriod('month', 0, today, first), today)).toContain('in progress');
    expect(periodTitle(getPeriod('month', 12, today, first), 12)).toBe('December 2025');
  });

  it('keeps empty days in the chart', () => {
    const days = indexByDay([session(2026, 11, 3)]);
    const bars = buckets(days, getPeriod('month', 1, today, first));
    expect(bars).toHaveLength(30);
    expect(bars[2].seconds).toBe(600);
    expect(bars[3].seconds).toBe(0);
  });

  it('compares a running period with the same days of the previous one', () => {
    // Dec 1-2 against Nov 1-2; the later November reading must not count.
    const days = indexByDay([
      session(2026, 11, 1, { duration_sec: 1000 }),
      session(2026, 11, 20, { duration_sec: 9000 }),
      session(2026, 12, 1, { duration_sec: 1500 }),
    ]);
    expect(comparePeriod(days, 'month', 0, today, first)).toBe('Up 50% vs same days of November');
  });

  it('groups by local day', () => {
    const days = indexByDay([session(2026, 11, 3, {}, 23), session(2026, 11, 3, {}, 0)]);
    expect(Array.from(days.keys())).toEqual(['2026-11-03']);
  });
});

describe('habits', () => {
  it('counts a streak that reached yesterday as current', () => {
    const days = indexByDay([1, 2, 3, 10, 11].map((d) => session(2026, 11, d)).concat(session(2026, 12, 1)));
    const s = streaks(days, today);
    expect(s.current?.length).toBe(1);
    expect(s.best?.length).toBe(3);
    expect(streaks(days, new Date(2026, 11, 4)).current).toBeNull();
  });

  it('spreads a session over the hours it covers', () => {
    const s = session(2026, 11, 2, { duration_sec: 5400 }, 20);
    const grid = hourGrid([s], getPeriod('month', 1, today, today));
    expect(grid[0][20]).toBe(3600);
    expect(grid[0][21]).toBe(1800);
  });
});

describe('books', () => {
  it('does not count a book as finished when someone only jumped to the end', () => {
    const jumped = [{ book_id: 'a', start_time: 100, duration_sec: 60, end_percent: 1 }] as any;
    const at = (percent: number, status?: string) => finishDates(jumped, { a: { book_id: 'a', percent, status, updated_at: 200 } as any });
    expect(at(0.03, 'reading').size).toBe(0);
    expect(at(0.03).size).toBe(0);
    expect(at(0.03, 'abandoned').size).toBe(0);
    // Reading it again after finishing, or no progress record at all.
    expect(at(0.03, 'finished').size).toBe(1);
    expect(at(1).size).toBe(1);
    expect(finishDates(jumped, {}).size).toBe(1);
  });

  it('dates a finished book from the session that reached the end', () => {
    const dates = finishDates(
      [session(2026, 3, 1, { end_percent: 1 }), session(2026, 9, 1, { end_percent: 0.2 })],
      { a: { book_id: 'a', percent: 1, status: 'finished', updated_at: 1 } },
    );
    expect(dayKey(dates.get('a')!)).toBe('2026-03-01');
  });

  it('estimates time left from sessions that moved forward', () => {
    const stats = bookStats(
      'a',
      [
        session(2026, 12, 1, { duration_sec: 1000, start_percent: 0.1, end_percent: 0.2 }),
        session(2026, 12, 2, { duration_sec: 5000, start_percent: 0.2, end_percent: 0.2 }),
      ],
      { book_id: 'a', percent: 0.2, status: 'reading', updated_at: 1 },
      today,
    );
    expect(Math.round(stats.secondsLeft!)).toBe(8000);
    expect(stats.expectedFinish).not.toBeNull();
  });

  it('does not take skipping ahead for fast reading', () => {
    const now: ProgressRecord = { book_id: 'a', percent: 0.03, status: 'reading', updated_at: 1 };
    const skipped = session(2026, 12, 1, { duration_sec: 40, start_percent: 0, end_percent: 0.6 });
    const minute = session(2026, 12, 2, { duration_sec: 60, start_percent: 0, end_percent: 0.03 });
    const read = session(2026, 12, 2, { duration_sec: 1200, start_percent: 0, end_percent: 0.03 });
    expect(bookStats('a', [skipped, minute], now, today).secondsLeft).toBeNull();
    expect(Math.round(bookStats('a', [skipped, read], now, today).secondsLeft! / 3600)).toBe(11);
  });

  it('describes yearly goal pace', () => {
    expect(yearPace(29, 36, today)).toBe('4 behind pace with 29 days left');
    expect(yearPace(36, 36, today)).toBe('Goal reached');
  });
});
