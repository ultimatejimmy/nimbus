import React, { useMemo, useState } from 'react';
import { Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { BookCatalogEntry, ProgressRecord, ReadingSession } from '../../cloud/types';
import { Card, CARD, CHART_TOOLTIP, MUTED, SELECTED } from './parts';
import { bookStats, deviceName, formatDuration, longDate, sessionDate, shortDate } from './statsCalc';

interface Props {
  sessions: ReadingSession[];
  books: BookCatalogEntry[];
  progressByBook: Record<string, ProgressRecord>;
}

const STATUS: Record<string, string> = {
  reading: 'Reading',
  finished: 'Finished',
  abandoned: 'Set aside',
  unread: 'Unread',
};

export const BooksTab: React.FC<Props> = ({ sessions, books, progressByBook }) => {
  const [picked, setPicked] = useState<string | null>(null);

  const list = useMemo(() => {
    const time = new Map<string, number>();
    const last = new Map<string, number>();
    for (const s of sessions) {
      time.set(s.book_id, (time.get(s.book_id) || 0) + (s.duration_sec || 0));
      last.set(s.book_id, Math.max(last.get(s.book_id) || 0, s.start_time));
    }
    return books
      .filter((b) => time.has(b.id) || (progressByBook[b.id] && progressByBook[b.id].status !== 'unread'))
      .map((book) => ({
        book,
        seconds: time.get(book.id) || 0,
        last: last.get(book.id) || progressByBook[book.id]?.updated_at || 0,
      }))
      .sort((a, b) => b.last - a.last);
  }, [sessions, books, progressByBook]);

  if (list.length === 0) {
    return <p className={`py-12 text-center text-sm ${MUTED}`}>No books with reading history yet.</p>;
  }

  const current = list.find((e) => e.book.id === picked) || list[0];
  const progress = progressByBook[current.book.id];
  const stats = bookStats(current.book.id, sessions, progress, new Date());
  const status = (id: string) => STATUS[progressByBook[id]?.status || 'unread'];

  const dates = stats.first && stats.last
    ? `First read ${longDate(stats.first)} · last read ${longDate(stats.last)}`
    : 'No reading sessions recorded for this book';
  const left = stats.secondsLeft !== null
    ? `About ${formatDuration(stats.secondsLeft)} left${stats.expectedFinish ? `, around ${(stats.expectedFinish.getFullYear() === new Date().getFullYear() ? shortDate : longDate)(stats.expectedFinish)} at your recent rate` : ''}`
    : '';

  const figures = [
    ['Time spent', formatDuration(stats.seconds)],
    ['Sessions', String(stats.sessions.length)],
    ['Pages per hour', stats.pagesPerHour === null ? '–' : String(stats.pagesPerHour)],
    ['Progress', `${Math.round(stats.percent * 100)}%`],
  ];

  return (
    <div className="flex flex-col items-start gap-4 lg:flex-row">
      <div className={`${CARD} max-h-[18rem] w-full overflow-y-auto p-2 lg:max-h-[44rem] lg:w-80 lg:shrink-0`}>
        {list.map(({ book, seconds }) => (
          <button
            key={book.id}
            onClick={() => setPicked(book.id)}
            aria-pressed={book.id === current.book.id}
            className={`flex w-full items-center justify-between gap-3 rounded-lg px-3 py-2.5 text-left ${
              book.id === current.book.id ? SELECTED : ''
            }`}
          >
            <span className="min-w-0">
              <span className="block truncate text-sm">{book.title}</span>
              <span className={`block truncate text-xs ${MUTED}`}>
                {book.authors?.join(', ') || 'Unknown author'} · {status(book.id)}
              </span>
            </span>
            <span className="shrink-0 text-xs">{formatDuration(seconds)}</span>
          </button>
        ))}
      </div>

      <div className="w-full min-w-0 flex-1 space-y-4">
        <div className={`${CARD} p-5`}>
          <h3 className="text-xl font-semibold">{current.book.title}</h3>
          <p className={`mt-1 text-sm ${MUTED}`}>{dates}</p>
          {left && <p className="mt-1 text-sm">{left}</p>}
          <div className="mt-4 grid grid-cols-2 gap-4 sm:grid-cols-4">
            {figures.map(([label, value]) => (
              <div key={label}>
                <p className={`text-xs ${MUTED}`}>{label}</p>
                <p className="text-xl font-bold">{value}</p>
              </div>
            ))}
          </div>
        </div>

        {stats.progress.length > 1 && (
          <Card title="Progress over time">
            <div className="h-56 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={stats.progress}>
                  <XAxis
                    dataKey="time"
                    type="number"
                    domain={['dataMin', 'dataMax']}
                    tickFormatter={(t) => shortDate(new Date(t))}
                    stroke="rgb(var(--slate-500))"
                    fontSize={12}
                    minTickGap={24}
                  />
                  <YAxis domain={[0, 100]} unit="%" stroke="rgb(var(--slate-500))" fontSize={12} width={44} />
                  <Tooltip
                    contentStyle={CHART_TOOLTIP}
                    itemStyle={{ color: 'rgb(var(--slate-100))' }}
                    labelFormatter={(t) => longDate(new Date(Number(t)))}
                    formatter={(v: number) => [`${v}%`, 'Reached']}
                  />
                  <Line type="stepAfter" dataKey="percent" stroke="rgb(var(--emerald-500))" strokeWidth={2} dot={{ r: 3 }} />
                </LineChart>
              </ResponsiveContainer>
            </div>
          </Card>
        )}

        {stats.sessions.length > 0 && (
          <Card title="Recent sessions">
            <div className="overflow-x-auto">
              <table className="w-full min-w-[26rem] text-left text-sm">
                <thead className={`text-xs ${MUTED}`}>
                  <tr>
                    <th className="py-2 font-medium">When</th>
                    <th className="font-medium">Length</th>
                    <th className="font-medium">Ended at</th>
                    <th className="font-medium">Device</th>
                  </tr>
                </thead>
                <tbody>
                  {stats.sessions
                    .slice(-10)
                    .reverse()
                    .map((s) => (
                      <tr key={`${s.device_id}-${s.start_time}`} className="border-t border-slate-100 dark:border-slate-800">
                        <td className="py-2">
                          {longDate(sessionDate(s))},{' '}
                          {sessionDate(s).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}
                        </td>
                        <td>{formatDuration(s.duration_sec)}</td>
                        <td>{s.end_percent == null ? '–' : `${Math.round(s.end_percent * 100)}%`}</td>
                        <td>{deviceName(s.device_id || 'Unknown device')}</td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
          </Card>
        )}
      </div>
    </div>
  );
};
