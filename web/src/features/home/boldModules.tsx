// The Bold style: one big picture or number for each module. Classic is in modules.tsx, and the narrow
// versions of both are in smallModules.tsx.
import React, { useState } from 'react';
import { baseName } from '../../sync/folders';
import type { StatsStart } from '../stats/StatsView';
import { formatDuration } from '../stats/statsCalc';
import { fitTitle } from './BoldBanner';
import { closestToDone, dailyIndex, hourName, timeParts, weekLetters } from './homeData';
import { ModuleType } from './layout';
import { AnotherQuote, BodyProps, CoverButton, Empty, FOCUS, Head, initials, LINK, MUTE, SOLID, Title, useQuote, useWidth } from './modules';
import { BookCatalogEntry } from '../../cloud/types';
import type { HomeData } from './modules';
import type { XRayEntry } from '../reader/xray';

/** Lets a picture at the bottom of a module run out to its edges. */
export const BLEED = '-mx-[var(--p)] -mb-[var(--p)]';
export const HUGE = 'font-bold leading-[0.8] tracking-[-0.05em]';
/** Between the module's color and its track color, for large areas behind text. */
export const TINT = 'bg-[color-mix(in_srgb,var(--m-track)_55%,var(--m-bg))]';
const SERIF = 'font-serif font-bold leading-[1.06] tracking-[-0.02em] -mb-[0.14em] pb-[0.14em] break-words';

/** The last seven days as bars that stand on the module's bottom edge. */
export const WeekBars: React.FC<{ data: HomeData; numbers?: boolean }> = ({ data, numbers }) => {
  const most = Math.max(1, ...data.week.map((d) => d.minutes));
  const letters = weekLetters(data.today);
  return (
    <div
      role="img"
      aria-label={`Minutes read: ${data.week.map((d) => `${d.name} ${d.minutes}`).join(', ')}`}
      className={`absolute inset-0 flex items-end ${numbers ? 'gap-1 pt-5' : 'gap-0.5'}`}
    >
      {data.week.map((d, i) => (
        <div key={d.name} title={`${d.name}: ${formatDuration(d.minutes * 60)}`} className="flex h-full min-w-0 flex-1 flex-col justify-end text-center text-xs font-semibold">
          {numbers && d.minutes > 0 && <span className="mb-1">{d.minutes}</span>}
          <div
            className={`flex shrink-0 items-end justify-center rounded-t-md pb-1.5 ${d.minutes ? 'text-[var(--m-bg)]' : ''} ${
              !d.minutes ? 'bg-[var(--m-track)]' : i === 6 ? 'bg-[var(--m-ink)]' : 'bg-[color-mix(in_srgb,var(--m-accent)_84%,var(--m-bg))]'
            }`}
            style={{ height: `calc(1.75rem + (100% - ${numbers ? '3rem' : '1.75rem'}) * ${d.minutes / most})` }}
          >
            {letters[i]}
          </div>
        </div>
      ))}
    </div>
  );
};

/** The hours of the day as a 24-hour clock, midnight at the top. */
export const HourDial: React.FC<{ hours: number[]; className?: string; style?: React.CSSProperties }> = ({ hours, className, style }) => {
  const most = Math.max(1, ...hours);
  const best = hours.indexOf(most);
  return (
    <svg viewBox="-100 -100 200 200" role="img" aria-label={`Reading by hour of the day, highest around ${hourName(best)}`} className={className} style={style}>
      {hours.map((sec, h) => (
        <line
          key={h}
          y1={-42}
          y2={-(46 + (sec / most) * 49)}
          transform={`rotate(${h * 15})`}
          stroke={h === best ? 'var(--m-ink)' : 'var(--m-accent)'}
          strokeOpacity={h === best ? 1 : 0.5}
          strokeWidth={8}
          strokeLinecap="round"
        />
      ))}
    </svg>
  );
};

/** One book spine for each book in the goal, filled in as they are finished. */
export const Spines: React.FC<{ count: number; goal: number | null; most: number }> = ({ count, goal, most }) => {
  const all = Math.max(goal || 0, count);
  // A goal too big to draw one by one is drawn in proportion.
  const drawn = Math.min(all, most);
  const filled = all > most ? Math.round((count / all) * most) : count;
  return (
    <div aria-hidden="true" className="absolute inset-x-2.5 inset-y-0 flex items-end gap-[3px]">
      {Array.from({ length: drawn }, (_, i) => (
        <span
          key={i}
          className={`flex-1 rounded-t-[3px] ${goal ? '' : 'max-w-[2.25rem]'} ${i < filled ? 'bg-[var(--m-ink)]' : 'bg-[var(--m-track)]'}`}
          style={{ height: `${70 + ((i * 37) % 30)}%` }}
        />
      ))}
    </div>
  );
};

