import React, { useEffect, useRef } from 'react';
import { ArrowLeft, BookOpen, Check } from 'lucide-react';
import { BookCatalogEntry } from '../../cloud/types';
import { deviceName, shortDate } from '../stats/statsCalc';
import { timeAgo } from './homeData';
import { Bar, Cover, HomeData, percentText, Person, roughTime } from './modules';

/** Modules with a page of their own. The others open Stats, Highlights or a library folder. */
export type HomePage = 'continue' | 'series' | 'added' | 'year' | 'people' | 'tonight';

const TITLES: Record<HomePage, string> = {
  continue: 'Reading now',
  series: 'Your series',
  added: 'Recently added',
  year: 'Finished books',
  people: "Who's who",
  tonight: 'Time to finish',
};

const MUTED = 'text-slate-600 dark:text-slate-400';
const CARD = 'rounded-2xl bg-white dark:bg-slate-900';
const FOCUS = 'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500';

export const ModulePage: React.FC<{ page: HomePage; data: HomeData; onBack: () => void }> = ({ page, data, onBack }) => {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    window.scrollTo(0, 0);
    heading.current?.focus({ preventScroll: true });
  }, [page]);
  const Body = BODIES[page];
  return (
    // home-classic gives the shared pieces, such as progress bars, their colors.
    <div className="home-classic">
      <div className="mb-5 flex items-center gap-1.5">
        <button onClick={onBack} aria-label="Back to Home" className={`-ml-2.5 flex h-11 w-11 shrink-0 items-center justify-center rounded-xl hover:bg-slate-200/70 dark:hover:bg-slate-800 ${FOCUS}`}>
          <ArrowLeft className="h-5 w-5" />
        </button>
        <h2 ref={heading} tabIndex={-1} className="text-2xl font-semibold tracking-tight outline-none">{TITLES[page]}</h2>
      </div>
      <Body data={data} />
    </div>
  );
};

const None: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <p className={`${CARD} px-6 py-12 text-center text-sm ${MUTED}`}>{children}</p>
);

const Grid: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <div className="grid grid-cols-3 gap-x-4 gap-y-6 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-7">{children}</div>
);

const Tile: React.FC<{ book: BookCatalogEntry; data: HomeData; note?: string; done?: boolean }> = ({ book, data, note, done }) => (
  <button onClick={() => data.onOpen(book)} aria-label={`Open ${book.title}${done ? ', finished' : ''}`} className={`min-w-0 self-start rounded-md text-left ${FOCUS}`}>
    <span className="relative block">
      <Cover book={book} data={data} />
      {done && (
        <span className="absolute right-1.5 top-1.5 flex h-6 w-6 items-center justify-center rounded-full bg-emerald-600 text-white shadow">
          <Check className="h-4 w-4" strokeWidth={3} />
        </span>
      )}
    </span>
    <span className="mt-2 line-clamp-2 break-words text-sm font-semibold leading-snug">{book.title}</span>
    {note && <span className={`mt-0.5 block text-[13px] ${MUTED}`}>{note}</span>}
  </button>
);

interface BodyProps {
  data: HomeData;
}

const Reading: React.FC<BodyProps> = ({ data }) =>
  data.current.length === 0 ? (
    <None>Nothing open right now. Books you start show up here.</None>
  ) : (
    <ul className="grid gap-4 lg:grid-cols-2">
      {data.current.map((c, i) => (
        <li key={c.book.id} className={`${CARD} flex gap-5 p-5`}>
          <Cover book={c.book} data={data} className="w-24 shrink-0 self-start sm:w-28" />
          <div className="flex min-w-0 flex-1 flex-col">
            <h3 className="line-clamp-2 break-words font-serif text-xl font-semibold leading-tight">{c.book.title}</h3>
            <p className={`mt-1 truncate text-sm ${MUTED}`}>{c.book.authors.join(', ')}</p>
            {c.chapter && <p className={`mt-1 truncate text-sm ${MUTED}`}>{c.chapter}</p>}
            <Bar value={c.percent} label={`Progress in ${c.book.title}`} className="mt-4 h-2" />
            <p className={`mt-2 text-sm ${MUTED}`}>
              {percentText(c.percent)}
              {c.secondsLeft != null && ` · about ${roughTime(c.secondsLeft)} left`}
            </p>
            <p className={`mb-4 text-sm ${MUTED}`}>
              {timeAgo(c.lastRead, data.today)}
              {c.deviceId && ` on ${deviceName(c.deviceId)}`}
            </p>
            <div className="mt-auto flex flex-wrap gap-2">
              <button onClick={() => data.onOpen(c.book)} className={`inline-flex h-11 items-center gap-2 rounded-xl bg-emerald-600 px-4 text-sm font-semibold text-white hover:bg-emerald-500 dark:bg-emerald-500 dark:text-slate-950 ${FOCUS}`}>
                <BookOpen className="h-4 w-4" /> Continue
              </button>
              {i === 0 && data.people.length > 0 && (
                <button onClick={() => data.onGo({ page: 'people' })} className={`h-11 rounded-xl bg-slate-100 px-4 text-sm font-semibold dark:bg-slate-800 ${FOCUS}`}>
                  Who's who
                </button>
              )}
            </div>
          </div>
        </li>
      ))}
    </ul>
  );

