import React, { useEffect, useRef, useState } from 'react';
import { BookOpen, ChevronRight, Flame, Shuffle, Smartphone, Users } from 'lucide-react';
import { BookCatalogEntry, ReadingGoals } from '../../cloud/types';
import { baseName } from '../../sync/folders';
import { formatTimeLeft } from '../reader/contents';
import { XRayEntry } from '../reader/xray';
import { deviceName, formatDuration, shortDate } from '../stats/statsCalc';
import { CurrentBook, dailyIndex, hourName, Passage, SeriesNext, timeAgo } from './homeData';
import { BoldBanner } from './BoldBanner';
import { HomeModule, ModuleSize, ModuleType } from './layout';
import type { HomePage } from './ModulePage';
import type { StatsStart } from '../stats/StatsView';

/** Where a module leads: a page of its own, or the tab that already shows its data. */
export type HomeTarget =
  | { page: HomePage }
  | { tab: 'stats'; start: StatsStart }
  | { tab: 'highlights'; highlightId?: string }
  | { tab: 'library'; folder?: string };

export interface HomeData {
  today: Date;
  coverUrls: Record<string, string>;
  current: CurrentBook[];
  /** Chapter starts of the current book, when its X-Ray data has them. */
  chapters: number[];
  people: XRayEntry[];
  todayMinutes: number;
  goals: ReadingGoals;
  week: { label: string; name: string; minutes: number }[];
  streak: number;
  bestStreak: number;
  fiveWeeks: boolean[];
  passages: Passage[];
  series: SeriesNext[];
  added: BookCatalogEntry[];
  finishedThisYear: BookCatalogEntry[];
  /** When each finished book was finished. */
  finished: Map<string, Date>;
  allSeries: { name: string; books: BookCatalogEntry[] }[];
  hours: number[];
  folderBooks: (path: string) => BookCatalogEntry[];
  onOpen: (book: BookCatalogEntry) => void;
  onGo: (target: HomeTarget) => void;
}

interface BodyProps {
  module: HomeModule;
  data: HomeData;
}

export const MUTE = 'text-[var(--m-mute)]';
export const FOCUS = 'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--m-ink)]';
export const SOLID = `inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl bg-[var(--m-ink)] px-5 text-sm font-semibold text-[var(--m-bg)] transition hover:opacity-90 ${FOCUS}`;
export const SOFT = `inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl bg-[var(--m-track)] px-4 text-sm font-semibold text-[var(--m-ink)] transition hover:opacity-90 ${FOCUS}`;
const LINK = `rounded underline-offset-4 hover:underline ${FOCUS}`;

export const percentText = (p: number) => `${Math.round(p * 100)}%`;
/** An estimate, so long ones are given in whole hours. */
export const roughTime = (seconds: number) => formatTimeLeft(seconds >= 2 * 3600 ? Math.round(seconds / 3600) * 3600 : seconds);
export const leftText = (seconds: number | null) => (seconds == null ? '' : `About ${roughTime(seconds)} left`);

/** A module's title. With `onOpen` it leads to the full page, and a click anywhere on the module uses it too. */
export const Title: React.FC<{ onOpen?: () => void; children: React.ReactNode }> = ({ onOpen, children }) =>
  onOpen ? (
    <button data-open onClick={onOpen} className={`group/title -my-2.5 flex min-w-0 items-center gap-0.5 rounded-lg py-2.5 text-left ${FOCUS}`}>
      <span className="truncate">{children}</span>
      <ChevronRight aria-hidden="true" className="h-4 w-4 shrink-0 opacity-60 transition group-hover/title:translate-x-0.5 group-hover/title:opacity-100" />
    </button>
  ) : (
    <span className="block truncate">{children}</span>
  );

const Head: React.FC<{ title: string; onOpen?: () => void; children?: React.ReactNode }> = ({ title, onOpen, children }) => (
  <div className="flex min-h-[1.5rem] items-center justify-between gap-3">
    <h3 className="min-w-0 text-[15px] font-semibold"><Title onOpen={onOpen}>{title}</Title></h3>
    {children != null && <div className={`shrink-0 text-[13px] ${MUTE}`}>{children}</div>}
  </div>
);

