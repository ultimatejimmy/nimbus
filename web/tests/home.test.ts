import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { BookCatalogEntry, ProgressRecord, ReadingSession } from '../src/cloud/types';
import { longWordSize, titleWidth } from '../src/features/home/BoldBanner';
import { accentColor, darkEnough, mainColor, whiteContrast } from '../src/features/home/coverColor';
import { FAMOUS } from '../src/features/home/famousQuotes';
import { quoteOfTheDay } from '../src/features/home/quotes';
import { allSeries, currentBooks, dailyIndex, dayWords, hourWords, readsWell, streakWords, lastFiveWeeks, lastSevenDays, nextInSeries, passages, seriesWindow, closestToDone, timeAgo, timeParts, weekLetters } from '../src/features/home/homeData';
import {
  applyTheme, COLORS, currentTheme, DEFAULT_LAYOUT, HomeModule, MODULE_TYPES, moveModule, newModule, phoneSpans, readLayout, wideSpans,
} from '../src/features/home/layout';
import { PALETTES } from '../src/features/home/look';
import { CloudNotFoundError } from '../src/cloud/types';
import { db } from '../src/sync/db';
import { indexByDay } from '../src/features/stats/statsCalc';
import { fetchHome, newestHome, pushDeviceHome } from '../src/sync/homeLayout';

const book = (id: string, extra: Partial<BookCatalogEntry> = {}) =>
  ({ id, title: id, authors: [], added_at: '2026-01-01', ...extra }) as BookCatalogEntry;
const prog = (book_id: string, percent: number, extra: Partial<ProgressRecord> = {}) =>
  ({ book_id, percent, updated_at: 100, ...extra }) as ProgressRecord;
const today = new Date(2026, 11, 22, 20, 0);

