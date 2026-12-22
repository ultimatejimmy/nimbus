import React, { useEffect } from 'react';
import { PICKABLE_STATUSES, ReadingStatus } from '../../sync/readingStatus';
import { READER_FONTS, loadFontPreviews } from './fonts';
import type { ReaderPrefs } from './readerPrefs';

interface Props {
  prefs: ReaderPrefs;
  onChange: <K extends keyof ReaderPrefs>(key: K, value: ReaderPrefs[K]) => void;
  status?: ReadingStatus;
  onStatus: (status: ReadingStatus) => void;
  /** PDFs have fixed pages, so only the settings that apply to them are shown. */
  pdf: boolean;
}

interface ChoiceProps<T extends string> {
  label: string;
  value?: T;
  options: readonly (readonly [T, string])[];
  onPick: (value: T) => void;
  wide?: boolean;
}

function Choice<T extends string>({ label, value, options, onPick, wide }: ChoiceProps<T>) {
  return (
    <div>
      <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-400">{label}</p>
      <div className={`grid gap-1.5 ${wide ? 'grid-cols-2' : 'grid-cols-3'}`}>
        {options.map(([id, text]) => (
          <button
            key={id}
            aria-pressed={value === id}
            onClick={() => onPick(id)}
            className={`rounded-lg border px-2 py-1.5 text-xs font-medium transition ${
              value === id
                ? 'border-emerald-500 bg-emerald-500/20 text-emerald-300'
                : 'border-slate-700 bg-slate-800/60 text-slate-300 hover:border-slate-600'
            }`}
          >
            {text}
          </button>
        ))}
      </div>
    </div>
  );
}

const Stepper: React.FC<{ label: string; value: string; less: string; more: string; onStep: (by: number) => void }> = (p) => (
  <div className="flex items-center justify-between">
    <span className="text-xs text-slate-300">{p.label}</span>
    <div className="flex items-center gap-2">
      <button onClick={() => p.onStep(-1)} aria-label={`Less: ${p.label}`} className="rounded border border-slate-700 px-2.5 py-1 text-xs hover:bg-slate-800">
        {p.less}
      </button>
      <span className="w-10 text-center text-xs font-medium">{p.value}</span>
      <button onClick={() => p.onStep(1)} aria-label={`More: ${p.label}`} className="rounded border border-slate-700 px-2.5 py-1 text-xs hover:bg-slate-800">
        {p.more}
      </button>
    </div>
  </div>
);

const Toggle: React.FC<{ label: string; on: boolean; onChange: (on: boolean) => void }> = ({ label, on, onChange }) => (
  <label className="flex cursor-pointer items-center justify-between text-xs text-slate-300">
    {label}
    <input type="checkbox" checked={on} onChange={(e) => onChange(e.target.checked)} className="h-4 w-4 accent-emerald-500" />
  </label>
);

const clamp = (n: number, min: number, max: number) => Number(Math.min(max, Math.max(min, n)).toFixed(1));

export const AppearancePanel: React.FC<Props> = ({ prefs, onChange, status, onStatus, pdf }) => {
  useEffect(() => {
    if (!pdf) loadFontPreviews();
  }, [pdf]);

  return (
    <div className="absolute right-2 top-full z-30 mt-1 max-h-[calc(100dvh-7rem)] w-72 space-y-4 overflow-y-auto rounded-xl border border-slate-700/60 bg-slate-900 p-4 text-slate-100 shadow-2xl sm:right-4">
      <Choice label="Status" value={status} options={PICKABLE_STATUSES.map((s) => [s.id, s.label] as const)} onPick={onStatus} />
      <Choice
        label="Theme"
        value={prefs.theme}
        onPick={(v) => onChange('theme', v)}
        options={[['light', 'Light'], ['sepia', 'Sepia'], ['dark', 'Dark'], ['black', 'Black'], ['auto', 'Match device']] as const}
      />
      {!pdf && (
        <>
          <div>
            <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-400">Font</p>
            <div className="space-y-1">
              {READER_FONTS.map((f) => (
                <button
                  key={f.id}
                  aria-pressed={prefs.fontFamily === f.id}
                  onClick={() => onChange('fontFamily', f.id)}
                  style={{ fontFamily: f.stack }}
                  className={`block w-full rounded-lg border px-3 py-1.5 text-left text-sm transition ${
                    prefs.fontFamily === f.id
                      ? 'border-emerald-500 bg-emerald-500/20 text-emerald-300'
                      : 'border-slate-700 bg-slate-800/60 text-slate-300 hover:border-slate-600'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>
          </div>
          <Stepper
            label="Font size"
            value={`${prefs.fontSize}px`}
            less="A-"
            more="A+"
            onStep={(by) => onChange('fontSize', clamp(prefs.fontSize + by * 2, 12, 40))}
          />
          <Stepper
            label="Line spacing"
            value={prefs.lineHeight.toFixed(1)}
            less="-"
            more="+"
            onStep={(by) => onChange('lineHeight', clamp(prefs.lineHeight + by * 0.1, 1.1, 2.4))}
          />
          <Choice
            label="Alignment"
            value={prefs.align}
            onPick={(v) => onChange('align', v)}
            options={[['book', "Book's own"], ['justify', 'Justified'], ['left', 'Left']] as const}
          />
          <Toggle label="Hyphenate long words" on={prefs.hyphenate} onChange={(v) => onChange('hyphenate', v)} />
          <Choice
            label="Margins"
            value={prefs.margin}
            onPick={(v) => onChange('margin', v)}
            options={[['narrow', 'Narrow'], ['medium', 'Medium'], ['wide', 'Wide']] as const}
          />
          <Choice
            wide
            label="Layout"
            value={prefs.flow}
            onPick={(v) => onChange('flow', v)}
            options={[['paginated', 'Paginated'], ['scrolled', 'Scrolled']] as const}
          />
          {prefs.flow === 'paginated' && (
            <Choice
              label="Columns"
              value={prefs.columns}
              onPick={(v) => onChange('columns', v)}
              options={[['1', '1 Col'], ['2', '2 Cols'], ['3', '3 Cols']] as const}
            />
          )}
        </>
      )}
      {'wakeLock' in navigator && (
        <Toggle label="Keep the screen on while reading" on={prefs.keepAwake} onChange={(v) => onChange('keepAwake', v)} />
      )}
    </div>
  );
};
