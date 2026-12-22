import React, { useMemo } from 'react';
import { CoverSettings } from './coverSources';
import { field, label } from './parts';

// Countries with an Apple Books store that sells or offers books.
const STORES =
  'AR AT AU BE BG BO BR CA CH CL CO CR CY CZ DE DK DO EC EE ES FI FR GB GR GT HN HU IE IT JP LT LU LV MT MX NI NL NO NZ PA PE PL PT PY RO SE SI SK SV US VE'.split(' ');

export const CoverSourceSwitches: React.FC<{
  settings: CoverSettings;
  onChange: (next: CoverSettings) => void;
}> = ({ settings, onChange }) => {
  const stores = useMemo(() => {
    const names = new Intl.DisplayNames(undefined, { type: 'region' });
    return Array.from(new Set([...STORES, settings.country]))
      .map((code) => ({ code, name: names.of(code) || code }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [settings.country]);

  const row = (id: 'apple' | 'amazon', name: string, about: string) => (
    <label className="flex min-h-[44px] cursor-pointer items-start gap-3 py-1.5">
      <input
        type="checkbox"
        checked={settings[id]}
        onChange={(e) => onChange({ ...settings, [id]: e.target.checked, asked: true })}
        className="mt-0.5 h-4 w-4 shrink-0 rounded border-slate-300 accent-emerald-600 dark:border-slate-700"
      />
      <span>
        <span className="block text-sm font-medium">{name}</span>
        <span className="block text-xs text-slate-500 dark:text-slate-400">{about}</span>
      </span>
    </label>
  );

  return (
    <div>
      {row('apple', 'Apple Books', 'Often the largest covers and the fullest descriptions. Apple offers them for promoting books in its store.')}
      {settings.apple && (
        <div className="mb-2 ml-7 max-w-xs">
          <label className={label} htmlFor="apple-store">Store Country</label>
          <select
            id="apple-store"
            value={settings.country}
            onChange={(e) => onChange({ ...settings, country: e.target.value })}
            className={field}
          >
            {stores.map((s) => <option key={s.code} value={s.code}>{s.name}</option>)}
          </select>
        </div>
      )}
      {row('amazon', 'Amazon', 'Covers only, from print editions found by ISBN. Unofficial, so it may stop working.')}
    </div>
  );
};