const Empty: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <p className={`my-auto max-w-sm text-sm leading-relaxed ${MUTE}`}>{children}</p>
);

/** A number big enough to read across the room, for Bold modules. */
const Big: React.FC<{ value: React.ReactNode; children: React.ReactNode }> = ({ value, children }) => (
  <div className="mt-auto flex flex-wrap items-baseline gap-x-2.5 gap-y-1 pt-2">
    <span className="text-[3.75rem] font-bold leading-[0.86] tracking-[-0.035em] [@container(min-width:15rem)]:text-[6rem]">{value}</span>
    <span className="whitespace-nowrap text-sm font-semibold leading-tight">{children}</span>
  </div>
);

export const Cover: React.FC<{ book: BookCatalogEntry; data: HomeData; className?: string }> = ({ book, data, className = '' }) => {
  const url = data.coverUrls[book.id];
  return (
    <span className={`block aspect-[2/3] overflow-hidden rounded-md bg-slate-600 shadow-[0_6px_14px_-5px_rgb(0_0_0/0.45)] ${className}`}>
      {url ? (
        <img src={url} alt="" className="h-full w-full object-cover" draggable={false} />
      ) : (
        <span className="flex h-full items-center justify-center p-1.5 text-center text-[11px] font-medium leading-snug text-white">
          <span className="line-clamp-4 break-words">{book.title}</span>
        </span>
      )}
    </span>
  );
};

const CoverButton: React.FC<{ book: BookCatalogEntry; data: HomeData; className?: string }> = ({ book, data, className = '' }) => (
  <button
    onClick={() => data.onOpen(book)}
    title={book.title}
    aria-label={`Open ${book.title}`}
    className={`block rounded-md transition hover:-translate-y-0.5 motion-reduce:transform-none ${FOCUS} ${className}`}
  >
    <Cover book={book} data={data} />
  </button>
);

/** One row of covers, as many as fit. */
const CoverRow: React.FC<{ books: BookCatalogEntry[]; data: HomeData }> = ({ books, data }) => {
  const ref = useRef<HTMLDivElement>(null);
  const [fits, setFits] = useState(4);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => setFits(Math.max(3, Math.floor((el.clientWidth + 14) / (72 + 14))));
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    return () => watch.disconnect();
  }, []);
  return (
    <div ref={ref} className="mt-auto grid gap-3.5 pt-4" style={{ gridTemplateColumns: `repeat(${fits}, minmax(0, 1fr))` }}>
      {books.slice(0, fits).map((b) => (
        <CoverButton key={b.id} book={b} data={data} className="max-w-[8.5rem]" />
      ))}
    </div>
  );
};

export const Bar: React.FC<{ value: number; label: string; className?: string }> = ({ value, label, className = 'h-1.5' }) => (
  <div
    role="progressbar"
    aria-label={label}
    aria-valuemin={0}
    aria-valuemax={100}
    aria-valuenow={Math.round(Math.min(1, value) * 100)}
    className={`overflow-hidden rounded-full bg-[var(--m-track)] ${className}`}
  >
    <div className="h-full rounded-full bg-[var(--m-accent)]" style={{ width: `${Math.min(1, Math.max(0, value)) * 100}%` }} />
  </div>
);

