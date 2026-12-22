// Small modules where they are narrow: half a phone screen, or a quarter of a wide one. Two of them sit side
// by side on a phone. Drawn in units of --u, about 1px on a phone and 1.5px on a wide screen.
import React from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { baseName } from '../../sync/folders';
import { formatDuration } from '../stats/statsCalc';
import { titleWidth } from './BoldBanner';
import { aboutPerson, BLEED, Fan, HourDial, HUGE, PocketCovers, Spines, TINT, usePerson, WeekBars } from './boldModules';
import { closestToDone, hourName, seriesWindow, timeParts, weekLetters } from './homeData';
import { ModuleType } from './layout';
import { Bar, BodyProps, Cover, CoverButton, Empty, FOCUS, Goal, Head, initials, MUTE, Title, useQuote } from './modules';

const u = (n: number) => `calc(${n} * var(--u))`;
const UNIT = { '--u': 'min(var(--most-u), calc(100cqw / 137))' } as React.CSSProperties;

const hoursShort = (minutes: number) => formatDuration(minutes * 60).replace(/( h \d+) min$/, '$1');

const Today: React.FC<BodyProps> = ({ module, data }) => {
  const goal = data.goals.daily_minutes;
  const value = goal ? Math.min(1, data.todayMinutes / goal) : 0;
  const open = () => data.onGo({ tab: 'stats', start: { tab: 'overview', unit: 'week', section: 'goals' } });
  if (module.style === 'classic') {
    return (
      <>
        <Head title="Today" onOpen={open} />
        <div className="flex flex-1 items-end justify-center pt-1"><Goal data={data} style={{ width: u(104) }} /></div>
      </>
    );
  }
  return (
    <>
      <span aria-hidden="true" className={`absolute inset-x-0 bottom-0 ${TINT}`} style={{ height: `${value * 100}%` }} />
      <div className="relative"><Head title="Today" onOpen={open} /></div>
      <p className="relative mt-auto">
        <span className={`-ml-[0.04em] block ${HUGE}`} style={{ fontSize: u(data.todayMinutes > 99 ? 66 : 84) }}>{data.todayMinutes}</span>
        <span className="mt-2.5 block text-[13px] font-semibold leading-tight">{goal ? `of ${goal} minutes` : 'minutes'}</span>
      </p>
    </>
  );
};

const Week: React.FC<BodyProps> = ({ module, data }) => {
  const total = data.week.reduce((n, d) => n + d.minutes, 0);
  const most = Math.max(1, ...data.week.map((d) => d.minutes));
  const letters = weekLetters(data.today);
  const head = <Head title="Your week" onOpen={() => data.onGo({ tab: 'stats', start: { tab: 'overview', unit: 'week' } })} />;
  if (module.style === 'bold') {
    return (
      <>
        {head}
        <p className="mt-1 whitespace-nowrap font-bold leading-none tracking-[-0.03em]" style={{ fontSize: u(30) }}>{hoursShort(total)}</p>
        <div className={`relative mt-2.5 flex-1 ${BLEED}`}><WeekBars data={data} /></div>
      </>
    );
  }
  return (
    <>
      {head}
      <p className="mt-0.5 whitespace-nowrap font-semibold leading-tight tracking-tight" style={{ fontSize: u(20) }}>{hoursShort(total)}</p>
      <div className="mt-2 flex flex-1 items-stretch gap-1.5" role="img" aria-label={`Minutes read: ${data.week.map((d) => `${d.name} ${d.minutes}`).join(', ')}`}>
        {data.week.map((d, i) => (
          <div key={d.name} className="flex min-w-0 flex-1 flex-col">
            <div className="relative flex-1 border-b border-[var(--m-track)]">
              <div className="absolute inset-x-0 bottom-0 rounded-t-[3px] bg-[var(--m-accent)]" style={{ height: `${(d.minutes / most) * 100}%` }} />
            </div>
            <span className={`mt-1 text-center text-xs leading-none ${MUTE}`}>{letters[i]}</span>
          </div>
        ))}
      </div>
    </>
  );
};