/** Covers leaning on each other and running off the bottom edge, the first one in front. `cover` is a CSS width. */
export const Fan: React.FC<{ books: BookCatalogEntry[]; data: HomeData; cover: string; step: string; left: string; drop: string }> = ({ books, data, cover, step, left, drop }) => (
  <>
    {books.map((b, i) => (
      <div
        key={b.id}
        className="absolute"
        style={{
          width: cover,
          left: `calc(${left} + ${i} * ${step})`,
          bottom: `calc(-1 * ${drop} - ${i} * ${drop} * 0.16)`,
          zIndex: books.length - i,
          transform: `rotate(${books.length === 1 ? -4 : -6 + (i * 16) / (books.length - 1)}deg)`,
        }}
      >
        <CoverButton book={b} data={data} />
      </div>
    ))}
  </>
);

/** Covers standing in a pocket that carries the folder's name. */
export const PocketCovers: React.FC<{ books: BookCatalogEntry[]; data: HomeData; cover: string }> = ({ books, data, cover }) => (
  <div className="absolute inset-0 flex justify-evenly">
    {books.map((b, i) => (
      <div key={b.id} className="relative" style={{ width: cover }}>
        <div className="absolute inset-x-0" style={{ bottom: `calc(${cover} * -0.24)`, transform: `rotate(${books.length === 1 ? -3 : [-7, 1, 8][i === books.length - 1 ? 2 : i % 2]}deg)` }}>
          <CoverButton book={b} data={data} />
        </div>
      </div>
    ))}
  </div>
);

const stats = (data: HomeData, start: StatsStart) => () => data.onGo({ tab: 'stats', start });

const Today: React.FC<BodyProps> = ({ data }) => {
  const goal = data.goals.daily_minutes;
  const value = goal ? Math.min(1, data.todayMinutes / goal) : 0;
  const open = stats(data, { tab: 'overview', unit: 'week', section: 'goals' });
  return (
    <>
      <span aria-hidden="true" className={`absolute inset-x-0 bottom-0 ${TINT}`} style={{ height: `${value * 100}%` }} />
      <div className="relative">
        <Head title="Today" onOpen={open}>
          {!goal ? <button className={`${LINK} text-[13px]`} onClick={open}>Set a goal</button> : value >= 1 ? 'Goal met' : `${Math.floor(value * 100)}% of your goal`}
        </Head>
      </div>
      <p className="relative mt-auto flex items-end gap-3.5 pt-5">
        <span className={`-ml-1 ${HUGE} ${data.todayMinutes > 99 ? 'text-[6.5rem]' : 'text-[8.5rem]'}`}>{data.todayMinutes}</span>
        <span className="pb-1 font-semibold leading-tight">{goal ? <>of {goal}<br />minutes</> : 'minutes'}</span>
      </p>
    </>
  );
};

const Week: React.FC<BodyProps> = ({ data }) => {
  const total = data.week.reduce((n, d) => n + d.minutes, 0);
  return (
    <>
      <Head title="Your week" onOpen={stats(data, { tab: 'overview', unit: 'week' })} />
      <p className="mt-2 text-[min(3.25rem,15cqw)] font-bold leading-none tracking-[-0.04em]">{total ? formatDuration(total * 60) : 'No reading yet'}</p>
      <div className={`relative mt-2 min-h-[8.25rem] flex-1 ${BLEED}`}><WeekBars data={data} numbers /></div>
    </>
  );
};