/** Progress through the book, split at its chapters when they are known. */
export const ChapterBar: React.FC<{ percent: number; chapters: number[]; tight?: boolean }> = ({ percent, chapters, tight }) => {
  const starts = [0, ...chapters.filter((c) => c > 0.002 && c < 0.998)];
  if (starts.length < 3 || starts.length > (tight ? 30 : 50)) return <Bar value={percent} label="Progress in the book" className="h-2.5" />;
  return (
    <div
      role="progressbar"
      aria-label="Progress in the book, by chapter"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(percent * 100)}
      className={`flex h-2.5 ${tight ? 'gap-[2px]' : 'gap-[3px]'}`}
    >
      {starts.map((start, i) => {
        const size = (starts[i + 1] ?? 1) - start;
        const filled = Math.min(1, Math.max(0, (percent - start) / size));
        return (
          <span key={start} className="min-w-[2px] overflow-hidden rounded-[3px] bg-[var(--m-track)]" style={{ flex: `${size} 1 0` }}>
            <span className="block h-full bg-[var(--m-accent)]" style={{ width: `${filled * 100}%` }} />
          </span>
        );
      })}
    </div>
  );
};

const CLASSIC_COVER: Record<ModuleSize, string> = {
  s: 'w-16 [@container(min-width:44rem)]:w-32',
  m: 'w-24 [@container(min-width:44rem)]:w-48',
  l: 'w-32 [@container(min-width:44rem)]:w-60',
};

const Continue: React.FC<BodyProps> = ({ module, data }) => {
  const [now, ...others] = data.current;
  if (!now) {
    const next = data.added[0];
    return (
      <div className="flex flex-1 items-center gap-6">
        {next && <Cover book={next} data={data} className="w-24 shrink-0" />}
        <div>
          <h3 className="font-serif text-3xl font-semibold">Nothing open right now</h3>
          <p className={`mt-2 text-sm ${MUTE}`}>{next ? `${next.title} is the newest book in your library.` : 'Open a book and it will wait for you here.'}</p>
          <div className="mt-5 flex flex-wrap gap-2.5">
            {next && <button className={SOLID} onClick={() => data.onOpen(next)}><BookOpen className="h-4 w-4" /> Start reading</button>}
            <button className={SOFT} onClick={() => data.onGo({ tab: 'library' })}>Choose a book</button>
          </div>
        </div>
      </div>
    );
  }
  const { book } = now;
  const url = data.coverUrls[book.id];
  if (module.style === 'bold') return <BoldBanner size={module.size} now={now} data={data} />;
  const where = [now.chapter && now.chapter.length < 60 ? now.chapter : null, percentText(now.percent)].filter(Boolean).join(' · ');
  const read = `Last read ${now.deviceId ? `on ${deviceName(now.deviceId)}, ` : ''}${timeAgo(now.lastRead, data.today)}`;
  const title = book.title.length > 60 ? 'text-2xl' : book.title.length > 26 ? 'text-3xl [@container(min-width:44rem)]:text-4xl' : 'text-4xl [@container(min-width:44rem)]:text-6xl';
  const actions = (
    <div className="mt-5 flex flex-wrap gap-2.5">
      <button className={`${SOLID} flex-1 [@container(min-width:30rem)]:flex-none`} onClick={() => data.onOpen(book)}>
        <BookOpen className="h-[18px] w-[18px]" /> Continue
      </button>
      {data.people.length > 0 && (
        <button className={SOFT} onClick={() => data.onGo({ page: 'people' })}>
          <Users className="h-[18px] w-[18px]" /> Who's who
        </button>
      )}
    </div>
  );

  return (
    <>
      {url && (
        <div aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden rounded-[inherit]">
          <img src={url} alt="" className="absolute inset-0 h-full w-full scale-125 object-cover opacity-25 blur-3xl" />
        </div>
      )}
      <div className="relative flex flex-1 gap-8">
        <div className="flex min-w-0 flex-1 flex-col justify-center">
          <div className="flex items-center gap-5 [@container(min-width:44rem)]:gap-9">
            <Cover book={book} data={data} className={`shrink-0 self-start [@container(min-width:44rem)]:self-center ${CLASSIC_COVER[module.size]}`} />
            <div className="min-w-0 flex-1">
              <div className={`flex text-sm ${MUTE}`}><Title onOpen={() => data.onGo({ page: 'continue' })}>You left off here</Title></div>
              <h3 className={`mt-1.5 -mb-[0.14em] pb-[0.14em] line-clamp-3 break-words font-serif font-semibold leading-[1.08] tracking-tight ${title}`}>{book.title}</h3>
              <p className={`mt-1.5 truncate text-[15px] ${MUTE}`}>{book.authors.join(', ')}</p>
              <div className="mt-6 hidden [@container(min-width:44rem)]:block">
                <ProgressLines percent={now.percent} chapters={data.chapters} where={where} left={leftText(now.secondsLeft)} />
                {actions}
              </div>
            </div>
          </div>
          <div className="mt-5 [@container(min-width:44rem)]:hidden">
            <ProgressLines percent={now.percent} chapters={data.chapters} where={where} left={leftText(now.secondsLeft)} />
            {actions}
          </div>
        </div>
        <aside className="-mb-6 -mr-6 mt-[calc(-1*var(--above,1.5rem))] hidden w-72 shrink-0 flex-col gap-5 bg-black/35 p-6 pt-[var(--above,1.5rem)] [@container(min-width:60rem)]:flex">
          <h4 className="text-[15px] font-semibold">Also reading</h4>
          {others.length === 0 && <p className={`text-sm ${MUTE}`}>Only this one. A second book in progress shows up here.</p>}
          {others.slice(0, module.size === 's' ? 1 : 2).map((o) => (
            <button key={o.book.id} onClick={() => data.onOpen(o.book)} className={`flex items-center gap-3.5 rounded-lg text-left ${FOCUS}`}>
              <Cover book={o.book} data={data} className="w-14 shrink-0" />
              <span className="min-w-0 flex-1">
                <span className="line-clamp-2 text-sm font-semibold leading-snug">{o.book.title}</span>
                <span className={`mb-2 mt-1 block text-[13px] ${MUTE}`}>
                  {percentText(o.percent)}
                  {o.secondsLeft != null ? ` · ${roughTime(o.secondsLeft)} left` : ` · ${timeAgo(o.lastRead, data.today)}`}
                </span>
                <Bar value={o.percent} label={`Progress in ${o.book.title}`} />
              </span>
            </button>
          ))}
          <p className={`mt-auto flex items-center gap-2 text-[13px] ${MUTE}`}>
            <Smartphone className="h-4 w-4 shrink-0" />
            <span className="line-clamp-2">{read}</span>
          </p>
        </aside>
      </div>
    </>
  );
};