describe('home layout', () => {
  const sized = (...sizes: string[]) => sizes.map((size) => ({ type: 'streak', size }) as HomeModule);

  it('fills every wide row of the default layout', () => {
    expect(wideSpans(DEFAULT_LAYOUT.modules)).toEqual([12, 3, 5, 4, 4, 5, 3]);
  });

  it('never overfills a row, and leaves a gap only beside small modules', () => {
    for (const sizes of [['s'], ['s', 's'], ['m'], ['m', 'l', 's'], ['s', 's', 's', 's', 's'], ['m', 'm', 'm', 'm']]) {
      let used = 0;
      for (const span of wideSpans(sized(...sizes))) {
        used = used + span > 12 ? span : used + span;
        expect(used).toBeLessThanOrEqual(12);
      }
      if (used < 12) expect(sizes[sizes.length - 1]).toBe('s');
    }
  });

  it('pairs small modules on a phone', () => {
    expect(phoneSpans(sized('l', 's', 's', 's', 'm', 's'))).toEqual([2, 1, 1, 2, 2, 2]);
  });

  it('gives the banner the whole row at every size', () => {
    for (const size of ['s', 'm', 'l'] as const) {
      const modules = [{ type: 'continue' as const, size }, { type: 'today' as const, size: 's' as const }];
      expect(wideSpans(modules)[0]).toBe(12);
      expect(phoneSpans(modules)).toEqual([2, 2]);
    }
  });
  it('works out how wide a wrapped title is', () => {
    const title = 'Twenty Thousand Leagues Under the Sea';
    expect([1, 2, 3, 4].map((n) => titleWidth(title, n))).toEqual([37, 21, 15, 13]);
    expect(titleWidth('Dracula', 3)).toBe(7);
    // Sized by the longest word, so it never breaks in the middle of one.
    expect(longWordSize('Frankenstein', 60)).toBe('min(1em, 8.06cqw)');
    expect(longWordSize('The Frankenstein Papers', 60)).toBe('min(1em, 8.06cqw)');
  });
  it('moves a module in either direction', () => {
    expect(moveModule(['a', 'b', 'c'], 'a', 'c')).toEqual(['b', 'c', 'a']);
    expect(moveModule(['a', 'b', 'c'], 'c', 'a')).toEqual(['c', 'a', 'b']);
    expect(moveModule(['a', 'b'], 'a', 'gone')).toEqual(['a', 'b']);
  });

  it('knows which theme is in use until a module is restyled', () => {
    const every = MODULE_TYPES.map((t) => newModule(t, 'mixed'));
    for (const theme of ['mixed', 'classic', 'bold'] as const) expect(currentTheme(applyTheme(every, theme))).toBe(theme);
    const custom = every.map((m) => (m.type === 'today' ? { ...m, color: 'blue' as const } : m));
    expect(currentTheme(custom)).toBeNull();
    // Color has no effect on a Classic module, so it does not count as a change.
    expect(currentTheme(applyTheme(every, 'classic').map((m) => ({ ...m, color: 'blue' as const })))).toBe('classic');
  });

  it('keeps modules, order and sizes when a theme is applied', () => {
    const mine = [{ ...newModule('week', 'mixed'), size: 'l' as const }, newModule('folder', 'mixed', [], 'Sci-Fi')];
    const bold = applyTheme(mine, 'bold');
    expect(bold.map((m) => [m.id, m.size, m.folder, m.style])).toEqual([['week', 'l', undefined, 'bold'], ['folder', 'm', 'Sci-Fi', 'bold']]);
  });

  it('reads a stored layout and drops what it does not know', () => {
    const read = readLayout({
      updated_at: 5,
      modules: [{ id: 'week', type: 'week', size: 'huge', style: 'bold', color: 'plaid' }, { type: 'from-the-future' }, null, { type: 'week' }, { type: 'folder' }, { type: 'folder' }],
    })!;
    expect(read.modules.map((m) => m.id)).toEqual(['week', 'folder', 'folder-2']);
    expect(read.modules[0]).toMatchObject({ size: 'm', style: 'bold', color: 'blue' });
    expect(readLayout('nonsense')).toBeNull();
    expect(readLayout({ modules: [], updated_at: 9 })).toEqual({ modules: [], updated_at: 9 });
  });

  it('uses the most recently changed layout', () => {
    const older = { modules: [], updated_at: 10 };
    const newer = { modules: [newModule('week', 'bold')], updated_at: 20 };
    expect(newestHome([older, null, newer])).toBe(newer);
    expect(newestHome([null])).toBe(DEFAULT_LAYOUT);
  });
});

describe('home layout sync', () => {
  const cloud = () => {
    const files: Record<string, unknown> = {};
    const fs = {
      uploadJson: async (path: string, data: unknown) => void (files[path] = JSON.parse(JSON.stringify(data))),
      downloadJson: async (path: string) => {
        if (!(path in files)) throw new CloudNotFoundError(path);
        return files[path];
      },
    } as any;
    return { files, fs };
  };
  const mine = { modules: [newModule('week', 'bold'), newModule('folder', 'classic', [], 'Sci-Fi')], updated_at: 50 };

  it('comes back the same in another browser', async () => {
    const { files, fs } = cloud();
    await pushDeviceHome(fs, 'laptop', mine);
    expect(Object.keys(files)).toEqual(['_sync/devices/laptop/home.json']);
    expect(await fetchHome(fs, ['kobo', 'laptop'])).toEqual(mine);
    expect(await fetchHome(fs, ['kobo'])).toBe(DEFAULT_LAYOUT);
  });

  it('waits in the queue when it cannot be uploaded', async () => {
    await pushDeviceHome(null, 'laptop', mine);
    expect((await db.pendingQueue.toArray()).map((o) => [o.kind, o.rel_path])).toEqual([['home', '_sync/devices/laptop/home.json']]);
  });
});