const Highlight: React.FC<BodyProps> = (props) => {
  const { module, data } = props;
  const q = useQuote(props, true);
  if (!q.quote) {
    return (
      <>
        <Head title="Highlights" onOpen={q.open} />
        <Empty>Passages you mark show up here.</Empty>
      </>
    );
  }
  const { text, title, book } = q.quote;
  const bold = module.style === 'bold';
  return (
    <>
      {bold && <span aria-hidden="true" className="absolute right-1 top-4 select-none font-serif font-extrabold leading-[0.8] text-[var(--m-track)] opacity-70" style={{ fontSize: u(180) }}>”</span>}
      <h3 className="sr-only">{q.title}</h3>
      <blockquote
        className={`relative break-words font-serif ${bold ? '-mb-[0.2em] line-clamp-5 pb-[0.2em] font-bold leading-[1.2] tracking-[-0.01em]' : 'line-clamp-4 font-medium leading-[1.5]'}`}
        style={{ fontSize: `max(15px, ${u(bold ? (text.length > 110 ? 14 : 16.5) : 13.5)})` }}
      >
        {bold || !q.own ? text : <span className="rounded-sm bg-yellow-200 box-decoration-clone px-1 py-0.5 text-slate-900 dark:bg-yellow-700/45 dark:text-yellow-50">{text}</span>}
      </blockquote>
      {/* A tap opens a highlight, and swaps a famous line for another. */}
      <button data-open onClick={q.own ? q.open : q.another} title={q.own ? undefined : 'Show another quote'} className={`relative mt-auto flex items-center gap-2 rounded pt-2 text-left text-[13px] font-semibold ${FOCUS}`}>
        {!bold && book && <Cover book={book} data={data} className="w-5 shrink-0 !rounded-[2px]" />}
        <span className="min-w-0 truncate">{title}</span>
      </button>
    </>
  );
};

const Series: React.FC<BodyProps> = ({ module, data }) => {
  const s = data.series[0];
  const open = () => data.onGo({ page: 'series' });
  if (!s) {
    return (
      <>
        <Head title="Next in series" onOpen={open} />
        <Empty>The next book in a series you read waits here.</Empty>
      </>
    );
  }
  if (module.style === 'bold') {
    const number = String(s.next.series_index);
    return (
      <>
        <span aria-hidden="true" className="absolute aspect-square rounded-full bg-[var(--m-pop)]" style={{ width: u(150), right: u(-56), bottom: u(-26) }} />
        <div className="absolute rotate-[7deg]" style={{ width: u(86), right: u(8), bottom: u(-15) }}><CoverButton book={s.next} data={data} /></div>
        <div className="relative"><Head title="Next up" onOpen={open} /></div>
        <p className="relative mt-auto" style={{ width: u(54) }}>
          <span className="sr-only">Book </span>
          <span className="block font-bold leading-[0.9] tracking-[-0.04em]" style={{ fontSize: u(number.length > 2 ? 28 : 46) }}>{number}</span>
          <span className={`mt-1 line-clamp-2 break-words text-[13px] leading-tight ${MUTE}`}>{s.name}</span>
        </p>
      </>
    );
  }
  const shown = seriesWindow(data.allSeries.find((x) => x.name === s.name)?.books ?? [s.next], s.next.id, 3);
  return (
    <>
      <Head title={s.name} onOpen={open} />
      <div className="mt-auto flex items-center justify-center pt-1.5" style={{ gap: 0 }}>
        {shown.map((b, i) => {
          const next = b.id === s.next.id;
          return (
            <div key={b.id} className={next ? 'relative z-10' : 'opacity-55'} style={{ width: u(next ? 61 : 50), marginLeft: i ? u(-12) : 0 }}>
              <CoverButton book={b} data={data} />
            </div>
          );
        })}
      </div>
      <p className="mt-1.5 text-center text-[13px] font-semibold leading-tight">Next, book {s.next.series_index}</p>
    </>
  );
};

