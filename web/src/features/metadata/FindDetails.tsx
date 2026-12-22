import React, { useEffect, useRef, useState } from 'react';
import { ArrowLeft, BookOpen, ExternalLink, Search, X } from 'lucide-react';
import { EditableDetails } from '../../sync/bookInfo';
import { primaryButton, secondaryButton } from '../library/FolderParts';
import { CoverQuery, loadCoverSettings, SOURCE_NAMES, storeCoverSettings } from './coverSources';
import {
  DetailField,
  DetailSourceId,
  differences,
  FoundDetails,
  loadDescription,
  searchDetails,
  takeField,
} from './detailSources';
import { closeButton, field, label, useDialog } from './parts';

interface Props {
  query: CoverQuery;
  /** The details as they are in the form now. */
  current: EditableDetails;
  onUse: (details: EditableDetails) => void;
  onClose: () => void;
}

const FIELD_NAMES: Record<DetailField, string> = {
  title: 'Title',
  authors: 'Authors',
  series: 'Series',
  tags: 'Tags',
  language: 'Language',
  isbn: 'ISBN',
  description: 'Description',
};

function show(d: EditableDetails, key: DetailField): string {
  if (key === 'authors') return d.authors.join(' & ');
  if (key === 'tags') return d.tags.join(', ');
  if (key === 'series') return d.series + (d.series_index != null ? ` #${d.series_index}` : '');
  return d[key];
}

const failure = (err: any) => (err instanceof TypeError ? 'Could not be reached.' : err?.message || String(err));

