// The Classic modules, set like pages of a printed reading journal: book type, thin rules and dotted lines.
// CLASSIC has the full designs and CLASSIC_SMALL the ones for half a phone screen.
import React, { useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { BookCatalogEntry } from '../../cloud/types';
import { baseName } from '../../sync/folders';
import { addDays, formatDuration, shortDate, startOfDay } from '../stats/statsCalc';
import { closestToDone, dayWords, hourName, hourWords, seriesWindow, streakWords, timeParts, weekday, weekLetters } from './homeData';
import { ModuleType } from './layout';
import { AnotherQuote, Bar, BodyProps, Cover, CoverButton, Empty, FOCUS, HomeData, LINK, MUTE, percentText, Title, useQuote, useWidth } from './modules';

type Body = React.FC<BodyProps>;
type Bodies = Record<Exclude<ModuleType, 'continue'>, Body>;

// Spelled out, because modules.tsx loads this file before its own constants are ready.
const NOTE = 'font-serif italic text-[var(--m-mute)]';
const u = (n: number) => `calc(${n} * var(--u))`;

/** A title over a thin rule. `children` is the note on the right. */
const Top: React.FC<{ title: string; onOpen?: () => void; children?: React.ReactNode; small?: boolean }> = ({ title, onOpen, children, small }) => (
  <div className={`flex items-center justify-between gap-x-3 border-b border-[var(--m-rule)] font-serif ${small ? 'mb-1.5 min-h-[1.75rem] pb-1.5' : 'mb-2.5 min-h-[2.125rem] flex-wrap pb-2'}`}>
    <h3 className={`flex min-w-0 font-semibold ${small ? 'text-[14.5px]' : 'text-base'}`}><Title onOpen={onOpen}>{title}</Title></h3>
    {children != null && <div className={`shrink-0 text-[13px] ${MUTE}`}>{children}</div>}
  </div>
);

/** A line of a table of contents: a name, dots, and what goes with it. `whole` shortens the second part before the name. */
const Line: React.FC<{ name: string; children: React.ReactNode; onClick?: () => void; className?: string; whole?: boolean }> = ({ name, children, onClick, className = '', whole }) => {
  const inside = (
    <>
      <span className={`truncate ${whole ? 'max-w-[75%] shrink-0' : 'min-w-0'}`}>{name}</span>
      <span aria-hidden="true" className="mx-2 min-w-[0.875rem] flex-1 border-b-2 border-dotted border-[var(--m-rule)]" />
      <span className={`truncate italic ${whole ? 'min-w-0' : 'max-w-[60%] shrink-0'} ${MUTE}`}>{children}</span>
    </>
  );
  return (
    <li className={`font-serif ${className}`}>
      {onClick ? <button onClick={onClick} className={`flex w-full items-baseline rounded text-left hover:underline ${FOCUS}`}>{inside}</button> : <span className="flex items-baseline">{inside}</span>}
    </li>
  );
};

const Number: React.FC<{ value: number; children: React.ReactNode; size?: string }> = ({ value, children, size }) => (
  <p className="text-center font-serif">
    <span className={`block leading-[0.95] ${size ? '' : value > 99 ? 'text-6xl' : 'text-[4.75rem]'}`} style={size ? { fontSize: size } : undefined}>{value}</span>
    <span className={`mt-1 block italic ${MUTE} ${size ? 'text-[13px] leading-tight' : 'text-[15px]'}`}>{children}</span>
  </p>
);

const HourTicks: React.FC<{ hours: number[]; className: string }> = ({ hours, className }) => {
  const most = Math.max(...hours);
  const best = hours.indexOf(most);
  return (
    <div className={`flex items-end justify-between border-b border-[var(--m-ink)] ${className}`} role="img" aria-label={`Reading by hour of the day, highest around ${hourName(best)}`}>
      {hours.map((sec, h) => (
        <span
          key={h}
          title={`${hourName(h)}: ${formatDuration(sec)}`}
          className={h === best ? 'w-[18%] max-w-[5px] bg-[var(--m-accent-text)]' : 'w-[12%] max-w-[3px] bg-[var(--m-bars)]'}
          style={{ height: `${Math.max(3, (sec / most) * 100)}%` }}
        />
      ))}
    </div>
  );
};

/** The last weeks as a calendar with the days read filled in. The days before the last `few` only show on a wide screen. */
const Calendar: React.FC<{ data: HomeData; few?: number; size?: string }> = ({ data, few = 28, size }) => {
  const read = data.fiveWeeks.slice(-28);
  const today = startOfDay(data.today);
  return (
    <div role="img" aria-label={`Read on ${read.filter(Boolean).length} of the last 28 days`} className={`grid w-full grid-cols-7 justify-items-center font-serif ${size ? 'gap-y-1 text-[11px]' : 'mx-auto max-w-sm gap-y-0.5 text-[13px]'}`}>
      {weekLetters(data.today).map((l, i) => <span key={`l${i}`} className={`text-[11px] leading-4 ${MUTE}`}>{l}</span>)}
      {read.map((on, i) => (
        <span
          key={i}
          className={`aspect-square items-center justify-center rounded-full leading-none ${i < 28 - few ? 'hidden lg:flex' : 'flex'} ${size ? '' : 'w-[1.6rem]'} ${on ? 'bg-[var(--m-accent)] font-semibold text-[var(--m-on-accent)]' : MUTE} ${i === 27 ? 'outline outline-[1.5px] outline-offset-1 outline-[var(--m-accent-text)]' : ''}`}
          style={size ? { width: size } : undefined}
        >
          {addDays(today, i - 27).getDate()}
        </span>
      ))}
    </div>
  );
};

/** One row of covers with a note under each, as many as fit. */
const Covers: React.FC<{ books: BookCatalogEntry[]; data: HomeData; note: (b: BookCatalogEntry) => string }> = ({ books, data, note }) => {
  const [ref, width] = useWidth();
  const fits = Math.max(3, Math.floor((width + 14) / (84 + 14)));
  return (
    <div ref={ref} className="my-auto grid gap-3.5" style={{ gridTemplateColumns: `repeat(${fits}, minmax(0, 1fr))` }}>
      {books.slice(0, fits).map((b) => (
        <div key={b.id} className="mx-auto w-full max-w-[6.5rem] text-center">
          <CoverButton book={b} data={data} className="w-full" />
          <p className={`mt-1.5 truncate text-[13px] ${NOTE}`}>{note(b)}</p>
        </div>
      ))}
    </div>
  );
};

/** How far along a book is, in a word. */
function state(book: BookCatalogEntry, data: HomeData): string {
  if (data.finished.has(book.id)) return 'read';
  const now = data.current.find((c) => c.book.id === book.id);
  return now ? percentText(now.percent) : 'unread';
}

const goalsStart = { tab: 'stats', start: { tab: 'overview', unit: 'week', section: 'goals' } } as const;

const Today: Body = ({ data }) => {
  const goal = data.goals.daily_minutes;
  const open = () => data.onGo(goalsStart);
  return (
    <>
      <Top title="Today" onOpen={open}>
        {!goal ? <button className={LINK} onClick={open}>Set a goal</button> : data.todayMinutes >= goal ? 'Goal met' : null}
      </Top>
      <p className={`text-sm ${NOTE}`}>{weekday(data.today)}, {shortDate(data.today)}</p>
      <div className="my-auto py-1.5">
        <Number value={data.todayMinutes}>{goal ? `of ${goal} minutes` : data.todayMinutes === 1 ? 'minute read' : 'minutes read'}</Number>
        {goal && <Bar value={data.todayMinutes / goal} label="Daily reading goal" className="mx-auto mt-3 h-1.5 max-w-[12rem]" />}
      </div>
      <ul className="text-[14.5px]">
        {data.todayBooks.slice(0, goal ? 1 : 2).map((t) => <Line key={t.book.id} name={t.book.title} onClick={() => data.onOpen(t.book)}>{formatDuration(t.minutes * 60)}</Line>)}
      </ul>
    </>
  );
};

const Week: Body = ({ data }) => {
  const most = Math.max(1, ...data.week.map((d) => d.minutes));
  const total = data.week.reduce((n, d) => n + d.minutes, 0);
  return (
    <>
      <Top title="Your week" onOpen={() => data.onGo({ tab: 'stats', start: { tab: 'overview', unit: 'week' } })}>{total > 0 ? formatDuration(total * 60) : 'No reading yet'}</Top>
      <ul className="my-auto space-y-[3px] font-serif text-[13.5px] leading-snug">
        {data.week.map((d, i) => (
          <li key={d.name} className="flex items-center gap-2">
            <span className="w-[5.25rem] shrink-0">{i === 6 ? 'Today' : weekday(addDays(startOfDay(data.today), i - 6))}</span>
            <span aria-hidden="true" className="min-w-0 flex-1"><span className="block h-[9px] bg-[var(--m-accent)]" style={{ width: `${(d.minutes / most) * 100}%` }} /></span>
            <span className="shrink-0 text-right font-semibold tabular-nums">{d.minutes || '–'}<span className="sr-only"> minutes</span></span>
          </li>
        ))}
      </ul>
    </>
  );
};

const Quote: Body = (props) => {
  const q = useQuote(props);
  if (!q.quote) {
    return (
      <>
        <Top title={q.title} onOpen={q.open} />
        <Empty>Passages you highlight in any book show up here, a new one each day.</Empty>
      </>
    );
  }
  const { text, title, detail } = q.quote;
  const size = text.length > 190 ? 'text-base' : text.length > 110 ? 'text-lg' : 'text-xl [@container(min-width:18rem)]:text-[1.4rem]';
  const from = <><i>{title}</i>, {detail}</>;
  return (
    <>
      <Top title={q.title} onOpen={q.own ? q.open : undefined}><AnotherQuote quote={q} /></Top>
      <div className="mx-auto my-auto max-w-[34rem] py-1 text-center font-serif">
        <blockquote className={`line-clamp-6 text-balance break-words leading-[1.45] ${size}`}>“{text}”</blockquote>
        <span aria-hidden="true" className="mx-auto mb-2.5 mt-3.5 block h-px w-11 bg-[var(--m-accent-text)]" />
        {q.open ? <button onClick={q.open} className={`line-clamp-2 text-sm ${MUTE} ${LINK}`}>{from}</button> : <p className={`line-clamp-2 text-sm ${MUTE}`}>{from}</p>}
      </div>
    </>
  );
};

const Series: Body = ({ data }) => {
  const open = () => data.onGo({ page: 'series' });
  const s = data.series[0];
  if (!s) {
    return (
      <>
        <Top title="Next in series" onOpen={open} />
        <Empty>When you read a book in a series, the next one you own waits here.</Empty>
      </>
    );
  }
  const all = data.allSeries.find((x) => x.name === s.name)?.books ?? [s.next];
  const others = seriesWindow(all, s.next.id, 5).filter((b) => b.id !== s.next.id);
  return (
    <>
      <Top title={s.name} onOpen={open} />
      <div className="my-auto grid grid-cols-1 gap-x-8 gap-y-3 [@container(min-width:32rem)]:grid-cols-2 [@container(min-width:32rem)]:items-center">
        <div className="flex items-center gap-3.5">
          <CoverButton book={s.next} data={data} className="w-[4.375rem] shrink-0 [@container(min-width:20rem)]:w-[5.5rem]" />
          <div className="min-w-0 font-serif">
            <p className={`text-sm italic ${MUTE}`}>Next, book {s.next.series_index}</p>
            <p className="line-clamp-3 break-words text-lg font-semibold leading-tight">{s.next.title}</p>
          </div>
        </div>
        <ul className="space-y-1 text-[14.5px]">
          {others.map((b, i) => (
            <Line key={b.id} name={`${b.series_index}. ${b.title}`} onClick={() => data.onOpen(b)} className={i > 1 ? 'hidden [@container(min-width:32rem)]:block' : ''}>{state(b, data)}</Line>
          ))}
        </ul>
      </div>
    </>
  );
};

const Added: Body = ({ data }) => (
  <>
    <Top title="Recently added" onOpen={() => data.onGo({ page: 'added' })}>{data.added.length} {data.added.length === 1 ? 'book' : 'books'}</Top>
    {data.added.length ? <Covers books={data.added} data={data} note={(b) => (b.added_at ? dayWords(new Date(b.added_at), data.today) : '')} /> : <Empty>New books show up here.</Empty>}
  </>
);

const Streak: Body = ({ data }) => (
  <>
    <Top title="Streak" onOpen={() => data.onGo({ tab: 'stats', start: { tab: 'calendar' } })}>
      {data.bestStreak > data.streak ? `Best ${data.bestStreak}` : data.streak > 1 ? 'Your best yet' : null}
    </Top>
    <div className="my-auto"><Calendar data={data} /></div>
    <p className={`pt-2 text-sm ${NOTE}`}>{streakWords(data.streak)}</p>
  </>
);

const Year: Body = ({ data }) => {
  const books = data.finishedThisYear;
  const goal = data.goals.yearly_books;
  const side = goal ? (books.length >= goal ? 'Goal met' : `${goal - books.length} to go`) : (
    <button className={LINK} onClick={() => data.onGo({ tab: 'stats', start: { tab: 'overview', unit: 'year', section: 'goals' } })}>Set a goal</button>
  );
  return (
    <>
      <Top title={`Books in ${data.today.getFullYear()}`} onOpen={() => data.onGo({ page: 'year' })}>{side}</Top>
      <div className="my-auto flex items-center gap-5">
        <div className={`mx-auto shrink-0 ${books.length ? '[@container(min-width:16.5rem)]:mx-0' : ''}`}><Number value={books.length}>{goal ? `of ${goal} finished` : 'finished'}</Number></div>
        {/* A library's date slip. */}
        {books.length > 0 && (
          <div className="hidden min-w-0 flex-1 rounded-[3px] border border-[var(--m-rule)] bg-[var(--m-track)] px-3 py-2 font-serif text-[13px] [@container(min-width:16.5rem)]:block">
            <p className="border-b border-[var(--m-mute)] pb-1 text-center font-semibold">Date finished</p>
            <ul className="gap-x-6 [@container(min-width:44rem)]:columns-2">
              {books.slice(0, 8).map((b, i) => (
                <li key={b.id} className={`flex gap-2.5 border-b border-[var(--m-rule)] pb-[3px] pt-[5px] ${i > 3 ? 'hidden [@container(min-width:44rem)]:flex' : i === 3 ? 'border-transparent' : ''}`}>
                  <span className="w-[3.1rem] shrink-0 whitespace-nowrap font-semibold text-[var(--m-accent-text)]">{shortDate(data.finished.get(b.id)!)}</span>
                  <span className="truncate">{b.title}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
      {goal && <Bar value={books.length / goal} label="Yearly book goal" className="mt-2.5 h-1.5" />}
    </>
  );
};

const People: Body = ({ data }) => (
  <>
    <Top title="Who's who" onOpen={data.people.length ? () => data.onGo({ page: 'people' }) : undefined}>
      {data.people.length > 0 && `${data.people.length} ${data.people.length === 1 ? 'person' : 'people'}`}
    </Top>
    {data.people.length ? (
      <>
        <p className={`line-clamp-1 text-sm ${NOTE}`}>In {data.current[0]?.book.title}, so far</p>
        <ul className="my-auto grid grid-cols-1 gap-x-10 gap-y-2.5 pt-2 text-[15px] [@container(min-width:40rem)]:grid-cols-2">
          {data.people.slice(0, 10).map((p, i) => <Line key={p.name} whole name={p.name} className={i > 4 ? 'hidden [@container(min-width:40rem)]:block' : ''}>{p.detail}</Line>)}
        </ul>
      </>
    ) : (
      <Empty>Shows the people in the book you're reading, once the X-Ray plugin in KOReader has made its X-Ray and Nimbus has synced it.</Empty>
    )}
  </>
);

const EVENINGS = [30, 60, 120] as const;

const Tonight: Body = ({ data }) => {
  const [minutes, setMinutes] = useState<number>(60);
  const timed = data.current.filter((c) => c.secondsLeft != null).sort((a, b) => a.secondsLeft! - b.secondsLeft!);
  const fits = timed.filter((c) => c.secondsLeft! <= minutes * 60);
  const shown = (fits.length ? fits : timed).slice(0, 2);
  return (
    <>
      <Top title="Finish tonight" onOpen={() => data.onGo({ page: 'tonight' })}>
        <div className="-my-1.5 flex rounded-lg bg-[var(--m-track)] p-[3px] font-sans text-[var(--m-ink)]">
          {EVENINGS.map((m) => (
            <button key={m} onClick={() => setMinutes(m)} aria-pressed={minutes === m} className={`min-h-[30px] rounded-md px-2.5 text-[12.5px] font-semibold [@media(pointer:coarse)]:min-h-[38px] ${FOCUS} ${minutes === m ? 'bg-[var(--m-bg)] shadow-sm' : ''}`}>
              {m < 60 ? `${m} min` : `${m / 60} h`}
            </button>
          ))}
        </div>
      </Top>
      {shown.length === 0 ? (
        <Empty>Once Nimbus knows your pace in a book, it can tell which ones you could finish in an evening.</Empty>
      ) : (
        <div className="my-auto">
          {fits.length === 0 && <p className={`mb-2 text-sm ${NOTE}`}>Nothing that short. Your closest:</p>}
          <div className="divide-y divide-[var(--m-rule)]">
            {shown.map((c) => {
              const [value, unit] = timeParts(c.secondsLeft!);
              return (
                <button key={c.book.id} onClick={() => data.onOpen(c.book)} className={`flex w-full items-center gap-4 py-2.5 text-left font-serif first:pt-0 last:pb-0 ${FOCUS}`}>
                  <Cover book={c.book} data={data} className={`shrink-0 ${shown.length === 1 ? 'w-20' : 'w-[3.75rem]'}`} />
                  <span className="min-w-0 flex-1">
                    <span className="line-clamp-2 break-words text-[17px] font-semibold leading-tight">{c.book.title}</span>
                    <span className={`mt-0.5 block truncate text-sm italic ${MUTE}`}>{c.book.authors[0]}</span>
                  </span>
                  <span className="shrink-0 whitespace-nowrap text-right leading-tight">
                    <span className={`block text-[13px] italic ${MUTE}`}>about</span>
                    <span className="text-xl text-[var(--m-accent-text)]">{value} {unit}</span>
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </>
  );
};

const openHours = (data: HomeData) => () => data.onGo({ tab: 'stats', start: { tab: 'overview', unit: 'all', section: 'hours' } });

const Hours: Body = ({ data }) => {
  const most = Math.max(...data.hours);
  if (most === 0) return <><Top title="When you read" /><Empty>Shows the hours you read most, from the last 90 days.</Empty></>;
  return (
    <>
      <Top title="When you read" onOpen={openHours(data)} />
      <p className="text-balance font-serif text-xl leading-tight">Mostly around {hourWords(data.hours.indexOf(most))}</p>
      <div className="flex flex-1 flex-col justify-end pt-3">
        <HourTicks hours={data.hours} className="h-[5.25rem]" />
        <div className={`mt-1.5 flex justify-between text-xs ${NOTE}`}><span>midnight</span><span>noon</span><span>11 pm</span></div>
      </div>
    </>
  );
};

const Folder: Body = ({ module, data }) => {
  const books = module.folder ? data.folderBooks(module.folder) : [];
  return (
    <>
      <Top title={module.folder ? baseName(module.folder) : 'A folder'} onOpen={books.length ? () => data.onGo({ tab: 'library', folder: module.folder }) : undefined}>
        {books.length > 0 && `${books.length} ${books.length === 1 ? 'book' : 'books'}`}
      </Top>
      {books.length ? <Covers books={books} data={data} note={(b) => state(b, data)} /> : (
        <Empty>{module.folder ? 'This folder is empty or was renamed. Choose another one in Customize.' : 'Choose a folder in Customize.'}</Empty>
      )}
    </>
  );
};

export const CLASSIC: Bodies = {
  today: Today, week: Week, highlight: Quote, series: Series, added: Added, streak: Streak, year: Year, people: People, tonight: Tonight, hours: Hours, folder: Folder,
};

const SmallToday: Body = ({ data }) => {
  const goal = data.goals.daily_minutes;
  return (
    <>
      <Top small title="Today" onOpen={() => data.onGo(goalsStart)} />
      <div className="my-auto">
        <Number value={data.todayMinutes} size={u(data.todayMinutes > 99 ? 46 : 56)}>{goal ? `of ${goal} minutes` : data.todayMinutes === 1 ? 'minute read' : 'minutes read'}</Number>
        {goal && <Bar value={data.todayMinutes / goal} label="Daily reading goal" className="mt-2 h-1.5" />}
      </div>
    </>
  );
};

const SmallWeek: Body = ({ data }) => {
  const most = Math.max(1, ...data.week.map((d) => d.minutes));
  const total = data.week.reduce((n, d) => n + d.minutes, 0);
  return (
    <>
      <Top small title="Your week" onOpen={() => data.onGo({ tab: 'stats', start: { tab: 'overview', unit: 'week' } })} />
      <p className="whitespace-nowrap font-serif leading-tight" style={{ fontSize: u(17) }}>{formatDuration(total * 60)}</p>
      <div className="flex flex-1 items-end border-b border-[var(--m-ink)] pt-1.5" role="img" aria-label={`Minutes read: ${data.week.map((d) => `${d.name} ${d.minutes}`).join(', ')}`}>
        {data.week.map((d) => (
          <span key={d.name} className="flex h-full flex-1 items-end justify-center">
            <span className={d.minutes ? 'w-[60%] bg-[var(--m-accent)]' : 'h-0.5 w-0.5 bg-[var(--m-bars)]'} style={d.minutes ? { height: `${Math.max(4, (d.minutes / most) * 100)}%` } : undefined} />
          </span>
        ))}
      </div>
      <div aria-hidden="true" className={`mt-1 flex text-center font-serif text-[11px] leading-none ${MUTE}`}>{weekLetters(data.today).map((l, i) => <span key={i} className="flex-1">{l}</span>)}</div>
    </>
  );
};

const SmallQuote: Body = (props) => {
  const q = useQuote(props, true);
  if (!q.quote) return <><Top small title="Highlights" onOpen={q.open} /><Empty>Passages you mark show up here.</Empty></>;
  return (
    <>
      <h3 className="sr-only">{q.title}</h3>
      <blockquote className="my-auto line-clamp-5 text-balance break-words text-center font-serif leading-[1.4]" style={{ fontSize: `max(14.5px, ${u(14)})` }}>“{q.quote.text}”</blockquote>
      {/* A tap opens a highlight, and swaps a famous line for another. */}
      <button data-open onClick={q.own ? q.open : q.another} title={q.own ? undefined : 'Show another quote'} className={`mt-2 truncate border-t border-[var(--m-rule)] pt-2 text-center text-[13px] ${NOTE} ${FOCUS}`}>{q.quote.title}</button>
    </>
  );
};

const SmallSeries: Body = ({ data }) => {
  const open = () => data.onGo({ page: 'series' });
  const s = data.series[0];
  if (!s) return <><Top small title="Next in series" onOpen={open} /><Empty>The next book in a series you read waits here.</Empty></>;
  return (
    <>
      <Top small title="Next up" onOpen={open} />
      <div className="my-auto flex items-center gap-2.5">
        <div className="shrink-0" style={{ width: u(60) }}><CoverButton book={s.next} data={data} /></div>
        <div className="min-w-0 font-serif">
          <p className={`text-[12.5px] italic ${MUTE}`}>Book {s.next.series_index}</p>
          <p className="line-clamp-4 break-words text-[14px] font-semibold leading-[1.2]">{s.next.title}</p>
        </div>
      </div>
    </>
  );
};

const Pair: React.FC<{ books: BookCatalogEntry[]; data: HomeData }> = ({ books, data }) => (
  <div className="my-auto flex justify-around">
    {books.slice(0, 2).map((b) => <div key={b.id} style={{ width: u(60) }}><CoverButton book={b} data={data} /></div>)}
  </div>
);

const SmallAdded: Body = ({ data }) => (
  <>
    <Top small title="New" onOpen={() => data.onGo({ page: 'added' })}>{data.added.length || null}</Top>
    {data.added.length ? <Pair books={data.added} data={data} /> : <Empty>New books show up here.</Empty>}
  </>
);

const SmallStreak: Body = ({ data }) => (
  <>
    <Top small title="Streak" onOpen={() => data.onGo({ tab: 'stats', start: { tab: 'calendar' } })} />
    <Calendar data={data} few={14} size={u(17.5)} />
    <p className={`mt-auto truncate pt-1 text-[13px] ${NOTE}`}>{streakWords(data.streak)}</p>
  </>
);

const SmallYear: Body = ({ data }) => {
  const count = data.finishedThisYear.length;
  const goal = data.goals.yearly_books;
  return (
    <>
      <Top small title={String(data.today.getFullYear())} onOpen={() => data.onGo({ page: 'year' })} />
      <div className="my-auto">
        <Number value={count} size={u(count > 99 ? 46 : 56)}>{goal ? `of ${goal} books` : count === 1 ? 'book finished' : 'books finished'}</Number>
        {goal && <Bar value={count / goal} label="Yearly book goal" className="mt-2 h-1.5" />}
      </div>
    </>
  );
};

const NAMES = 4;

const SmallPeople: Body = ({ data }) => {
  const [page, setPage] = useState(0);
  const { people } = data;
  if (!people.length) return <><Top small title="Who's who" /><Empty>Needs an X-Ray of the book you're reading.</Empty></>;
  const from = (page % Math.ceil(people.length / NAMES)) * NAMES;
  return (
    <>
      <Top small title="Who's who" onOpen={() => data.onGo({ page: 'people' })} />
      <ul className="space-y-1 font-serif text-[14px] leading-tight">
        {people.slice(from, from + NAMES).map((p) => <li key={p.name} className="truncate">{p.name}</li>)}
      </ul>
      {people.length > NAMES && (
        <button onClick={() => setPage(page + 1)} aria-label="Show more people" className={`-mx-[var(--p)] -mb-[var(--p)] mt-auto flex min-h-[2.5rem] items-center justify-center gap-1 text-[13px] ${NOTE} ${FOCUS}`}>
          {from + 1}–{Math.min(from + NAMES, people.length)} of {people.length} <ChevronDown className="h-4 w-4" />
        </button>
      )}
    </>
  );
};

const SmallTonight: Body = ({ data }) => {
  const { first } = closestToDone(data.current);
  const top = <Top small title="Tonight" onOpen={() => data.onGo({ page: 'tonight' })} />;
  if (!first) return <>{top}<Empty>Shows a book you could finish, once Nimbus knows your pace.</Empty></>;
  const [value, unit] = timeParts(first.secondsLeft!);
  return (
    <>
      {top}
      <div className="my-auto flex items-center gap-2.5">
        <div className="shrink-0" style={{ width: u(60) }}><CoverButton book={first.book} data={data} /></div>
        <p className="min-w-0 font-serif">
          <span className="block leading-none text-[var(--m-accent-text)]" style={{ fontSize: u(value.length > 2 ? 18 : 32) }}>{value}</span>
          <span className={`mt-1 block text-[13px] italic leading-tight ${MUTE}`}>{unit} left</span>
        </p>
      </div>
    </>
  );
};

const SmallHours: Body = ({ data }) => {
  const most = Math.max(...data.hours);
  if (most === 0) return <><Top small title="When you read" /><Empty>Your best hours show up here.</Empty></>;
  return (
    <>
      <Top small title="You read" onOpen={openHours(data)} />
      <p className="whitespace-nowrap font-serif leading-tight" style={{ fontSize: u(17) }}>around {hourName(data.hours.indexOf(most))}</p>
      <HourTicks hours={data.hours} className="mt-1.5 flex-1" />
      <div aria-hidden="true" className={`mt-1 flex justify-between text-[11px] leading-none ${NOTE}`}><span>12 am</span><span>noon</span><span>11 pm</span></div>
    </>
  );
};

const SmallFolder: Body = ({ module, data }) => {
  const books = module.folder ? data.folderBooks(module.folder) : [];
  const name = module.folder ? baseName(module.folder) : 'A folder';
  if (!books.length) return <><Top small title={name} /><Empty>{module.folder ? 'This folder is empty.' : 'Choose a folder in Customize.'}</Empty></>;
  return (
    <>
      <Top small title={name} onOpen={() => data.onGo({ tab: 'library', folder: module.folder })}>{books.length}</Top>
      <Pair books={books} data={data} />
    </>
  );
};

export const CLASSIC_SMALL: Bodies = {
  today: SmallToday, week: SmallWeek, highlight: SmallQuote, series: SmallSeries, added: SmallAdded, streak: SmallStreak,
  year: SmallYear, people: SmallPeople, tonight: SmallTonight, hours: SmallHours, folder: SmallFolder,
};