const Added: React.FC<BodyProps> = ({ module, data }) => {
  const head = <Head title="New" onOpen={() => data.onGo({ page: 'added' })}>{data.added.length || null}</Head>;
  if (!data.added.length) return <>{head}<Empty>New books show up here.</Empty></>;
  if (module.style === 'bold') {
    return (
      <>
        {head}
        <div className={`relative flex-1 ${BLEED}`}>
          <Fan books={data.added.slice(0, 3)} data={data} cover={u(84)} step={u(47)} left={u(-5)} drop={u(16)} />
        </div>
      </>
    );
  }
  return (
    <>
      {head}
      <div className="mt-auto flex justify-between pt-2">
        {data.added.slice(0, 2).map((b) => <div key={b.id} style={{ width: u(63) }}><CoverButton book={b} data={data} /></div>)}
      </div>
    </>
  );
};

const Streak: React.FC<BodyProps> = ({ module, data }) => {
  const head = <Head title="Streak" onOpen={() => data.onGo({ tab: 'stats', start: { tab: 'calendar' } })} />;
  const unit = data.streak === 1 ? 'day' : 'days';
  if (module.style === 'bold') {
    return (
      <>
        {head}
        <p className="my-auto py-1.5">
          <span className={`-ml-[0.04em] ${HUGE}`} style={{ fontSize: u(data.streak > 99 ? 64 : 80) }}>{data.streak}</span>
          <span className="sr-only"> {unit} in a row</span>
        </p>
        <div role="img" aria-label={`Read on ${data.fiveWeeks.slice(-7).filter(Boolean).length} of the last 7 days`} className="flex justify-between">
          {data.fiveWeeks.slice(-7).map((read, i) => (
            <span key={i} className={`aspect-square rounded-full ${read ? 'bg-[var(--m-ink)]' : i === 6 ? 'border-2 border-[var(--m-ink)]' : 'bg-[var(--m-track)]'}`} style={{ width: u(15) }} />
          ))}
        </div>
      </>
    );
  }
  const days = data.fiveWeeks.slice(-21);
  return (
    <>
      {head}
      <p className="my-auto flex items-baseline gap-1.5 py-1">
        <span className="font-semibold leading-none tracking-tight" style={{ fontSize: u(42) }}>{data.streak}</span>
        <span className={`text-sm ${MUTE}`}>{unit}</span>
      </p>
      <div role="img" aria-label={`Read on ${days.filter(Boolean).length} of the last 21 days`} className="grid grid-cols-7 justify-items-center" style={{ rowGap: u(6) }}>
        {days.map((read, i) => (
          <span key={i} className={`aspect-square rounded-full ${read ? 'bg-[var(--m-accent)]' : 'bg-[var(--m-track)]'}`} style={{ width: u(12) }} />
        ))}
      </div>
    </>
  );
};

const Year: React.FC<BodyProps> = ({ module, data }) => {
  const count = data.finishedThisYear.length;
  const goal = data.goals.yearly_books;
  const books = count === 1 ? 'book' : 'books';
  const head = <Head title={String(data.today.getFullYear())} onOpen={() => data.onGo({ page: 'year' })} />;
  if (module.style === 'bold') {
    return (
      <>
        {head}
        <p className="mt-2 flex items-end gap-2">
          <span className={HUGE} style={{ fontSize: u(count > 99 ? 40 : 54) }}>{count}</span>
          <span className="text-[13px] font-semibold leading-none">{goal ? `of ${goal}` : books}</span>
        </p>
        <div className={`relative mt-2.5 flex-1 ${BLEED}`}><Spines count={count} goal={goal ?? null} most={24} /></div>
      </>
    );
  }
  return (
    <>
      {head}
      <div className="my-auto py-1">
        <p className="font-semibold leading-none tracking-tight" style={{ fontSize: u(46) }}>{count}</p>
        <p className={`mt-1.5 text-[13px] ${MUTE}`}>{goal ? `of ${goal} books` : `${books} finished`}</p>
      </div>
      {goal && <Bar value={count / goal} label="Yearly book goal" className="h-2.5" />}
    </>
  );
};