const ProgressLines: React.FC<{ percent: number; chapters: number[]; where: string; left: string }> = ({ percent, chapters, where, left }) => (
  <>
    <ChapterBar percent={percent} chapters={chapters} />
    <p className={`mt-2.5 flex justify-between gap-4 text-sm ${MUTE}`}>
      <span className="min-w-0 truncate">{where}</span>
      <span className="shrink-0">{left}</span>
    </p>
  </>
);

const Today: React.FC<BodyProps> = ({ module, data }) => {
  const goal = data.goals.daily_minutes;
  const value = goal ? data.todayMinutes / goal : 0;
  const open = () => data.onGo({ tab: 'stats', start: { tab: 'overview', unit: 'week', section: 'goals' } });
  const setGoal = !goal && (
    <button className={`${LINK} text-[13px]`} onClick={open}>Set a goal</button>
  );
  if (module.style === 'bold') {
    return (
      <>
        <Head title="Today" onOpen={open}>{setGoal || (value >= 1 ? 'Goal met' : null)}</Head>
        <Big value={data.todayMinutes}>{goal ? <>of {goal}<br />minutes</> : 'minutes'}</Big>
        {goal && <Bar value={value} label="Daily reading goal" className="mt-4 h-3.5" />}
      </>
    );
  }
  const r = 44;
  const around = 2 * Math.PI * r;
  return (
    <>
      <Head title="Today" onOpen={open}>{setGoal || (value >= 1 ? 'Goal met' : null)}</Head>
      <div className="flex flex-1 items-center justify-center pt-3">
        <svg viewBox="0 0 100 100" role="img" aria-label={goal ? `${data.todayMinutes} of ${goal} minutes read today` : `${data.todayMinutes} minutes read today`} className="h-32 w-32 lg:h-40 lg:w-40">
          <circle cx="50" cy="50" r={r} fill="none" stroke="var(--m-track)" strokeWidth="9" />
          {value > 0 && (
            <circle cx="50" cy="50" r={r} fill="none" stroke="var(--m-accent)" strokeWidth="9" strokeLinecap="round" strokeDasharray={`${around * Math.min(1, value)} ${around}`} transform="rotate(-90 50 50)" />
          )}
          <text x="50" y="55" textAnchor="middle" fontSize="28" fontWeight="650" fill="var(--m-ink)">{data.todayMinutes}</text>
          <text x="50" y="69" textAnchor="middle" fontSize="9.5" fill="var(--m-mute)">{goal ? `of ${goal} min` : 'min'}</text>
        </svg>
      </div>
    </>
  );
};