const SeriesList: React.FC<BodyProps> = ({ data }) =>
  data.allSeries.length === 0 ? (
    <None>Books that belong to a series are grouped here.</None>
  ) : (
    <div className="space-y-9">
      {data.allSeries.map((s) => (
        <section key={s.name} aria-label={s.name}>
          <h3 className="text-lg font-semibold">{s.name}</h3>
          <p className={`mb-4 text-sm ${MUTED}`}>{s.books.filter((b) => data.finished.has(b.id)).length} of {s.books.length} read</p>
          <Grid>
            {s.books.map((b) => {
              const now = data.current.find((c) => c.book.id === b.id);
              return <Tile key={b.id} book={b} data={data} done={data.finished.has(b.id)} note={`Book ${b.series_index}${now ? ` · ${percentText(now.percent)}` : ''}`} />;
            })}
          </Grid>
        </section>
      ))}
    </div>
  );

const AddedList: React.FC<BodyProps> = ({ data }) => (
  <Grid>
    {data.added.map((b) => {
      const at = new Date(b.added_at || '');
      return <Tile key={b.id} book={b} data={data} done={data.finished.has(b.id)} note={Number.isNaN(at.getTime()) ? undefined : shortDate(at)} />;
    })}
  </Grid>
);

const Finished: React.FC<BodyProps> = ({ data }) => {
  const years = new Map<number, BookCatalogEntry[]>();
  for (const b of [...data.added].sort((a, b) => (data.finished.get(b.id)?.getTime() || 0) - (data.finished.get(a.id)?.getTime() || 0))) {
    const year = data.finished.get(b.id)?.getFullYear();
    if (year) years.set(year, [...(years.get(year) || []), b]);
  }
  if (years.size === 0) return <None>Books you finish are kept here, year by year.</None>;
  const goal = data.goals.yearly_books;
  return (
    <div className="space-y-9">
      {[...years].map(([year, books]) => (
        <section key={year} aria-label={String(year)}>
          <h3 className="text-lg font-semibold">{year}</h3>
          <p className={`mb-4 text-sm ${MUTED}`}>
            {books.length} {books.length === 1 ? 'book' : 'books'}
            {goal && year === data.today.getFullYear() ? ` of your goal of ${goal}` : ''}
          </p>
          <Grid>{books.map((b) => <Tile key={b.id} book={b} data={data} note={shortDate(data.finished.get(b.id)!)} />)}</Grid>
        </section>
      ))}
    </div>
  );
};

const PeopleList: React.FC<BodyProps> = ({ data }) =>
  data.people.length === 0 ? (
    <None>No X-Ray people for the book you're reading.</None>
  ) : (
    <>
      <p className={`-mt-3 mb-5 text-sm ${MUTED}`}>{data.current[0]?.book.title}, up to where you've read</p>
      <ul className={`${CARD} grid gap-x-10 gap-y-6 p-5 lg:grid-cols-2 lg:p-7`}>
        {data.people.map((p) => <Person key={p.name} person={p} />)}
      </ul>
    </>
  );

const Closest: React.FC<BodyProps> = ({ data }) => {
  const timed = data.current.filter((c) => c.secondsLeft != null).sort((a, b) => a.secondsLeft! - b.secondsLeft!);
  const unknown = data.current.length - timed.length;
  if (timed.length === 0) return <None>Once Nimbus knows your pace in a book, it is listed here with the time left.</None>;
  return (
    <>
      <ul className="space-y-3">
        {timed.map((c) => (
          <li key={c.book.id}>
            <button onClick={() => data.onOpen(c.book)} className={`${CARD} flex w-full items-center gap-4 p-4 text-left ${FOCUS}`}>
              <Cover book={c.book} data={data} className="w-12 shrink-0" />
              <span className="min-w-0 flex-1">
                <span className="line-clamp-2 font-semibold leading-snug">{c.book.title}</span>
                <span className={`mb-2 mt-0.5 block text-sm ${MUTED}`}>About {roughTime(c.secondsLeft!)} to the end · {percentText(c.percent)}</span>
                <Bar value={c.percent} label={`Progress in ${c.book.title}`} />
              </span>
            </button>
          </li>
        ))}
      </ul>
      {unknown > 0 && <p className={`mt-4 text-sm ${MUTED}`}>{unknown} more in progress, without enough reading yet to estimate.</p>}
    </>
  );
};

const BODIES: Record<HomePage, React.FC<BodyProps>> = {
  continue: Reading,
  series: SeriesList,
  added: AddedList,
  year: Finished,
  people: PeopleList,
  tonight: Closest,
};