const PersonCard: React.FC<{ data: BodyProps['data']; onOpen: () => void }> = ({ data, onOpen }) => {
  const { at, person, show } = usePerson(data);
  const count = data.people.length;
  const arrow = `flex h-full w-12 items-center justify-center ${FOCUS}`;
  return (
    <>
      <Head title="Who's who" onOpen={onOpen} />
      <div aria-live="polite" className="mb-1">
        <p className="truncate font-serif font-bold leading-[1.3] tracking-[-0.02em]" style={{ fontSize: u(Math.max(15, Math.min(22, 137 / (titleWidth(person.name, 1) * 0.6)))) }}>{person.name}</p>
        <p className="line-clamp-3 text-[12.5px] leading-[1.05rem] lg:line-clamp-4 lg:text-sm lg:leading-[1.2rem]">{aboutPerson(person)}</p>
      </div>
      {count > 1 && (
        <div className={`mt-auto flex h-11 shrink-0 items-center justify-between ${BLEED} ${TINT}`}>
          <button onClick={() => show(at - 1)} aria-label="Previous person" className={arrow}><ChevronLeft aria-hidden="true" className="h-5 w-5" /></button>
          <span className="text-[13px] font-semibold">{at + 1} of {count}</span>
          <button onClick={() => show(at + 1)} aria-label="Next person" className={arrow}><ChevronRight aria-hidden="true" className="h-5 w-5" /></button>
        </div>
      )}
    </>
  );
};

const People: React.FC<BodyProps> = ({ module, data }) => {
  const count = data.people.length;
  const open = () => data.onGo({ page: 'people' });
  if (!count) return <><Head title="Who's who" /><Empty>Needs an X-Ray of the book you're reading.</Empty></>;
  if (module.style === 'bold') return <PersonCard data={data} onOpen={open} />;
  return (
    <>
      <Head title="Who's who" onOpen={open} />
      <ul className="mt-auto" style={{ paddingTop: u(6) }}>
        {data.people.slice(0, 3).map((p, i) => (
          <li key={p.name} className="flex items-center gap-2 text-[13px] leading-tight" style={{ marginTop: i ? u(6) : 0 }}>
            <span aria-hidden="true" className="flex shrink-0 items-center justify-center rounded-full bg-[var(--m-track)] text-[11px] font-semibold" style={{ width: u(28), height: u(28) }}>{initials(p.name)}</span>
            <span className="min-w-0 truncate">{p.name}</span>
          </li>
        ))}
      </ul>
    </>
  );
};

const Tonight: React.FC<BodyProps> = ({ module, data }) => {
  const { first } = closestToDone(data.current);
  const head = <Head title="Tonight" onOpen={() => data.onGo({ page: 'tonight' })} />;
  if (!first) return <>{head}<Empty>Shows a book you could finish, once Nimbus knows your pace.</Empty></>;
  const [value, unit] = timeParts(first.secondsLeft!);
  const long = value.length > 2;
  if (module.style === 'bold') {
    return (
      <>
        <div className="absolute rotate-[7deg]" style={{ width: u(long ? 66 : 74), right: u(6), bottom: u(long ? 0 : -9) }}><CoverButton book={first.book} data={data} /></div>
        <div className="relative">{head}</div>
        <p className="relative mt-auto">
          <span className={`block whitespace-nowrap text-[var(--m-accent)] ${HUGE}`} style={{ fontSize: u(long ? 27 : 58) }}>{value}</span>
          <span className="mt-2 block text-[13px] font-semibold leading-tight">{unit} left</span>
        </p>
      </>
    );
  }
  return (
    <>
      {head}
      <div className="mt-auto flex items-end gap-2.5 pt-2">
        <div className="shrink-0" style={{ width: u(63) }}><CoverButton book={first.book} data={data} /></div>
        <p className="min-w-0">
          <span className="block font-semibold leading-none tracking-tight" style={{ fontSize: u(long ? 19 : 26) }}>{value}</span>
          <span className={`mt-1 block text-[13px] leading-tight ${MUTE}`}>{unit} left</span>
        </p>
      </div>
    </>
  );
};

