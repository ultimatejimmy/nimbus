import React, { useState } from 'react';
import { BookCatalogEntry, ProgressRecord, ReadingGoals, ReadingSession } from '../../cloud/types';
import { BooksTab } from './BooksTab';
import { CalendarTab } from './CalendarTab';
import { OverviewTab } from './OverviewTab';
import { CARD, MUTED, SELECTED } from './parts';

interface Props {
  sessions: ReadingSession[];
  books: BookCatalogEntry[];
  progressByBook: Record<string, ProgressRecord>;
  coverUrls: Record<string, string>;
  goals: ReadingGoals;
  onSaveGoals: (next: ReadingGoals) => void;
}

const TABS = [
  ['overview', 'Overview'],
  ['calendar', 'Calendar'],
  ['books', 'Books'],
] as const;

type Tab = (typeof TABS)[number][0];

export const StatsView: React.FC<Props> = (props) => {
  const [tab, setTab] = useState<Tab>('overview');

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-2xl font-semibold tracking-tight">Reading Statistics</h2>
          <p className={`text-sm ${MUTED}`}>Combined reading sessions from KOReader & Nimbus Web Reader.</p>
        </div>
        <div className={`${CARD} flex gap-1 p-1`}>
          {TABS.map(([id, label]) => (
            <button
              key={id}
              onClick={() => setTab(id)}
              aria-pressed={tab === id}
              className={`rounded-lg px-3.5 py-2 text-sm font-medium ${tab === id ? SELECTED : MUTED}`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {props.sessions.length === 0 && (
        <p className={`text-sm ${MUTED}`}>
          No reading sessions synced yet. Read a book in KOReader or the Web Reader to fill these in.
        </p>
      )}

      {tab === 'overview' && <OverviewTab {...props} />}
      {tab === 'calendar' && <CalendarTab {...props} />}
      {tab === 'books' && <BooksTab {...props} />}
    </div>
  );
};