const Highlight: React.FC<BodyProps> = (props) => {
  const q = useQuote(props);
  if (!q.quote) {
    return (
      <>
        <Head title={q.title} onOpen={q.open} />
        <Empty>Passages you highlight in any book show up here, a new one each day.</Empty>
      </>
    );
  }
  const { text, title, detail } = q.quote;
  const size = text.length > 190 ? 'text-lg' : text.length > 110 ? 'text-[1.4rem]' : 'text-[min(1.8rem,9cqw)] [@container(min-width:34rem)]:text-4xl';
  const from = <><span className="font-semibold">{title}</span>{' '}<span className={MUTE}>{detail}</span></>;
  return (
    <>
      <span aria-hidden="true" className="absolute right-3 top-10 select-none font-serif text-[20rem] font-extrabold leading-[0.8] text-[var(--m-track)] opacity-70">”</span>
      <div className="relative"><Head title={q.title} onOpen={q.own ? q.open : undefined}><AnotherQuote quote={q} /></Head></div>
      <blockquote className={`relative -mb-[0.2em] mt-3 line-clamp-6 break-words pb-[0.2em] font-serif font-bold leading-[1.18] tracking-[-0.015em] ${size}`}>{text}</blockquote>
      {q.open ? (
        <button onClick={q.open} className={`relative mt-auto block max-w-full truncate rounded-lg pt-4 text-left text-[13px] ${FOCUS}`}>{from}</button>
      ) : (
        <p className="relative mt-auto truncate pt-4 text-[13px]">{from}</p>
      )}
    </>
  );
};

const Series: React.FC<BodyProps> = ({ data }) => {
  const s = data.series[0];
  if (!s) {
    return (
      <>
        <Head title="Next in series" onOpen={() => data.onGo({ page: 'series' })} />
        <Empty>When you read a book in a series, the next one you own waits here.</Empty>
      </>
    );
  }
  return (
    <>
      <span aria-hidden="true" className="absolute -bottom-8 -right-[7.25rem] aspect-square w-[17rem] rounded-full bg-[var(--m-pop)]" />
      <div className="absolute -bottom-5 right-3 w-[min(9.5rem,46cqw)] rotate-[7deg]"><CoverButton book={s.next} data={data} /></div>
      <div className="relative flex w-[50cqw] flex-1 flex-col items-start [@container(min-width:34rem)]:w-[62cqw]">
        <h3 className="flex w-[62cqw] text-[15px] font-semibold"><Title onOpen={() => data.onGo({ page: 'series' })}>Next in {s.name}</Title></h3>
        <p
          className={`mt-3 line-clamp-4 max-w-full ${SERIF} [font-size:var(--narrow)] [@container(min-width:34rem)]:[font-size:var(--broad)]`}
          style={{ '--narrow': fitTitle(s.next.title, 50, 92, 30, 4), '--broad': fitTitle(s.next.title, 60, 92, 46, 2) } as React.CSSProperties}
        >
          {s.next.title}
        </p>
        <p className={`mb-3 mt-1.5 text-[13px] ${MUTE}`}>Book {s.next.series_index}</p>
        <button className={`${SOLID} mt-auto`} onClick={() => data.onOpen(s.next)}>Start</button>
      </div>
    </>
  );
};

const Added: React.FC<BodyProps> = ({ data }) => {
  const [ref, width] = useWidth();
  return (
    <>
      <Head title="Recently added" onOpen={() => data.onGo({ page: 'added' })}>{data.added.length} {data.added.length === 1 ? 'book' : 'books'}</Head>
      {data.added.length ? (
        <div ref={ref} className={`relative mt-3 min-h-[10rem] flex-1 ${BLEED}`}>
          <Fan books={data.added.slice(0, Math.max(3, Math.ceil((width - 30) / 88)))} data={data} cover="8.25rem" step="5.5rem" left="-0.25rem" drop="2.25rem" />
        </div>
      ) : <Empty>New books show up here.</Empty>}
    </>
  );
};

const Streak: React.FC<BodyProps> = ({ data }) => {
  const letters = weekLetters(data.today);
  const best = data.bestStreak > data.streak ? `Best ${data.bestStreak}` : data.streak > 1 ? 'Your best yet' : null;
  return (
    <>
      <Head title="Streak" onOpen={stats(data, { tab: 'calendar' })}>{best}</Head>
      <p className="my-auto flex items-end gap-3.5 py-4">
        <span className={`-ml-1 ${HUGE} ${data.streak > 99 ? 'text-[5.75rem]' : 'text-[7rem]'}`}>{data.streak}</span>
        <span className="pb-0.5 font-semibold leading-tight">{data.streak === 1 ? 'day' : 'days'}<br />in a row</span>
      </p>
      <div role="img" aria-label={`Read on ${data.fiveWeeks.slice(-7).filter(Boolean).length} of the last 7 days`} className="flex max-w-md justify-between">
        {data.fiveWeeks.slice(-7).map((read, i) => (
          <span
            key={i}
            className={`flex aspect-square w-[min(2.25rem,12cqw)] items-center justify-center rounded-full text-sm font-bold ${
              read ? 'bg-[var(--m-ink)] text-[var(--m-bg)]' : i === 6 ? 'border-[3px] border-[var(--m-ink)]' : 'bg-[var(--m-track)]'
            }`}
          >
            {letters[i]}
          </span>
        ))}
      </div>
    </>
  );
};

