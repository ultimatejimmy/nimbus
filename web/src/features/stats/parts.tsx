import React from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';

export const CARD = 'rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900/70';
export const MUTED = 'text-slate-500 dark:text-slate-400';
export const BUTTON =
  'rounded-lg border border-slate-200 text-sm text-slate-700 transition hover:bg-slate-100 disabled:cursor-default disabled:opacity-35 disabled:hover:bg-transparent dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800';
export const SELECTED = 'bg-emerald-50 text-emerald-700 dark:bg-slate-800 dark:text-emerald-300';

export const Card: React.FC<{ id?: string; title?: string; note?: string; children: React.ReactNode }> = ({
  id,
  title,
  note,
  children,
}) => (
  <section id={id} className={`${CARD} min-w-0 p-5`}>
    {title && <h3 className="text-sm font-medium text-slate-700 dark:text-slate-300">{title}</h3>}
    {note && <p className={`mt-1 text-xs ${MUTED}`}>{note}</p>}
    <div className={title ? 'mt-3' : ''}>{children}</div>
  </section>
);

export const Row: React.FC<{ label: React.ReactNode; value: React.ReactNode }> = ({ label, value }) => (
  <div className="flex justify-between gap-4 border-t border-slate-100 py-2.5 text-sm first:border-t-0 dark:border-slate-800">
    <span className="min-w-0 truncate">{label}</span>
    <span className="shrink-0 text-slate-600 dark:text-slate-300">{value}</span>
  </div>
);

export const Meter: React.FC<{ value: number; label: string }> = ({ value, label }) => (
  <div
    role="progressbar"
    aria-label={label}
    aria-valuenow={Math.round(Math.min(1, value) * 100)}
    aria-valuemin={0}
    aria-valuemax={100}
    className="h-2 rounded bg-slate-200 dark:bg-slate-800"
  >
    <div className="h-2 rounded bg-emerald-500" style={{ width: `${Math.min(1, Math.max(0, value)) * 100}%` }} />
  </div>
);

export const Stepper: React.FC<{
  title: string;
  detail: string;
  noun: string;
  onBack: () => void;
  onForward: () => void;
  canBack: boolean;
  canForward: boolean;
}> = ({ title, detail, noun, onBack, onForward, canBack, canForward }) => (
  <div className="flex items-center gap-2">
    <button onClick={onBack} disabled={!canBack} aria-label={`Previous ${noun}`} className={`${BUTTON} p-2.5`}>
      <ChevronLeft className="h-4 w-4" />
    </button>
    <div className="min-w-[13rem] text-center" aria-live="polite">
      <p className="text-lg font-bold leading-tight">{title}</p>
      <p className={`text-xs ${MUTED}`}>{detail}</p>
    </div>
    <button onClick={onForward} disabled={!canForward} aria-label={`Next ${noun}`} className={`${BUTTON} p-2.5`}>
      <ChevronRight className="h-4 w-4" />
    </button>
  </div>
);

export const CHART_TOOLTIP = {
  backgroundColor: 'rgb(var(--slate-900))',
  border: '1px solid rgb(var(--slate-800))',
  borderRadius: 8,
  color: 'rgb(var(--slate-100))',
  fontSize: 12,
};
