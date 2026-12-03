import React, { useMemo, useState } from 'react';
import { BookCatalogEntry, ReadingSession } from '../../cloud/types';
import { Card, MUTED, Row, Stepper } from './parts';
import {
  dayKey,
  deviceName,
  eachDay,
  firstReadingDay,
  formatDuration,
  getPeriod,
  indexByDay,
  longDate,
  periodTitle,
  sessionDate,
  startOfDay,
  totals,
  WEEKDAYS,
  weekdayIndex,
} from './statsCalc';

interface Props {
  sessions: ReadingSession[];
  books: BookCatalogEntry[];
  coverUrls: Record<string, string>;
}

export const CalendarTab: React.FC<Props> = ({ sessions, books, coverUrls }) => {
  const [offset, setOffset] = useState(0);
  const [selected, setSelected] = useState(() => dayKey(new Date()));
  const today = startOfDay(new Date());
  const days = useMemo(() => indexByDay(sessions), [sessions]);
  const titles = useMemo(() => new Map(books.map((b) => [b.id, b.title])), [books]);

  const first = firstReadingDay(days, today);
  const month = getPeriod('month', offset, today, first);
  const dates = eachDay(month.start, month.end);
  const sum = totals(days, dates);

  const move = (next: number) => {
    setOffset(next);
    // Land on the newest day with reading in the month being shown.
    const target = getPeriod('month', next, today, first);
    const shown = eachDay(target.start, target.end);
    const read = shown.filter((d) => days.has(dayKey(d)));
    setSelected(dayKey(read[read.length - 1] || shown[0]));
  };

  const selectedDate = dates.find((d) => dayKey(d) === selected);
  const daySessions = sessions
    .filter((s) => dayKey(sessionDate(s)) === selected)
    .sort((a, b) => a.start_time - b.start_time);

  return (
    <div className="space-y-4">
      <div className="flex justify-center">
        <Stepper
          title={periodTitle(month, offset)}
          detail={`${formatDuration(sum.seconds)} · ${sum.readDays} ${sum.readDays === 1 ? 'day' : 'days'} read`}
          noun="month"
          onBack={() => move(offset + 1)}
          onForward={() => move(Math.max(0, offset - 1))}
          canBack={month.start > first}
          canForward={offset > 0}
        />
      </div>

      <div>
        <div className={`mb-1 grid grid-cols-7 gap-1 text-xs sm:gap-1.5 ${MUTED}`}>
          {WEEKDAYS.map((d) => (
            <span key={d}>{d}</span>
          ))}
        </div>
        <div className="grid grid-cols-7 gap-1 sm:gap-1.5">
          {Array.from({ length: weekdayIndex(month.start) }, (_, i) => (
            <div key={`pad-${i}`} />
          ))}
          {dates.map((date) => {
            const key = dayKey(date);
            const day = days.get(key);
            const topBook = day && Array.from(day.byBook).sort((a, b) => b[1] - a[1])[0][0];
            const cover = topBook ? coverUrls[topBook] : undefined;
            const title = topBook ? titles.get(topBook) || 'Removed book' : '';
            const time = day ? formatDuration(day.seconds) : '';
            return (
              <button
                key={key}
                onClick={() => setSelected(key)}
                disabled={date > today}
                aria-pressed={key === selected}
                aria-label={`${longDate(date)}: ${day ? `${time}, ${title}` : 'no reading'}`}
                title={title}
                className={`flex h-24 min-w-0 flex-col overflow-hidden rounded-lg border p-1.5 text-left text-xs transition disabled:opacity-35 sm:h-28 ${
                  key === selected
                    ? 'border-emerald-500 ring-1 ring-emerald-500'
                    : 'border-slate-200 dark:border-slate-800'
                } ${day ? 'bg-white dark:bg-slate-900/70' : ''}`}
              >
                <span className={MUTED}>{date.getDate()}</span>
                <span className="my-1 flex min-h-0 flex-1 justify-center overflow-hidden">
                  {cover ? (
                    <img src={cover} alt="" className="h-full max-w-full rounded-sm object-cover" />
                  ) : (
                    <span className="hidden w-full overflow-hidden break-words sm:block">{title}</span>
                  )}
                </span>
                {day && (
                  <span className="truncate font-semibold">
                    <span className="hidden sm:inline">{time}</span>
                    {/* Phone cells are too narrow for the long form. */}
                    <span className="sm:hidden">
                      {day.seconds < 3600 ? `${Math.round(day.seconds / 60)}m` : `${(day.seconds / 3600).toFixed(1)}h`}
                    </span>
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>

      <Card title={selectedDate ? longDate(selectedDate) : 'Pick a day'}>
        {daySessions.length === 0 && <p className={`text-sm ${MUTED}`}>No reading recorded on this day.</p>}
        {daySessions.map((s) => (
          <Row
            key={`${s.device_id}-${s.book_id}-${s.start_time}`}
            label={`${sessionDate(s).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })} · ${titles.get(s.book_id) || 'Removed book'}`}
            value={`${formatDuration(s.duration_sec)} · ${deviceName(s.device_id || 'Unknown device')}`}
          />
        ))}
      </Card>
    </div>
  );
};