const Week: React.FC<BodyProps> = ({ data }) => {
  const most = Math.max(1, ...data.week.map((d) => d.minutes));
  const total = data.week.reduce((n, d) => n + d.minutes, 0);
  return (
    <>
      <Head title="Your week" onOpen={() => data.onGo({ tab: 'stats', start: { tab: 'overview', unit: 'week' } })}>{total > 0 ? formatDuration(total * 60) : 'No reading yet'}</Head>
      <div className="mt-auto flex h-44 items-stretch gap-1 pt-3" role="img" aria-label={`Minutes read: ${data.week.map((d) => `${d.name} ${d.minutes}`).join(', ')}`}>
        {data.week.map((d) => (
          <div key={d.name} className="flex min-w-0 flex-1 flex-col items-center" title={`${d.name}: ${formatDuration(d.minutes * 60)}`}>
            <div className="flex w-full flex-1 flex-col items-center justify-end border-b border-[var(--m-track)]">
              {d.minutes > 0 && <span className="mb-1.5 text-xs font-semibold">{d.minutes}</span>}
              <div className="w-6 max-w-[70%] rounded-t bg-[var(--m-accent)]" style={{ height: `${(d.minutes / most) * 78}%` }} />
            </div>
            <span className={`mt-2 text-xs ${MUTE}`}>{d.label}</span>
          </div>
        ))}
      </div>
    </>
  );
};

const Highlight: React.FC<BodyProps> = ({ module, data }) => {
  const [skip, setSkip] = useState(0);
  const pick = data.passages[dailyIndex(data.passages.length, data.today, skip)];
  if (!pick) {
    return (
      <>
        <Head title="From your highlights" onOpen={() => data.onGo({ tab: 'highlights' })} />
        <Empty>Passages you highlight in any book show up here, a new one each day.</Empty>
      </>
    );
  }
  const { book, highlight } = pick;
  const open = () => data.onGo({ tab: 'highlights', highlightId: highlight.id });
  const text = highlight.text.trim();
  const size = text.length > 190 ? 'text-base' : text.length > 110 ? 'text-lg' : 'text-xl [@container(min-width:26rem)]:text-2xl';
  const bold = module.style === 'bold';
  return (
    <>
      <Head title="From your highlights" onOpen={open}>
        {data.passages.length > 1 && (
          <button onClick={() => setSkip((n) => n + 1)} aria-label="Show another highlight" title="Show another highlight" className={`-m-2.5 rounded-lg p-2.5 ${FOCUS}`}>
            <Shuffle className="h-[18px] w-[18px]" />
          </button>
        )}
      </Head>
      <blockquote className={`mt-3.5 line-clamp-6 break-words font-serif leading-[1.45] ${size} ${bold ? 'font-semibold' : 'font-medium'}`}>
        {bold ? text : <span className="rounded-sm bg-yellow-200 box-decoration-clone px-1 py-0.5 text-slate-900 dark:bg-yellow-700/45 dark:text-yellow-50">{text}</span>}
      </blockquote>
      <button onClick={open} className={`mt-auto flex items-center gap-3 rounded-lg pt-4 text-left text-[13px] ${FOCUS}`}>
        {!bold && <Cover book={book} data={data} className="w-7 shrink-0 !rounded-[3px]" />}
        <span className="min-w-0">
          <span className="block truncate font-semibold">{book.title}</span>
          <span className={`block truncate ${MUTE}`}>{highlight.chapter?.trim() || `Highlighted ${shortDate(new Date(highlight.created_at * 1000))}`}</span>
        </span>
      </button>
    </>
  );
};