describe('module colors', () => {
  const light = (hex: string) => {
    const [r, g, b] = [1, 3, 5].map((i) => {
      const c = parseInt(hex.slice(i, i + 2), 16) / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const contrast = (a: string, b: string) => {
    const [hi, lo] = [light(a), light(b)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
  };

  it('offers every color, readable in all of them', () => {
    expect(COLORS.map(([c]) => c).filter((c) => c !== 'book').sort()).toEqual(Object.keys(PALETTES).sort());
    for (const [name, [bg, ink, mute, accent]] of Object.entries(PALETTES)) {
      expect(contrast(bg, ink), `${name} text`).toBeGreaterThanOrEqual(5);
      expect(contrast(bg, mute), `${name} small text`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(bg, accent), `${name} bars`).toBeGreaterThanOrEqual(3);
    }
  });
});

describe('home data', () => {
  it('lists every series, the ones being read first', () => {
    const inSeries = (id: string, name: string, n: number) => ({ id, title: id, series: name, series_index: n }) as any;
    const list = allSeries([inSeries('b2', 'B', 2), inSeries('a1', 'A', 1), inSeries('c1', 'C', 1), inSeries('b1', 'B', 1)], ['C']);
    expect(list.map((s) => [s.name, s.books.map((b) => b.id)])).toEqual([['C', ['c1']], ['A', ['a1']], ['B', ['b1', 'b2']]]);
  });

  it('lists books being read, latest first', () => {
    const books = ['old', 'new', 'done', 'unread', 'held', 'gone'].map((id) => book(id, { deleted: id === 'gone' }));
    const progress = Object.fromEntries(
      [
        prog('old', 0.2, { status: 'reading', updated_at: 10 }), prog('new', 0.5, { updated_at: 5 }),
        prog('done', 1, { status: 'finished' }), prog('unread', 0, { status: 'unread' }),
        prog('held', 0.3, { status: 'abandoned' }), prog('gone', 0.3, { status: 'reading' }),
      ].map((p) => [p.book_id, p]),
    );
    const sessions = [{ book_id: 'new', start_time: 50, duration_sec: 60 }] as ReadingSession[];
    expect(currentBooks(books, progress, sessions, today).map((c) => c.book.id)).toEqual(['new', 'old']);
  });

  it('suggests the book after the last one finished or being read in a series', () => {
    const books = [1, 2, 3, 4].map((n) => book(`h${n}`, { series: 'Holmes', series_index: n }));
    const done = new Map([['h1', new Date(2026, 1, 1)], ['h2', new Date(2026, 2, 1)]]);
    const next = (progress: Record<string, any>, finished: Map<string, Date>) =>
      nextInSeries(books, progress, finished, currentBooks(books, progress, [], today))
        .map((s) => [s.next.id, s.read.length, s.reading?.id ?? null, s.total]);
    expect(next({}, done)).toEqual([['h3', 2, null, 4]]);
    // A book still being read leads to the one after it, but isn't counted as read.
    expect(next({ h1: prog('h1', 0.03, { status: 'reading' }) }, new Map())).toEqual([['h2', 0, 'h1', 4]]);
    expect(next({ h3: prog('h3', 0.1) }, done)).toEqual([['h4', 2, 'h3', 4]]);
    expect(next({ h3: prog('h3', 0.1, { status: 'abandoned' }) }, done)).toEqual([]);
    expect(next({}, new Map())).toEqual([]);
    expect(next({}, new Map([['h4', today]]))).toEqual([]);
    expect(next({ h4: prog('h4', 0.5) }, done)).toEqual([]);
  });

  it('puts the series read most recently first', () => {
    const books = ['a', 'b'].flatMap((s) => [1, 2].map((n) => book(`${s}${n}`, { series: s, series_index: n })));
    const progress = { b1: prog('b1', 0.1, { updated_at: new Date(2026, 11, 20).getTime() / 1000 }) } as Record<string, any>;
    const list = nextInSeries(books, progress, new Map([['a1', new Date(2026, 11, 1)]]), currentBooks(books, progress, [], today));
    expect(list.map((s) => s.next.id)).toEqual(['b2', 'a2']);
  });

  it('shows the book before the next one, and fills up from either end of the series', () => {
    const books = [1, 2, 3, 4, 5].map((n) => book(`h${n}`, { series_index: n }));
    const ids = (next: string, count: number) => seriesWindow(books, next, count).map((b) => b.id).join();
    expect([ids('h2', 3), ids('h4', 3), ids('h5', 3), ids('h1', 2), ids('h3', 9)]).toEqual(['h1,h2,h3', 'h3,h4,h5', 'h3,h4,h5', 'h1,h2', 'h1,h2,h3,h4,h5']);
  });

  it('finds the book closest to done and says the time in a few characters', () => {
    const now = (id: string, secondsLeft: number | null) => ({ book: book(id), secondsLeft }) as any;
    const { first, more } = closestToDone([now('a', null), now('b', 9000), now('c', 2400), now('d', 7000)]);
    expect([first!.book.id, more]).toEqual(['c', 1]);
    expect(closestToDone([now('a', null)])).toEqual({ first: null, more: 0 });
    expect([20, 2400, 3660, 4260, 7200, 32400].map(timeParts)).toEqual([['1', 'min'], ['40', 'min'], ['1', 'h'], ['1 h 10', 'min'], ['2', 'h'], ['9', 'h']]);
  });

  it('skips highlights cut out of the middle of a sentence', () => {
    expect(readsWell('unusual powers and make themse')).toBe(false);
    expect(readsWell('and that has made all the difference.')).toBe(true);
    expect(readsWell('Two roads diverged in a yellow wood')).toBe(true);
    const own = passages([book('b')], { b: [{ id: '1', book_id: 'b', type: 'highlight', text: 'unusual powers and make themse', deleted: false, created_at: 1 } as any] });
    for (let skip = 0; skip < 4; skip++) expect(quoteOfTheDay('mix', own, [], new Date(2026, 11, 22), skip)?.highlightId).toBeUndefined();
    expect(quoteOfTheDay('own', own, [], new Date(2026, 11, 22))?.highlightId).toBe('1');
  });

  it('puts hours, streaks and days into words', () => {
    expect([0, 1, 12, 13, 18, 22].map(hourWords)).toEqual(['midnight', 'one in the morning', 'noon', 'one in the afternoon', 'six in the evening', 'ten at night']);
    expect([0, 1, 2, 12].map(streakWords)).toEqual(['No streak right now', 'One day', 'Two days in a row', '12 days in a row']);
    const today = new Date(2026, 11, 22, 9);
    const on = (m: number, d: number, y = 2026) => dayWords(new Date(y, m, d, 20), today);
    expect([on(11, 22), on(11, 21), on(11, 16), on(11, 15), on(4, 3, 2025)]).toEqual(['Today', 'Yesterday', 'Wednesday', 'Dec 15', 'May 2025']);
    expect(dayWords(new Date('nonsense'), today)).toBe('');
  });

  it('names the last seven days by letter', () => {
    expect(weekLetters(new Date(2026, 11, 22)).join('')).toBe('WTFSSMT');
  });

  it('leaves bookmarks and deleted highlights out of the daily passage', () => {
    const ann = (id: string, extra: object) => ({ id, book_id: 'b', type: 'highlight', text: 'A passage long enough to stand alone.', deleted: false, ...extra }) as any;
    const list = passages([book('b')], { b: [ann('1', {}), ann('2', { deleted: true }), ann('3', { type: 'bookmark' }), ann('4', { text: 'word' })] });
    expect(list.map((p) => p.highlight.id)).toEqual(['1']);
    expect(passages([book('b')], { b: [ann('4', { text: 'word' })] })).toHaveLength(1);
  });

  it('takes quotes from famous books, highlights, or both in turn', () => {
    const day = new Date(2026, 11, 22);
    const lib = [{ ...book('d'), title: 'Dracula', authors: ['Bram Stoker'] }];
    const own = passages([book('b')], { b: [{ id: '1', book_id: 'b', type: 'highlight', text: 'A passage long enough to stand alone.', deleted: false, created_at: 1 } as any] });
    const run = (source: 'mix' | 'famous' | 'own', mine = own, short = false) =>
      Array.from({ length: 400 }, (_, i) => quoteOfTheDay(source, mine, lib, day, i, short));
    const famous = run('famous');
    expect(famous.some((q) => q!.highlightId)).toBe(false);
    expect(new Set(famous.map((q) => q!.text)).size).toBe(FAMOUS.flatMap(([, , lines]) => lines).length);
    expect(famous.slice(1).filter((q, i) => q!.title === famous[i]!.title).length).toBeLessThan(5);
    expect(famous.find((q) => q!.title === 'Dracula')!.book?.id).toBe('d');
    expect(famous.find((q) => q!.title === 'Emma')!.book).toBeUndefined();
    expect(run('mix').filter((q) => q!.highlightId)).toHaveLength(200);
    expect(run('mix', []).every((q) => q && !q.highlightId)).toBe(true);
    expect(run('own', [])[0]).toBeNull();
    expect(run('famous', own, true).every((q) => q!.text.length <= 70)).toBe(true);
  });

  it('keeps the daily passage all day and moves on when asked', () => {
    const at = dailyIndex(5, today);
    expect(dailyIndex(5, new Date(2026, 11, 22, 1))).toBe(at);
    expect(dailyIndex(5, today, 1)).toBe((at + 1) % 5);
    expect(dailyIndex(0, today)).toBe(-1);
  });

  it('counts days up to and including today', () => {
    const at = (day: number) => ({ book_id: 'b', start_time: new Date(2026, 11, day, 12).getTime() / 1000, duration_sec: 600 }) as ReadingSession;
    const days = indexByDay([at(22), at(16), at(15)]);
    expect(lastSevenDays(days, today).map((d) => d.minutes)).toEqual([10, 0, 0, 0, 0, 0, 10]);
    const weeks = lastFiveWeeks(days, today);
    expect([weeks.length, weeks[34], weeks[33], weeks.filter(Boolean).length]).toEqual([35, true, false, 3]);
  });

  it('says how long ago in plain words', () => {
    const ago = (sec: number) => timeAgo(today.getTime() / 1000 - sec, today);
    expect([ago(30), ago(600), ago(7200), ago(90000), ago(400 * 86400)]).toEqual(['just now', '10 min ago', '2 h ago', 'yesterday', 'over a year ago']);
  });
});

describe('cover color', () => {
  const pixels = (...groups: [number, number[]][]) => groups.flatMap(([n, rgb]) => Array.from({ length: n }, () => [...rgb, 255]).flat());

  it('prefers a strong color over a white background', () => {
    const [r, g, b] = mainColor(pixels([70, [255, 255, 255]], [30, [200, 20, 30]]));
    expect([r, g, b]).toEqual([200, 20, 30]);
  });
  it('uses the average for a gray cover and survives an empty one', () => {
    expect(mainColor(pixels([10, [100, 100, 100]]))).toEqual([100, 100, 100]);
    expect(mainColor([])).toHaveLength(3);
  });
  it('finds a second color that stands out, or makes a pale one', () => {
    const red: [number, number, number] = [110, 20, 32];
    expect(accentColor(pixels([70, red], [10, [255, 255, 255]], [20, [245, 215, 175]]), red)).toEqual([245, 215, 175]);
    expect(accentColor(pixels([97, red], [3, [245, 215, 175]]), red)).toEqual([223, 203, 206]);
  });
  it('is always dark enough for white text', () => {
    for (const c of [[255, 255, 255], [255, 230, 0], [0, 200, 255], [0, 0, 0]] as [number, number, number][]) expect(whiteContrast(darkEnough(c))).toBeGreaterThanOrEqual(8);
  });
});