const Year: React.FC<BodyProps> = ({ data }) => {
  const count = data.finishedThisYear.length;
  const goal = data.goals.yearly_books;
  return (
    <>
      <Head title={`Books in ${data.today.getFullYear()}`} onOpen={() => data.onGo({ page: 'year' })}>
        {goal ? (count >= goal ? 'Goal met' : `${goal - count} to go`) : (
          <button className={LINK} onClick={stats(data, { tab: 'overview', unit: 'year', section: 'goals' })}>Set a goal</button>
        )}
      </Head>
      <p className="mt-4 flex items-end gap-3">
        <span className={`-ml-0.5 text-[5.25rem] ${HUGE}`}>{count}</span>
        <span className="font-semibold leading-tight">{goal ? <>of {goal}<br />books</> : count === 1 ? 'book' : 'books'}</span>
      </p>
      <div className={`relative mt-3 min-h-[5.5rem] flex-1 ${BLEED}`}><Spines count={count} goal={goal ?? null} most={40} /></div>
    </>
  );
};

const People: React.FC<BodyProps> = ({ data }) => {
  const count = data.people.length;
  if (!count) {
    return (
      <>
        <Head title="Who's who" />
        <Empty>Shows the people in the book you're reading, once the X-Ray plugin in KOReader has made its X-Ray and Nimbus has synced it.</Empty>
      </>
    );
  }
  return <PeopleCard data={data} />;
};

/** The person shown, someone else each day until the reader picks one. */
export function usePerson(data: HomeData) {
  const [picked, pick] = useState<string | null>(null);
  const found = data.people.findIndex((p) => p.name === picked);
  const at = found >= 0 ? found : personOfTheDay(data);
  const count = data.people.length;
  return { at, person: data.people[at], show: (i: number) => pick(data.people[(i + count) % count].name) };
}

export const aboutPerson = (person: XRayEntry) => person.description || person.detail || 'No details yet';

const PeopleCard: React.FC<{ data: HomeData }> = ({ data }) => {
  const { at, person, show } = usePerson(data);
  const [ref, width] = useWidth();
  const count = data.people.length;
  const open = () => data.onGo({ page: 'people' });
  const slots = Math.max(3, Math.floor((width + 8) / 52));
  const shown = count > slots ? slots - 1 : count;
  // Starts near today's person and then stays put, so the circles don't move under a finger.
  const start = Math.max(0, Math.min(personOfTheDay(data) - 1, count - shown));
  return (
    <>
      <Head title="Who's who" onOpen={open}>{person.description ? <span className="line-clamp-1 max-w-[48cqw]">{person.detail}</span> : null}</Head>
      <div aria-live="polite" className="mb-2.5 mt-2">
        <p className="truncate pb-1 font-serif font-bold leading-[1.15] tracking-[-0.02em]" style={{ fontSize: fitTitle(person.name, 100, 100, 34, 1) }}>{person.name}</p>
        <p className="mt-1 line-clamp-3 min-h-[3.9rem] text-[14.5px] leading-[1.3rem]">{aboutPerson(person)}</p>
      </div>
      <div className={`mt-auto px-[var(--p)] py-3 ${BLEED} ${TINT}`}>
        <div ref={ref} className="flex gap-2">
          {data.people.slice(start, start + shown).map((p, i) => (
            <button
              key={p.name}
              onClick={() => show(start + i)}
              aria-pressed={start + i === at}
              aria-label={p.name}
              title={p.name}
              className={`h-11 w-11 shrink-0 rounded-full font-serif text-base font-bold ${FOCUS} ${start + i === at ? 'bg-[var(--m-accent)] text-[var(--m-bg)]' : 'bg-[var(--m-bg)]'}`}
            >
              {initials(p.name)}
            </button>
          ))}
          {count > shown && <button onClick={open} aria-label={`See all ${count} people`} className={`h-11 w-11 shrink-0 rounded-full text-sm font-semibold ${FOCUS}`}>+{count - shown}</button>}
        </div>
      </div>
    </>
  );
};