const Series: React.FC<BodyProps> = ({ data }) => {
  const s = data.series[0];
  if (!s) {
    return (
      <>
        <Head title="Next in series" onOpen={() => data.onGo({ page: 'series' })} />
        <Empty>When you finish a book in a series, the next one you own waits here.</Empty>
      </>
    );
  }
  return (
    <>
      <Head title={`Next in ${s.name}`} onOpen={() => data.onGo({ page: 'series' })}>{s.read.length} of {s.total} read</Head>
      <div className="mt-auto flex items-end gap-4 pt-4">
        {s.read.slice(-2).map((b) => (
          <Cover key={b.id} book={b} data={data} className="hidden w-12 shrink-0 opacity-60 [@container(min-width:24rem)]:block" />
        ))}
        <CoverButton book={s.next} data={data} className="w-24 shrink-0 [@container(min-width:22rem)]:w-28" />
        <div className="min-w-0">
          <p className="line-clamp-3 text-[15px] font-semibold leading-snug">{s.next.title}</p>
          <p className={`mb-3 mt-1 text-[13px] ${MUTE}`}>Book {s.next.series_index}</p>
          <button className={SOFT} onClick={() => data.onOpen(s.next)}>Start</button>
        </div>
      </div>
    </>
  );
};

const Added: React.FC<BodyProps> = ({ data }) => (
  <>
    <Head title="Recently added" onOpen={() => data.onGo({ page: 'added' })}>{data.added.length} {data.added.length === 1 ? 'book' : 'books'}</Head>
    {data.added.length ? <CoverRow books={data.added} data={data} /> : <Empty>New books show up here.</Empty>}
  </>
);

const Streak: React.FC<BodyProps> = ({ module, data }) => {
  const open = () => data.onGo({ tab: 'stats', start: { tab: 'calendar' } });
  const unit = data.streak === 1 ? 'day' : 'days';
  const best = data.bestStreak > data.streak ? `Best ${data.bestStreak}` : data.streak > 1 ? 'Your best yet' : null;
  if (module.style === 'bold') {
    return (
      <>
        <Head title="Streak" onOpen={open}>{best || <Flame className="h-[18px] w-[18px]" />}</Head>
        <Big value={data.streak}>{unit}<br />in a row</Big>
      </>
    );
  }
  return (
    <>
      <Head title="Streak" onOpen={open}>{best}</Head>
      <div className="flex flex-1 flex-wrap items-center justify-between gap-x-4 gap-y-3 pt-2">
        <div>
          <p className="text-5xl font-semibold leading-none tracking-tight [@container(min-width:16rem)]:text-6xl">{data.streak}</p>
          <p className={`mt-1.5 text-sm ${MUTE}`}>{unit} in a row</p>
        </div>
        <div role="img" aria-label={`Read on ${data.fiveWeeks.filter(Boolean).length} of the last 35 days`} className="grid grid-cols-7 gap-[5px]">
          {data.fiveWeeks.map((read, i) => (
            <span key={i} className={`h-[11px] w-[11px] rounded-full ${read ? 'bg-[var(--m-accent)]' : 'bg-[var(--m-track)]'} ${i === 34 ? 'ring-2 ring-[var(--m-ink)] ring-offset-2 ring-offset-[var(--m-bg)]' : ''}`} />
          ))}
        </div>
      </div>
    </>
  );
};

