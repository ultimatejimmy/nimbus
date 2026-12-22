import React, { useState } from 'react';
import { ReadingGoals } from '../../cloud/types';
import { BUTTON, Card, Meter, MUTED } from './parts';
import { shortDate, yearPace } from './statsCalc';

interface Props {
  goals: ReadingGoals;
  onSave: (next: ReadingGoals) => void;
  today: Date;
  todaySeconds: number;
  finishedThisYear: number;
}

const toGoal = (text: string): number | null => {
  const n = Math.floor(Number(text));
  return n > 0 ? n : null;
};

export const GoalsCard: React.FC<Props> = ({ goals, onSave, today, todaySeconds, finishedThisYear }) => {
  const [editing, setEditing] = useState(false);
  const [minutes, setMinutes] = useState('');
  const [books, setBooks] = useState('');
  const todayMinutes = Math.round(todaySeconds / 60);

  const startEditing = () => {
    setMinutes(goals.daily_minutes?.toString() || '');
    setBooks(goals.yearly_books?.toString() || '');
    setEditing(true);
  };

  const save = (e: React.FormEvent) => {
    e.preventDefault();
    onSave({
      daily_minutes: toGoal(minutes),
      yearly_books: toGoal(books),
      updated_at: Math.floor(Date.now() / 1000),
    });
    setEditing(false);
  };

  const field = 'w-24 rounded-lg border border-slate-200 bg-transparent px-2 py-1.5 text-sm dark:border-slate-700';

  return (
    <Card id="stats-goals" title="Goals" note="Always today and this year, whatever period is selected.">
      {editing ? (
        <form onSubmit={save} className="space-y-3 text-sm">
          <label className="flex items-center justify-between gap-3">
            Minutes a day
            <input type="number" min="1" value={minutes} onChange={(e) => setMinutes(e.target.value)} className={field} />
          </label>
          <label className="flex items-center justify-between gap-3">
            Books in {today.getFullYear()}
            <input type="number" min="1" value={books} onChange={(e) => setBooks(e.target.value)} className={field} />
          </label>
          <p className={`text-xs ${MUTED}`}>Leave a box empty to turn that goal off.</p>
          <div className="flex gap-2">
            <button type="submit" className={`${BUTTON} px-3 py-1.5`}>Save Goals</button>
            <button type="button" onClick={() => setEditing(false)} className={`${BUTTON} px-3 py-1.5`}>Cancel</button>
          </div>
        </form>
      ) : (
        <div className="space-y-4 text-sm">
          <div>
            <div className="mb-1.5 flex justify-between">
              <span>Today, {shortDate(today)}</span>
              <span>{goals.daily_minutes ? `${todayMinutes} of ${goals.daily_minutes} min` : `${todayMinutes} min`}</span>
            </div>
            {goals.daily_minutes && <Meter value={todayMinutes / goals.daily_minutes} label="Daily reading goal" />}
          </div>
          <div>
            <div className="mb-1.5 flex justify-between">
              <span>Books in {today.getFullYear()}</span>
              <span>{goals.yearly_books ? `${finishedThisYear} of ${goals.yearly_books}` : finishedThisYear}</span>
            </div>
            {goals.yearly_books && (
              <>
                <Meter value={finishedThisYear / goals.yearly_books} label="Yearly book goal" />
                <p className={`mt-2 text-xs ${MUTED}`}>{yearPace(finishedThisYear, goals.yearly_books, today)}</p>
              </>
            )}
          </div>
          <button onClick={startEditing} className={`${BUTTON} px-3 py-1.5`}>
            {goals.daily_minutes || goals.yearly_books ? 'Edit Goals' : 'Set Goals'}
          </button>
        </div>
      )}
    </Card>
  );
};
