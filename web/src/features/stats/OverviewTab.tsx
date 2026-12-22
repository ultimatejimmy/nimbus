import React, { useEffect, useMemo, useState } from 'react';
import { Bar, BarChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { BookCatalogEntry, ProgressRecord, ReadingGoals, ReadingSession } from '../../cloud/types';
import { GoalsCard } from './GoalsCard';
import { BUTTON, Card, CARD, CHART_TOOLTIP, MUTED, Row, SELECTED, Stepper } from './parts';
import {
  buckets,
  comparePeriod,
  countBetween,
  dayKey,
  deviceName,
  deviceTotals,
  eachDay,
  finishDates,
  firstReadingDay,
  formatDuration,
  getPeriod,
  hourGrid,
  indexByDay,
  longDate,
  periodRange,
  PeriodUnit,
  periodTitle,
  shortDate,
  startOfDay,
  streaks,
  totals,
  WEEKDAYS,
} from './statsCalc';

interface Props {
  startUnit?: PeriodUnit;
  startSection?: 'goals' | 'hours';
  sessions: ReadingSession[];
  books: BookCatalogEntry[];
  progressByBook: Record<string, ProgressRecord>;
  goals: ReadingGoals;
  onSaveGoals: (next: ReadingGoals) => void;
}

const UNITS: [PeriodUnit, string][] = [
  ['week', 'Week'],
  ['month', 'Month'],
  ['year', 'Year'],
  ['all', 'All time'],
];

const HEAT = [
  'bg-slate-100 dark:bg-slate-800',
  'bg-emerald-200 dark:bg-emerald-900',
  'bg-emerald-400 dark:bg-emerald-700',
  'bg-emerald-600 dark:bg-emerald-500',
  'bg-emerald-800 dark:bg-emerald-300',
];

const hourLabel = (h: number) => `${h % 12 || 12} ${h < 12 ? 'am' : 'pm'}`;

export const OverviewTab: React.FC<Props> = ({ sessions, books, progressByBook, goals, onSaveGoals, startUnit, startSection }) => {
  const [unit, setUnit] = useState<PeriodUnit>(startUnit ?? 'month');
  const [offset, setOffset] = useState(0);
  useEffect(() => {
    if (startSection) document.getElementById(`stats-${startSection}`)?.scrollIntoView({ block: 'center' });
  }, []);
  const today = new Date();
  const todayId = dayKey(today);

  const days = useMemo(() => indexByDay(sessions), [sessions]);
  const finished = useMemo(() => finishDates(sessions, progressByBook), [sessions, progressByBook]);
  const habits = useMemo(() => streaks(days, new Date()), [days, todayId]);
  const titles = useMemo(() => new Map(books.map((b) => [b.id, b.title])), [books]);

  const first = firstReadingDay(days, today);
  const period = getPeriod(unit, offset, today, first);
  const title = periodTitle(period, offset);
  const lastDay = period.end < today ? period.end : startOfDay(today);
  const elapsed = eachDay(period.start < first ? first : period.start, lastDay);
  const sum = totals(days, elapsed);
  const finishedCount = countBetween(finished.values(), period.start, period.end);

  // Years can be long, so they are charted in hours.
  const inHours = unit === 'year' || unit === 'all';
  const chart = buckets(days, period).map((b) => ({
    label: b.label,
    name: b.name,
    value: inHours ? Math.round(b.seconds / 360) / 10 : Math.round(b.seconds / 60),
  }));

  const grid = hourGrid(sessions, period);
  const gridMax = Math.max(0, ...grid.flat());
  const heat = (sec: number) => (sec === 0 ? HEAT[0] : HEAT[Math.min(4, Math.ceil((sec / gridMax) * 4))]);
  const top = Array.from(sum.byBook, ([id, seconds]) => ({ id, seconds }))
    .sort((a, b) => b.seconds - a.seconds)
    .slice(0, 5);
  const devices = deviceTotals(sessions, period);
  const deviceSum = devices.reduce((n, d) => n + d.seconds, 0);

  const tiles = [
    {
      label: 'Reading time',
      value: formatDuration(sum.seconds),
      note: comparePeriod(days, unit, offset, today, first),
    },
    {
      label: 'Days read',
      value: `${sum.readDays} of ${elapsed.length}`,
      note: elapsed.length ? `${Math.round((sum.readDays / elapsed.length) * 100)}% of days` : '',
    },
    {
      label: 'Average per reading day',
      value: sum.readDays ? formatDuration(sum.seconds / sum.readDays) : '0 min',
      note:
        sum.seconds >= 60
          ? `${sum.pages} pages, about ${Math.round((sum.pages / sum.seconds) * 3600)} an hour`
          : `${sum.pages} pages`,
    },
    { label: 'Books finished', value: String(finishedCount), note: 'Finish dates are estimated' },
  ];

  const yearStart = new Date(today.getFullYear(), 0, 1);

  return (
    <div className="space-y-4">
      <div className={`${CARD} flex flex-wrap items-center justify-between gap-3 p-3`}>
        <div className="flex gap-1">
          {UNITS.map(([id, label]) => (
            <button
              key={id}
              onClick={() => {
                setUnit(id);
                setOffset(0);
              }}
              aria-pressed={unit === id}
              className={`${BUTTON} px-3 py-2 ${unit === id ? SELECTED : ''}`}
            >
              {label}
            </button>
          ))}
        </div>
        <Stepper
          title={title}
          detail={periodRange(period, today)}
          noun="period"
          onBack={() => setOffset((o) => o + 1)}
          onForward={() => setOffset((o) => Math.max(0, o - 1))}
          canBack={unit !== 'all' && period.start > first}
          canForward={offset > 0}
        />
        <button
          onClick={() => setOffset(0)}
          disabled={offset === 0}
          className={`${BUTTON} px-3 py-2`}
        >
          {unit === 'all' ? 'Everything' : `This ${unit}`}
        </button>
      </div>

      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        {tiles.map((t) => (
          <div key={t.label} className={`${CARD} p-4`}>
            <p className={`text-xs ${MUTED}`}>{t.label}</p>
            <p className="mt-2 text-2xl font-bold">{t.value}</p>
            <p className="mt-1 text-xs text-slate-600 dark:text-slate-300">{t.note}</p>
          </div>
        ))}
      </div>

      <Card title={`${inHours ? `Hours per ${unit === 'year' ? 'month' : 'year'}` : 'Minutes per day'} · ${title}`}>
        <div className="h-64 w-full">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={chart}>
              <XAxis dataKey="label" stroke="rgb(var(--slate-500))" fontSize={12} minTickGap={4} />
              <YAxis stroke="rgb(var(--slate-500))" fontSize={12} width={36} allowDecimals={false} />
              <Tooltip
                cursor={{ fill: 'rgb(var(--slate-500) / 0.15)' }}
                contentStyle={CHART_TOOLTIP}
                itemStyle={{ color: 'rgb(var(--slate-100))' }}
                labelFormatter={(_, items) => items?.[0]?.payload?.name || ''}
                formatter={(v: number) => [`${v} ${inHours ? 'h' : 'min'}`, 'Read']}
              />
              <Bar dataKey="value" fill="rgb(var(--emerald-500))" radius={[4, 4, 0, 0]} maxBarSize={56} />
            </BarChart>
          </ResponsiveContainer>
        </div>
      </Card>

      <div className="grid gap-4 md:grid-cols-2">
        <GoalsCard
          goals={goals}
          onSave={onSaveGoals}
          today={today}
          todaySeconds={days.get(todayId)?.seconds || 0}
          finishedThisYear={countBetween(finished.values(), yearStart, today)}
        />
        <Card title="Streaks and records" note="Across your whole history.">
          <Row
            label="Current streak"
            value={
              habits.current
                ? `${habits.current.length} ${habits.current.length === 1 ? 'day' : 'days'}, since ${shortDate(habits.current.start)}`
                : 'None right now'
            }
          />
          <Row
            label="Best streak"
            value={
              habits.best
                ? `${habits.best.length} ${habits.best.length === 1 ? 'day' : 'days'}, ${shortDate(habits.best.start)} to ${longDate(habits.best.end)}`
                : '–'
            }
          />
          <Row label="Weeks in a row" value={habits.weekStreak} />
          <Row
            label="Longest day"
            value={
              habits.longestDay
                ? `${formatDuration(habits.longestDay.seconds)}, ${longDate(habits.longestDay.date)}`
                : '–'
            }
          />
        </Card>
      </div>

      <Card id="stats-hours" title={`When you read · ${title}`}>
        <div className="overflow-x-auto">
          <div className="min-w-[36rem] space-y-[3px]">
            {grid.map((row, day) => (
              <div key={day} className="flex items-center gap-[3px]">
                <span className={`w-9 text-xs ${MUTED}`}>{WEEKDAYS[day]}</span>
                {row.map((sec, hour) => (
                  <div
                    key={hour}
                    title={`${WEEKDAYS[day]} ${hourLabel(hour)}: ${formatDuration(sec)}`}
                    className={`h-5 flex-1 rounded-[3px] ${heat(sec)}`}
                  />
                ))}
              </div>
            ))}
            <div className={`ml-[39px] flex justify-between text-[11px] ${MUTED}`}>
              <span>12 am</span>
              <span>6 am</span>
              <span>12 pm</span>
              <span>6 pm</span>
              <span>11 pm</span>
            </div>
          </div>
        </div>
        <div className={`mt-3 flex items-center gap-1 text-[11px] ${MUTED}`}>
          <span>Less</span>
          {HEAT.map((c) => (
            <span key={c} className={`h-3 w-3 rounded-[3px] ${c}`} />
          ))}
          <span>More</span>
        </div>
      </Card>

      <div className="grid gap-4 md:grid-cols-2">
        <Card title={`Most read · ${title}`}>
          {top.length === 0 && <p className={`text-sm ${MUTED}`}>No reading in this period.</p>}
          {top.map((b) => (
            <Row key={b.id} label={titles.get(b.id) || 'Removed book'} value={formatDuration(b.seconds)} />
          ))}
        </Card>
        <Card title={`Devices · ${title}`}>
          {devices.length === 0 && <p className={`text-sm ${MUTED}`}>No reading in this period.</p>}
          {devices.map((d) => (
            <Row
              key={d.id}
              label={deviceName(d.id)}
              value={`${formatDuration(d.seconds)} · ${Math.round((d.seconds / Math.max(1, deviceSum)) * 100)}%`}
            />
          ))}
        </Card>
      </div>

    </div>
  );
};
