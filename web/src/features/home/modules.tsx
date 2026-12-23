import React, { RefObject, useEffect, useRef, useState } from 'react';
import { BookOpen, ChevronRight, Shuffle, Smartphone, Users } from 'lucide-react';
import { BookCatalogEntry, ReadingGoals } from '../../cloud/types';
import { formatTimeLeft } from '../reader/contents';
import { XRayEntry } from '../reader/xray';
import { deviceName } from '../stats/statsCalc';
import { CurrentBook, Passage, SeriesNext, timeAgo } from './homeData';
import { quoteOfTheDay } from './quotes';
import { BoldBanner, longWordSize } from './BoldBanner';
import { BOLD } from './boldModules';
import { CLASSIC } from './classicModules';
import { SmallBody } from './smallModules';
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
  /** Books read today, the longest first. */
  todayBooks: { book: BookCatalogEntry; minutes: number }[];
  goals: ReadingGoals;
  week: { label: string; name: string; minutes: number }[];
  streak: number;
  bestStreak: number;
  fiveWeeks: boolean[];
  passages: Passage[];
  books: BookCatalogEntry[];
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

export interface BodyProps {
  module: HomeModule;
  data: HomeData;
}

export const MUTE = 'text-[var(--m-mute)]';
export const FOCUS = 'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--m-ink)]';
export const SOLID = `inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl bg-[var(--m-ink)] px-5 text-sm font-semibold text-[var(--m-bg)] transition hover:opacity-90 ${FOCUS}`;
export const SOFT = `inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl bg-[var(--m-track)] px-4 text-sm font-semibold text-[var(--m-ink)] transition hover:opacity-90 ${FOCUS}`;
export const LINK = `rounded underline-offset-4 hover:underline ${FOCUS}`;

export const percentText = (p: number) => `${Math.round(p * 100)}%`;
/** An estimate, so long ones are given in whole hours. */
export const roughTime = (seconds: number) => formatTimeLeft(seconds >= 2 * 3600 ? Math.round(seconds / 3600) * 3600 : Math.max(60, seconds));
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

export const Head: React.FC<{ title: string; onOpen?: () => void; children?: React.ReactNode }> = ({ title, onOpen, children }) => (
  <div className="flex min-h-[1.5rem] items-center justify-between gap-3">
    <h3 className="flex min-w-0 text-[15px] font-semibold"><Title onOpen={onOpen}>{title}</Title></h3>
    {children != null && <div className={`shrink-0 text-[13px] ${MUTE}`}>{children}</div>}
  </div>
);

export const Empty: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <p className={`my-auto max-w-sm text-sm leading-relaxed ${MUTE}`}>{children}</p>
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

export const CoverButton: React.FC<{ book: BookCatalogEntry; data: HomeData; className?: string }> = ({ book, data, className = '' }) => (
  <button
    onClick={() => data.onOpen(book)}
    title={book.title}
    aria-label={`Open ${book.title}`}
    className={`block rounded-md transition hover:-translate-y-0.5 motion-reduce:transform-none ${FOCUS} ${className}`}
  >
    <Cover book={book} data={data} />
  </button>
);

/** The width an element has now, in pixels. */
export function useWidth(): [RefObject<HTMLDivElement>, number] {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(320);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => setWidth(el.clientWidth);
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    return () => watch.disconnect();
  }, []);
  return [ref, width];
}

export const Bar: React.FC<{ value: number; label: string; className?: string }> = ({ value, label, className = 'h-1.5' }) => (
  <div
    role="progressbar"
    aria-label={label}
    aria-valuemin={0}
    aria-valuemax={100}
    aria-valuenow={Math.round(Math.min(1, value) * 100)}
    className={`overflow-hidden rounded-full bg-[var(--m-track)] ${className}`}
  >
    <div className="h-full rounded-full bg-[var(--m-accent-text,var(--m-accent))]" style={{ width: `${Math.min(1, Math.max(0, value)) * 100}%` }} />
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

/** Share of a phone's banner, in cqw, left for the title beside that cover. */
const CLASSIC_ROOM: Record<ModuleSize, number> = { s: 70, m: 60, l: 48 };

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
              <h3 className={`mt-1.5 -mb-[0.14em] pb-[0.14em] line-clamp-3 break-words font-serif font-semibold leading-[1.08] tracking-tight ${title}`}>
                <span style={{ fontSize: longWordSize(book.title, CLASSIC_ROOM[module.size]) }}>{book.title}</span>
              </h3>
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

/** The quote to show and what its parts lead to: a highlight opens where it is, a famous line gives way to another. */
export function useQuote({ module, data }: BodyProps, short = false) {
  const [skip, setSkip] = useState(0);
  const source = module.quotes || 'mix';
  const quote = quoteOfTheDay(source, data.passages, data.books, data.today, skip, short);
  const own = source === 'own' || !!quote?.highlightId;
  return {
    quote,
    own,
    title: own ? 'From your highlights' : 'Quote of the day',
    more: source !== 'own' || data.passages.length > 1,
    another: () => setSkip((n) => n + 1),
    /** The highlight or the library's copy of the book. */
    open: own ? () => data.onGo({ tab: 'highlights', highlightId: quote?.highlightId }) : quote?.book && (() => data.onOpen(quote.book!)),
  };
}

export const AnotherQuote: React.FC<{ quote: ReturnType<typeof useQuote> }> = ({ quote }) =>
  quote.more ? (
    <button {...(quote.own ? {} : { 'data-open': true })} onClick={quote.another} aria-label="Show another quote" title="Show another quote" className={`-m-2.5 rounded-lg p-2.5 ${FOCUS}`}>
      <Shuffle className="h-[18px] w-[18px]" />
    </button>
  ) : null;

export function initials(name: string): string {
  const words = name.split(/\s+/).filter((w) => /^\p{L}/u.test(w));
  return ((words[0]?.[0] || '') + (words.length > 1 ? words[words.length - 1][0] : '')).toUpperCase();
}

export const Person: React.FC<{ person: XRayEntry; clamp?: boolean }> = ({ person, clamp }) => {
  return (
    <li className="flex min-w-0 gap-3 text-sm leading-snug">
      <span aria-hidden="true" className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[var(--m-track)] text-[13px] font-semibold">{initials(person.name)}</span>
      <span className="min-w-0 flex-1">
        <span className="block font-semibold">{person.name}</span>
        <span className={`${clamp ? 'line-clamp-1' : 'block'} ${MUTE}`}>{(clamp ? person.detail || person.description : person.description || person.detail) || 'No details yet'}</span>
      </span>
    </li>
  );
};

export const ModuleBody: React.FC<BodyProps> = (props) => {
  const { type, size, style } = props.module;
  if (type === 'continue') return <Continue {...props} />;
  const Body = (style === 'bold' ? BOLD : CLASSIC)[type as Exclude<ModuleType, 'continue'>];
  // By width, not only by size: a small module alone in a row has room for the full design, and a medium one
  // squeezed next to the Customize panel does not. Classic's full design needs less room than Bold's. The full one comes first so a click on the module finds it.
  return (
    <>
      <div className={`hidden min-h-[12.75rem] min-w-0 flex-1 flex-col ${size === 's' && style === 'bold' ? '[@container(min-width:16rem)]:flex' : '[@container(min-width:13rem)]:flex'}`}><Body {...props} /></div>
      <div className={`flex min-w-0 flex-1 flex-col ${size === 's' && style === 'bold' ? '[@container(min-width:16rem)]:hidden' : '[@container(min-width:13rem)]:hidden'}`}><SmallBody {...props} /></div>
    </>
  );
};