export const FindDetails: React.FC<Props> = ({ query, current, onUse, onClose }) => {
  const [form, setForm] = useState(query);
  const [settings, setSettings] = useState(loadCoverSettings);
  const [results, setResults] = useState<Partial<Record<DetailSourceId, FoundDetails[]>>>({});
  const [failed, setFailed] = useState<Partial<Record<DetailSourceId, string>>>({});
  const [waiting, setWaiting] = useState<DetailSourceId[]>([]);
  const [chosen, setChosen] = useState<FoundDetails | null>(null);
  const [describing, setDescribing] = useState(false);
  const [take, setTake] = useState<Set<DetailField>>(new Set());
  const running = useRef<AbortController | null>(null);
  const choosing = useRef<AbortController | null>(null);
  const back = () => {
    choosing.current?.abort();
    setChosen(null);
  };
  const dialog = useDialog(() => (chosen ? back() : onClose()));

  const searchIn = (source: DetailSourceId, country: string) => {
    const run = running.current!;
    setWaiting((prev) => [...prev, source]);
    searchDetails(source, form, country, run.signal)
      .then((found) => !run.signal.aborted && setResults((prev) => ({ ...prev, [source]: found })))
      .catch((err) => !run.signal.aborted && setFailed((prev) => ({ ...prev, [source]: failure(err) })))
      .finally(() => !run.signal.aborted && setWaiting((prev) => prev.filter((s) => s !== source)));
  };

  const search = () => {
    running.current?.abort();
    running.current = new AbortController();
    setResults({});
    setFailed({});
    setWaiting([]);
    if (!form.title.trim() && !form.isbn.trim()) return;
    searchIn('openlibrary', settings.country);
    if (settings.apple) searchIn('apple', settings.country);
  };

  useEffect(() => {
    search();
    return () => {
      running.current?.abort();
      choosing.current?.abort();
    };
  }, []);

  const choose = async (found: FoundDetails) => {
    const run = new AbortController();
    choosing.current = run;
    setChosen(found);
    // Only gaps are filled unless the reader asks for more.
    setTake(new Set(differences(current, found).filter((d) => d.missing).map((d) => d.key)));
    if (found.source !== 'openlibrary') return;
    setDescribing(true);
    try {
      const description = await loadDescription(found, run.signal);
      if (run.signal.aborted || !description) return;
      setChosen({ ...found, description });
      if (!current.description) setTake((prev) => new Set(prev).add('description'));
    } catch {
      // The other details are still useful.
    } finally {
      if (!run.signal.aborted) setDescribing(false);
    }
  };

  const input = (key: 'title' | 'author' | 'isbn', text: string, className = '') => (
    <div className={className}>
      <label className={label} htmlFor={`details-${key}`}>{text}</label>
      <input
        id={`details-${key}`}
        value={form[key]}
        onChange={(e) => setForm({ ...form, [key]: e.target.value })}
        className={field}
      />
    </div>
  );

  const all = [...(results.openlibrary || []), ...(results.apple || [])];
  const rows = chosen ? differences(current, chosen) : [];
  const toggle = (key: DetailField) =>
    setTake((prev) => {
      const next = new Set(prev);
      if (!next.delete(key)) next.add(key);
      return next;
    });

  return (
    <div className="fixed inset-0 z-[60] !mt-0 flex items-stretch justify-center bg-slate-950/60 backdrop-blur-sm sm:items-center sm:p-4">
      <div
        ref={dialog}
        role="dialog"
        aria-modal="true"
        aria-label="Find Details"
        tabIndex={-1}
        className="flex w-full max-w-2xl flex-col dark:[color-scheme:dark] bg-white shadow-xl outline-none dark:bg-slate-900 sm:h-[85vh] sm:rounded-2xl sm:border sm:border-slate-200 sm:dark:border-slate-800"
      >
        <div className="flex items-center justify-between px-4 pt-2 sm:px-6 sm:pt-4">
          <h3 className="text-lg font-semibold">Find Details</h3>
          <button onClick={onClose} aria-label="Close" className={closeButton}><X className="h-5 w-5" /></button>
        </div>

        {chosen ? (
          <>
            <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-6 sm:px-6">
              <button onClick={back} className={secondaryButton}><ArrowLeft className="h-4 w-4" /> Back to Results</button>
              <p className="mt-3 text-sm text-slate-600 dark:text-slate-400">
                Choose what to take from {SOURCE_NAMES[chosen.source]}. Details this book is missing are already checked.
              </p>
              <ul className="mt-2 divide-y divide-slate-200 dark:divide-slate-800">
                {rows.map(({ key, missing }) => (
                  <li key={key}>
                    <label className="flex cursor-pointer items-start gap-3 py-3">
                      <input
                        type="checkbox"
                        checked={take.has(key)}
                        onChange={() => toggle(key)}
                        className="mt-0.5 h-4 w-4 shrink-0 accent-emerald-600"
                      />
                      <span className="min-w-0 flex-1 text-sm">
                        <span className="block font-medium">{FIELD_NAMES[key]}</span>
                        {!missing && (
                          <span className="line-clamp-3 block whitespace-pre-line break-words text-slate-500 dark:text-slate-400">
                            Now: {show(current, key)}
                          </span>
                        )}
                        <span className="block whitespace-pre-line break-words">
                          {missing ? '' : 'New: '}{show(takeField(current, chosen, key), key)}
                        </span>
                      </span>
                    </label>
                  </li>
                ))}
              </ul>
              <p role="status" className="mt-2 text-sm text-slate-500 dark:text-slate-400">
                {describing ? 'Looking for a description...' : rows.length === 0 ? 'This book already has all of these details.' : ''}
              </p>
              <a href={chosen.link} target="_blank" rel="noreferrer" className="mt-3 inline-flex items-center gap-1 text-xs text-emerald-700 hover:underline dark:text-emerald-400">
                View on {SOURCE_NAMES[chosen.source]} <ExternalLink className="h-3 w-3" />
              </a>
            </div>
            <div className="flex justify-end gap-2 border-t border-slate-200 px-4 pt-4 pb-[max(1rem,env(safe-area-inset-bottom))] dark:border-slate-800 sm:px-6">
              <button
                onClick={() => setTake(new Set(take.size === rows.length ? [] : rows.map((r) => r.key)))}
                disabled={rows.length === 0}
                className={secondaryButton}
              >
                {rows.length > 0 && take.size === rows.length ? 'Uncheck All' : 'Check All'}
              </button>
              <button
                disabled={take.size === 0}
                onClick={() => onUse(rows.reduce((d, { key }) => (take.has(key) ? takeField(d, chosen, key) : d), current))}
                className={primaryButton}
              >
                Use These Details
              </button>
            </div>
          </>
        ) : (
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-6 sm:px-6">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                search();
              }}
              className="grid grid-cols-2 gap-3 sm:grid-cols-[2fr_1.5fr_1fr_auto] sm:items-end"
            >
              {input('title', 'Title', 'col-span-2 sm:col-span-1')}
              {input('author', 'Author')}
              {input('isbn', 'ISBN')}
              <button type="submit" className={`${secondaryButton} col-span-2 min-h-[42px] sm:col-span-1`}>
                <Search className="h-4 w-4" /> Search
              </button>
            </form>

            {!settings.apple && (
              <div className="mt-4 rounded-xl border border-slate-200 p-3 text-sm dark:border-slate-800">
                <p>Apple Books often has fuller descriptions. Searching it sends Apple the title, author or ISBN.</p>
                <button
                  onClick={() => {
                    const next = { ...settings, apple: true };
                    setSettings(next);
                    storeCoverSettings(next);
                    if (form.title.trim() || form.isbn.trim()) searchIn('apple', next.country);
                  }}
                  className={`${secondaryButton} mt-2`}
                >
                  Turn On Apple Books
                </button>
              </div>
            )}

            {(Object.entries(failed) as [DetailSourceId, string][]).map(([id, message]) => (
              <p key={id} className="mt-3 text-sm text-amber-700 dark:text-amber-300">{SOURCE_NAMES[id]}: {message}</p>
            ))}

            <ul className="mt-4 space-y-2">
              {all.map((r) => (
                <li key={`${r.source}:${r.link}`}>
                  <button
                    onClick={() => void choose(r)}
                    className="flex w-full items-start gap-3 rounded-xl border border-slate-200 p-3 text-left hover:border-slate-400 dark:border-slate-800 dark:hover:border-slate-600"
                  >
                    {r.thumbnail ? (
                      <img src={r.thumbnail} alt="" loading="lazy" referrerPolicy="no-referrer" className="w-12 shrink-0 rounded shadow" />
                    ) : (
                      <span className="flex aspect-[2/3] w-12 shrink-0 items-center justify-center rounded bg-slate-100 dark:bg-slate-800"><BookOpen className="h-5 w-5 text-slate-400" /></span>
                    )}
                    <span className="min-w-0 flex-1 text-sm">
                      <span className="block font-semibold">{r.title}</span>
                      <span className="block text-slate-600 dark:text-slate-400">{r.authors?.join(' & ')}</span>
                      {r.series && <span className="block text-slate-600 dark:text-slate-400">{r.series}{r.series_index != null ? ` #${r.series_index}` : ''}</span>}
                      {r.description && <span className="mt-1 line-clamp-2 text-xs text-slate-500 dark:text-slate-400">{r.description}</span>}
                      <span className="mt-1 block text-xs text-slate-500 dark:text-slate-400">{[SOURCE_NAMES[r.source], r.year].filter(Boolean).join(' · ')}</span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
            <p role="status" className="mt-4 text-sm text-slate-500 dark:text-slate-400">
              {waiting.length > 0
                ? `Searching ${waiting.map((id) => SOURCE_NAMES[id]).join(', ')}...`
                : all.length === 0
                  ? 'Nothing found. Try a shorter title, or search by ISBN.'
                  : ''}
            </p>
          </div>
        )}
      </div>
    </div>
  );
};