/** Someone else each day, from the people the X-Ray lists first. */
export const personOfTheDay = (data: HomeData) => dailyIndex(Math.min(8, data.people.length), data.today);

const Tonight: React.FC<BodyProps> = ({ data }) => {
  const { first, more } = closestToDone(data.current);
  if (!first) {
    return (
      <>
        <Head title="Finish tonight" onOpen={() => data.onGo({ page: 'tonight' })} />
        <Empty>Once Nimbus knows your pace in a book, it can tell which ones you could finish in an evening.</Empty>
      </>
    );
  }
  const [value, unit] = timeParts(first.secondsLeft!);
  return (
    <>
      <span aria-hidden="true" className="absolute -bottom-8 -right-24 aspect-square w-[17rem] rounded-full bg-[var(--m-track)]" />
      <div className="absolute -bottom-3 right-3.5 w-[min(8.5rem,42cqw)] rotate-[7deg]"><CoverButton book={first.book} data={data} /></div>
      <div className="relative flex w-[54cqw] flex-1 flex-col items-start">
        <h3 className="flex text-[15px] font-semibold"><Title onOpen={() => data.onGo({ page: 'tonight' })}>{first.secondsLeft! > 2 * 3600 ? 'Closest to done' : 'Finish tonight'}</Title></h3>
        <p className="my-auto whitespace-nowrap pt-2 text-[var(--m-accent)]">
          <span className={`${HUGE} ${value.length > 2 ? 'text-[min(3.4rem,17cqw)]' : 'text-[5.25rem]'}`}>{value}</span>
          <span className="ml-1.5 text-[17px] font-bold">{unit}</span>
        </p>
        <p className="line-clamp-3 text-[15px] leading-snug">left in <strong className="font-semibold">{first.book.title}</strong></p>
        {more > 0 && <p className={`mt-2 text-[13px] ${MUTE}`}>{more} more under 2 hours</p>}
      </div>
    </>
  );
};

const Hours: React.FC<BodyProps> = ({ data }) => {
  const most = Math.max(...data.hours);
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
      <HourDial hours={data.hours} className="absolute -right-11 top-1/2 w-[15rem] -translate-y-1/2 [@container(min-width:34rem)]:right-6" />
      <div className="relative flex flex-1 flex-col items-start">
        <Head title="When you read" onOpen={stats(data, { tab: 'overview', unit: 'all', section: 'hours' })} />
        <p className="my-auto whitespace-nowrap text-[min(3.75rem,18cqw)] font-bold leading-none tracking-[-0.04em]">{hourName(data.hours.indexOf(most))}</p>
        <p className={`w-36 text-[13px] leading-snug ${MUTE}`}>Your best hour, over the last 90 days</p>
      </div>
    </>
  );
};

const Folder: React.FC<BodyProps> = ({ module, data }) => {
  const [ref, width] = useWidth();
  const books = module.folder ? data.folderBooks(module.folder) : [];
  const name = module.folder ? baseName(module.folder) : 'A folder';
  if (!books.length) {
    return (
      <>
        <Head title={name} />
        <Empty>{module.folder ? 'This folder is empty or was renamed. Choose another one in Customize.' : 'Choose a folder in Customize.'}</Empty>
      </>
    );
  }
  return (
    <>
      <div ref={ref} className="relative min-h-[7.75rem] flex-1"><PocketCovers books={books.slice(0, Math.max(2, Math.floor(width / 104)))} data={data} cover="6.25rem" /></div>
      <div className={`relative z-10 bg-[var(--m-bg)] px-[var(--p)] pb-[calc(var(--p)-0.375rem)] pt-3 shadow-[0_-10px_20px_-8px_rgb(0_0_0/0.35)] ${BLEED}`}>
        <h3 className="flex font-serif text-[1.75rem] font-bold leading-tight tracking-[-0.02em]"><Title onOpen={() => data.onGo({ tab: 'library', folder: module.folder })}>{name}</Title></h3>
        <p className={`text-[13px] ${MUTE}`}>{books.length} {books.length === 1 ? 'book' : 'books'}</p>
      </div>
    </>
  );
};

/** Every module except the banner, which is in BoldBanner.tsx. */
export const BOLD: Record<Exclude<ModuleType, 'continue'>, React.FC<BodyProps>> = {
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