const Hours: React.FC<BodyProps> = ({ module, data }) => {
  const most = Math.max(...data.hours);
  if (most === 0) return <><Head title="When you read" /><Empty>Your best hours show up here.</Empty></>;
  const best = data.hours.indexOf(most);
  const bold = module.style === 'bold';
  return (
    <>
      {bold && <HourDial hours={data.hours} className="absolute" style={{ width: u(124), right: u(-22), bottom: u(-36) }} />}
      <div className="relative"><Head title="You read at" onOpen={() => data.onGo({ tab: 'stats', start: { tab: 'overview', unit: 'all', section: 'hours' } })} /></div>
      <p className={`relative mt-1 whitespace-nowrap leading-none tracking-[-0.03em] ${bold ? 'font-bold' : 'font-semibold'}`} style={{ fontSize: u(bold ? 34 : 25) }}>{hourName(best)}</p>
      {!bold && (
        <div className="mt-3 flex flex-1 items-end gap-[2px]" role="img" aria-label={`Reading by hour of the day, highest around ${hourName(best)}`}>
          {data.hours.map((sec, h) => (
            <span key={h} className={`flex-1 rounded-t-[2px] bg-[var(--m-accent)] ${h === best ? '' : 'opacity-50'}`} style={{ height: `${Math.max(4, (sec / most) * 100)}%` }} />
          ))}
        </div>
      )}
    </>
  );
};

const Folder: React.FC<BodyProps> = ({ module, data }) => {
  const books = module.folder ? data.folderBooks(module.folder) : [];
  const name = module.folder ? baseName(module.folder) : 'A folder';
  if (!books.length) return <><Head title={name} /><Empty>{module.folder ? 'This folder is empty.' : 'Choose a folder in Customize.'}</Empty></>;
  const open = () => data.onGo({ tab: 'library', folder: module.folder });
  const count = <p className={`text-[13px] leading-tight ${MUTE}`}>{books.length} {books.length === 1 ? 'book' : 'books'}</p>;
  if (module.style === 'bold') {
    return (
      <>
        <div className="relative flex-1"><PocketCovers books={books.slice(0, 2)} data={data} cover={u(66)} /></div>
        <div className={`relative z-10 bg-[var(--m-bg)] px-[var(--p)] pb-3 pt-2 shadow-[0_-8px_16px_-8px_rgb(0_0_0/0.35)] ${BLEED}`}>
          <h3 className="flex font-serif text-[19px] font-bold leading-tight tracking-[-0.02em]"><Title onOpen={open}>{name}</Title></h3>
          {count}
        </div>
      </>
    );
  }
  return (
    <>
      <div className="flex" style={{ gap: u(7) }}>
        {books.slice(0, 3).map((b) => <div key={b.id} style={{ width: u(41) }}><CoverButton book={b} data={data} /></div>)}
      </div>
      <h3 className="mt-auto flex pt-2 text-[15px] font-semibold"><Title onOpen={open}>{name}</Title></h3>
      {count}
    </>
  );
};

const SMALL: Record<Exclude<ModuleType, 'continue'>, React.FC<BodyProps>> = {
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

export const SmallBody: React.FC<BodyProps> = (props) => {
  const Body = SMALL[props.module.type as Exclude<ModuleType, 'continue'>];
  return (
    <div className="flex min-h-[8.25rem] flex-1 flex-col [--most-u:1px] lg:min-h-[12.75rem] lg:[--most-u:1.5px]">
      {/* Custom properties are worked out where they are set, so --u needs an element inside. */}
      <div className="flex min-w-0 flex-1 flex-col" style={UNIT}><Body {...props} /></div>
    </div>
  );
};