const Year: React.FC<BodyProps> = ({ module, data }) => {
  const count = data.finishedThisYear.length;
  const goal = data.goals.yearly_books;
  const title = `Books in ${data.today.getFullYear()}`;
  const side = goal ? (count >= goal ? 'Goal met' : `${goal - count} to go`) : (
    <button className={LINK} onClick={() => data.onGo({ tab: 'stats', start: { tab: 'overview', unit: 'year', section: 'goals' } })}>Set a goal</button>
  );
  return (
    <>
      <Head title={title} onOpen={() => data.onGo({ page: 'year' })}>{side}</Head>
      <div className="mt-auto flex items-end justify-between gap-5">
        {module.style === 'bold' ? (
          <Big value={count}>{goal ? <>of {goal}<br />books</> : count === 1 ? 'book' : 'books'}</Big>
        ) : (
          <div>
            <p className="text-6xl font-semibold leading-none tracking-tight">{count}</p>
            <p className={`mt-1.5 text-sm ${MUTE}`}>{goal ? `of ${goal} finished` : 'finished'}</p>
          </div>
        )}
        <div className="hidden min-w-0 justify-end gap-2 [@container(min-width:22rem)]:flex">
          {data.finishedThisYear.slice(0, 3).map((b) => <Cover key={b.id} book={b} data={data} className="w-14 shrink-0" />)}
        </div>
      </div>
      {goal && <Bar value={count / goal} label="Yearly book goal" className="mt-4 h-3" />}
    </>
  );
};

const People: React.FC<BodyProps> = ({ data }) => (
  <>
    <Head title="Who's who" onOpen={data.people.length ? () => data.onGo({ page: 'people' }) : undefined}>
      {data.people.length > 0 && `${data.people.length} ${data.people.length === 1 ? 'person' : 'people'}`}
    </Head>
    {data.people.length ? (
      <>
        <ul className="mt-3.5 grid flex-1 content-start gap-x-6 gap-y-3 [@container(min-width:36rem)]:grid-cols-2">
          {data.people.slice(0, 4).map((p) => <Person key={p.name} person={p} clamp />)}
        </ul>
        <p className={`mt-3 truncate text-[13px] ${MUTE}`}>{data.current[0]?.book.title}, up to where you've read</p>
      </>
    ) : (
      <Empty>Shows the people in the book you're reading, once the X-Ray plugin in KOReader has made its X-Ray and Nimbus has synced it.</Empty>
    )}
  </>
);

export const Person: React.FC<{ person: XRayEntry; clamp?: boolean }> = ({ person, clamp }) => {
  const words = person.name.split(/\s+/).filter((w) => /^\p{L}/u.test(w));
  const initials = ((words[0]?.[0] || '') + (words.length > 1 ? words[words.length - 1][0] : '')).toUpperCase();
  return (
    <li className="flex min-w-0 gap-3 text-sm leading-snug">
      <span aria-hidden="true" className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[var(--m-track)] text-[13px] font-semibold">{initials}</span>
      <span className="min-w-0 flex-1">
        <span className="block font-semibold">{person.name}</span>
        <span className={`${clamp ? 'line-clamp-1' : 'block'} ${MUTE}`}>{(clamp ? person.detail || person.description : person.description || person.detail) || 'No details yet'}</span>
      </span>
    </li>
  );
};

const EVENINGS = [30, 60, 120] as const;

