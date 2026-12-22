import React, { useEffect, useMemo, useState } from 'react';
import { ChevronDown, ChevronUp, X } from 'lucide-react';
import { BookCatalogEntry } from '../../cloud/types';
import { BookChange } from '../../sync/bookEdits';
import { BookSources, currentDetails, EditableDetails } from '../../sync/bookInfo';
import { primaryButton, secondaryButton } from '../library/FolderParts';
import { BulkChange, bulkChanges, inReadingOrder, shared } from './bulkEdit';
import { closeButton, DuplicateWarning, field, label, Panel, split } from './parts';

interface Props {
  books: BookSources[];
  onSave: (changes: { book: BookCatalogEntry; change: BookChange }[]) => Promise<void>;
  /** Books that these details would make look like the same one. */
  findDuplicates: (changes: { id: string; details: EditableDetails }[]) => [string, string][];
  onClose: () => void;
}

const moveButton =
  'inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg hover:bg-slate-100 disabled:opacity-30 dark:hover:bg-slate-800';

const EMPTY = { authors: '', series: '', numberFrom: '1', addTags: '', language: '' };

export const BulkEditor: React.FC<Props> = ({ books, onSave, findDuplicates, onClose }) => {
  const [list, setList] = useState(() =>
    inReadingOrder(books.map((sources) => ({ entry: sources.entry, details: currentDetails(sources) }))),
  );
  const [moved, setMoved] = useState<{ id: string; up: boolean } | null>(null);
  const move = (at: number, by: 1 | -1) => {
    const next = [...list];
    [next[at], next[at + by]] = [next[at + by], next[at]];
    setList(next);
    setMoved({ id: list[at].entry.id, up: by < 0 });
  };
  // Keeps the focus on the book that was moved, so it can be moved again. At either end that
  // button is turned off, and the other one takes over.
  useEffect(() => {
    if (!moved) return;
    const button = (up: boolean) => document.getElementById(`bulk-${up ? 'up' : 'down'}-${moved.id}`) as HTMLButtonElement | null;
    const wanted = button(moved.up);
    (wanted?.disabled ? button(!moved.up) : wanted)?.focus();
  }, [moved]);
  const details = useMemo(() => list.map((b) => b.details), [list]);
  const tags = useMemo(
    () => Array.from(new Set(details.flatMap((d) => d.tags))).sort((a, b) => a.localeCompare(b)),
    [details],
  );
  const [form, setForm] = useState(EMPTY);
  const [clearSeries, setClearSeries] = useState(false);
  const [numbering, setNumbering] = useState(false);
  const [removeTags, setRemoveTags] = useState<string[]>([]);
  const [duplicates, setDuplicates] = useState<[string, string][]>([]);
  const [saving, setSaving] = useState(false);
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState('');

  const from = Number(form.numberFrom.replace(',', '.'));
  const badNumber = numbering && !clearSeries && (!form.numberFrom.trim() || !Number.isFinite(from));
  const change: BulkChange = {
    authors: split(form.authors, '&'),
    series: form.series.trim(),
    clearSeries,
    numberFrom: numbering && !badNumber ? from : null,
    addTags: split(form.addTags, ','),
    removeTags,
    language: form.language.trim(),
  };
  const changed = bulkChanges(details, change);
  const close = () => (saving ? undefined : changed.length > 0 ? setAsking(true) : onClose());

  const save = async () => {
    setSaving(true);
    setError('');
    try {
      await onSave(changed.map((c) => ({ book: list[c.index].entry, change: { details: c.details } })));
      onClose();
    } catch (e: any) {
      setError(e?.message || String(e));
      setSaving(false);
    }
  };

  const text = (key: keyof typeof EMPTY, name: string, now: string | null, hint?: string, disabled = false) => (
    <div>
      <label className={label} htmlFor={`bulk-${key}`}>{name}</label>
      <input
        id={`bulk-${key}`}
        value={form[key]}
        disabled={disabled}
        placeholder={now === null ? 'Different in each book' : now}
        onChange={(e) => setForm({ ...form, [key]: e.target.value })}
        aria-describedby={hint ? `bulk-${key}-hint` : undefined}
        className={`${field} disabled:opacity-50`}
      />
      {hint && <p id={`bulk-${key}-hint`} className="mt-1 text-xs text-slate-500 dark:text-slate-400">{hint}</p>}
    </div>
  );
  const check = (name: string, on: boolean, set: (on: boolean) => void, disabled = false) => (
    <label className={`flex min-h-[36px] items-center gap-3 text-sm ${disabled ? 'opacity-50' : 'cursor-pointer'}`}>
      <input type="checkbox" checked={on} disabled={disabled} onChange={(e) => set(e.target.checked)} className="h-4 w-4 shrink-0 accent-emerald-600" />
      {name}
    </label>
  );

  return (
    <Panel title="Edit Several Books" onClose={close}>
      <div className="flex items-center justify-between px-5 pt-3">
        <h3 className="text-lg font-semibold">Edit {list.length} Books</h3>
        <button onClick={close} aria-label="Close" className={closeButton}><X className="h-5 w-5" /></button>
      </div>
      <form
        id="edit-books"
        onSubmit={(e) => {
          e.preventDefault();
          const pairs = findDuplicates(changed.map((c) => ({ id: list[c.index].entry.id, details: c.details })));
          if (pairs.length > 0) setDuplicates(pairs);
          else void save();
        }}
        className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain px-5 pb-6 pt-2"
      >
        <p className="text-sm text-slate-600 dark:text-slate-400">Anything you leave blank stays as it is in each book.</p>
        {text('authors', 'Authors', shared(details.map((d) => d.authors.join(' & '))), 'Separate authors with &')}
        <div>
          {text('series', 'Series', shared(details.map((d) => d.series)), undefined, clearSeries)}
          <div className="mt-2">
            {check('Number the books in this order', numbering, setNumbering, clearSeries)}
            {numbering && !clearSeries && (
              <div className="mb-2 ml-7">
                <label className={label} htmlFor="bulk-from">First Number</label>
                <input id="bulk-from" inputMode="decimal" value={form.numberFrom} onChange={(e) => setForm({ ...form, numberFrom: e.target.value })} className={`${field} max-w-[6rem]`} />
                <ol className="mt-2 space-y-1 text-sm text-slate-600 dark:text-slate-400">
                  {list.map((b, i) => (
                    <li key={b.entry.id} className="flex items-center gap-2">
                      <span className="w-8 shrink-0 text-right tabular-nums">{badNumber ? '–' : from + i}</span>
                      <span className="min-w-0 flex-1 truncate">{b.details.title}</span>
                      <button type="button" id={`bulk-up-${b.entry.id}`} disabled={i === 0} onClick={() => move(i, -1)} aria-label={`Move ${b.details.title} up`} className={moveButton}><ChevronUp className="h-4 w-4" /></button>
                      <button type="button" id={`bulk-down-${b.entry.id}`} disabled={i === list.length - 1} onClick={() => move(i, 1)} aria-label={`Move ${b.details.title} down`} className={moveButton}><ChevronDown className="h-4 w-4" /></button>
                    </li>
                  ))}
                </ol>
              </div>
            )}
            {details.some((d) => d.series) && check('Remove from series', clearSeries, setClearSeries)}
          </div>
        </div>
        {text('addTags', 'Add Tags', '', 'Separate tags with commas')}
        {tags.length > 0 && (
          <fieldset>
            <legend className={label}>Remove Tags</legend>
            <div className="max-h-48 overflow-y-auto">
              {tags.map((t) => (
                <React.Fragment key={t}>
                  {check(t, removeTags.includes(t), (on) => setRemoveTags((prev) => (on ? [...prev, t] : prev.filter((x) => x !== t))))}
                </React.Fragment>
              ))}
            </div>
          </fieldset>
        )}
        {text('language', 'Language', shared(details.map((d) => d.language)))}
      </form>
      <div className="border-t border-slate-200 px-5 pt-4 pb-[max(1rem,env(safe-area-inset-bottom))] dark:border-slate-800">
        {error && <p role="alert" className="mb-3 text-sm text-rose-600 dark:text-rose-300">{error}</p>}
        {duplicates.length > 0 ? (
          <DuplicateWarning pairs={duplicates} saving={saving} onKeep={() => setDuplicates([])} onSave={() => void save()} />
        ) : asking ? (
          <div role="alertdialog" aria-label="Discard changes?">
            <p className="mb-3 text-sm">Discard your changes?</p>
            <div className="flex justify-end gap-2">
              <button autoFocus onClick={() => setAsking(false)} className={secondaryButton}>Keep Editing</button>
              <button onClick={onClose} className={primaryButton}>Discard</button>
            </div>
          </div>
        ) : (
          <div className="flex justify-end gap-2">
            <button onClick={close} disabled={saving} className={secondaryButton}>Cancel</button>
            <button type="submit" form="edit-books" disabled={saving || badNumber || changed.length === 0} className={primaryButton}>
              {saving ? 'Saving...' : changed.length > 0 ? `Save ${changed.length} Book${changed.length === 1 ? '' : 's'}` : 'Save'}
            </button>
          </div>
        )}
      </div>
    </Panel>
  );
};