const Tonight: React.FC<BodyProps> = ({ data }) => {
  const [minutes, setMinutes] = useState<number>(60);
  const timed = data.current.filter((c) => c.secondsLeft != null).sort((a, b) => a.secondsLeft! - b.secondsLeft!);
  const fits = timed.filter((c) => c.secondsLeft! <= minutes * 60);
  const shown = (fits.length ? fits : timed).slice(0, 2);
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <h3 className="min-w-0 text-[15px] font-semibold"><Title onOpen={() => data.onGo({ page: 'tonight' })}>Finish tonight</Title></h3>
        <div className="flex rounded-xl bg-[var(--m-track)] p-1">
          {EVENINGS.map((m) => (
            <button key={m} onClick={() => setMinutes(m)} aria-pressed={minutes === m} className={`min-h-[34px] rounded-lg px-3 text-[13px] font-semibold ${FOCUS} ${minutes === m ? 'bg-[var(--m-bg)]' : ''}`}>
              {m < 60 ? `${m} min` : `${m / 60} h`}
            </button>
          ))}
        </div>
      </div>
      {shown.length === 0 ? (
        <Empty>Once Nimbus knows your pace in a book, it can tell which ones you could finish in an evening.</Empty>
      ) : (
        <div className="my-auto space-y-3.5 pt-4">
          {fits.length === 0 && <p className={`text-sm ${MUTE}`}>Nothing that short. Your closest:</p>}
          {shown.map((c) => (
            <button key={c.book.id} onClick={() => data.onOpen(c.book)} className={`flex w-full items-center gap-3.5 rounded-lg text-left ${FOCUS}`}>
              <Cover book={c.book} data={data} className="w-10 shrink-0" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-semibold">{c.book.title}</span>
                <span className={`mb-1.5 block text-[13px] ${MUTE}`}>About {roughTime(c.secondsLeft!)} to the end</span>
                <Bar value={c.percent} label={`Progress in ${c.book.title}`} />
              </span>
            </button>
          ))}
        </div>
      )}
    </>
  );
};

const Hours: React.FC<BodyProps> = ({ data }) => {
  const most = Math.max(...data.hours);
  const best = data.hours.indexOf(most);
  if (most === 0) {
    return (
      <>
        <Head title="When you read" />
        <Empty>Shows the hours you read most, from the last 90 days.</Empty>
      </>
    );
  }
  return (
    <>
      <Head title="When you read" onOpen={() => data.onGo({ tab: 'stats', start: { tab: 'overview', unit: 'all', section: 'hours' } })}>Last 90 days</Head>
      <p className="mt-2 text-2xl font-semibold tracking-tight">Mostly around {hourName(best)}</p>
      <div className="mt-auto pt-4">
        <div className="flex h-24 items-end gap-[2px] border-b border-[var(--m-track)]" role="img" aria-label={`Reading by hour of the day, highest around ${hourName(best)}`}>
          {data.hours.map((sec, h) => (
            <div key={h} title={`${hourName(h)}: ${formatDuration(sec)}`} className="flex h-full flex-1 items-end">
              <div className={`w-full rounded-t-[3px] bg-[var(--m-accent)] ${h === best ? '' : 'opacity-55'}`} style={{ height: sec ? `${Math.max(3, (sec / most) * 100)}%` : 0 }} />
            </div>
          ))}
        </div>
        <div className={`mt-1.5 flex justify-between text-xs ${MUTE}`}>
          <span>12 am</span><span>6 am</span><span>12 pm</span><span>6 pm</span><span>11 pm</span>
        </div>
      </div>
    </>
  );
};

const Folder: React.FC<BodyProps> = ({ module, data }) => {
  const books = module.folder ? data.folderBooks(module.folder) : [];
  return (
    <>
      <Head title={module.folder ? baseName(module.folder) : 'A folder'} onOpen={books.length ? () => data.onGo({ tab: 'library', folder: module.folder }) : undefined}>
        {books.length > 0 && `${books.length} ${books.length === 1 ? 'book' : 'books'}`}
      </Head>
      {books.length ? <CoverRow books={books} data={data} /> : (
        <Empty>{module.folder ? 'This folder is empty or was renamed. Choose another one in Customize.' : 'Choose a folder in Customize.'}</Empty>
      )}
    </>
  );
};

const BODIES: Record<ModuleType, React.FC<BodyProps>> = {
  continue: Continue,
  today: Today,
  week: Week,
  highlight: Highlight,
  series: Series,
  added: Added,
  streak: Streak,
  year: Year,
  people: People,
  tonight: Tonight,
  hours: Hours,
  folder: Folder,
};

export const ModuleBody: React.FC<BodyProps> = (props) => {
  const Body = BODIES[props.module.type];
  return <Body {...props} />;
};
