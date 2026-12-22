import React, { useEffect, useRef, useState } from 'react';
import { BookOpen, Clipboard, ExternalLink, FileText, Search, Upload, X } from 'lucide-react';
import { primaryButton, secondaryButton } from '../library/FolderParts';
import {
  CoverQuery,
  CoverSettings,
  CoverSourceId,
  FoundCover,
  loadCoverSettings,
  searchCovers,
  SOURCE_NAMES,
  storeCoverSettings,
} from './coverSources';
import { CoverSourceSwitches } from './CoverSourceSwitches';
import { closeButton, field, label, PickedCover, prepareCover, useDialog } from './parts';

interface Props {
  query: CoverQuery;
  currentUrl?: string;
  /** The cover inside the book file, or null when it has none. */
  onReadBookCover: () => Promise<Blob | null>;
  /** Called with the chosen cover; the picker stays open until this settles. */
  onPick: (cover: PickedCover) => Promise<void> | void;
  onClose: () => void;
}

/** A cover from this device, shown with the ones that were found. */
interface OwnCover {
  name: string;
  blob: Blob;
  objectUrl: string;
  width: number;
  height: number;
}

type Choice = FoundCover | OwnCover;
/** Audiobooks and box sets are square or wide, and make poor book covers. */
const bookShaped = (c: Choice) => c.width / c.height < 0.85;
const nameOf = (c: Choice) => ('source' in c ? SOURCE_NAMES[c.source] : c.name);

export const CoverPicker: React.FC<Props> = ({ query, currentUrl, onReadBookCover, onPick, onClose }) => {
  const [settings, setSettings] = useState<CoverSettings>(loadCoverSettings);
  const [form, setForm] = useState(query);
  const [covers, setCovers] = useState<FoundCover[]>([]);
  const [own, setOwn] = useState<OwnCover[]>([]);
  const [chosen, setChosen] = useState<Choice | null>(null);
  const [waiting, setWaiting] = useState<CoverSourceId[]>([]);
  const [failed, setFailed] = useState<Partial<Record<CoverSourceId, string>>>({});
  const [busy, setBusy] = useState<'file' | 'save' | null>(null);
  const [error, setError] = useState('');
  const [offering, setOffering] = useState(!settings.asked);
  const running = useRef<AbortController | null>(null);
  const urls = useRef<string[]>([]);
  const fileRef = useRef<HTMLInputElement>(null);
  const dialog = useDialog(() => (chosen ? setChosen(null) : onClose()));

  const search = (with_: CoverSettings = settings) => {
    running.current?.abort();
    const run = new AbortController();
    running.current = run;
    setCovers([]);
    setFailed({});
    setError('');
    if (!form.title.trim() && !form.isbn.trim()) {
      setWaiting([]);
      return;
    }
    const on: CoverSourceId[] = ['openlibrary', ...(with_.apple ? ['apple' as const] : []), ...(with_.amazon ? ['amazon' as const] : [])];
    setWaiting(on);
    void searchCovers(form, with_, {
      signal: run.signal,
      onCover: (cover) => {
        urls.current.push(cover.objectUrl);
        setCovers((prev) => [...prev, cover]);
      },
      onSourceDone: (id, message) => {
        setWaiting((prev) => prev.filter((s) => s !== id));
        if (message) setFailed((prev) => ({ ...prev, [id]: message }));
      },
    });
  };

  useEffect(() => {
    search();
    return () => {
      running.current?.abort();
      urls.current.forEach((u) => URL.revokeObjectURL(u));
    };
  }, []);

  const changeSettings = (next: CoverSettings) => {
    setSettings(next);
    storeCoverSettings(next);
  };

  const addOwn = async (blob: Blob, name: string) => {
    setError('');
    try {
      const bitmap = await createImageBitmap(blob);
      const cover = { name, blob, objectUrl: URL.createObjectURL(blob), width: bitmap.width, height: bitmap.height };
      bitmap.close();
      urls.current.push(cover.objectUrl);
      setOwn((prev) => [cover, ...prev]);
      setChosen(cover);
    } catch {
      setError('This picture could not be read. Try a JPEG or PNG.');
    }
  };

  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const image = Array.from(e.clipboardData?.files || []).find((f) => f.type.startsWith('image/'));
      if (!image) return;
      e.preventDefault();
      void addOwn(image, 'Pasted');
    };
    document.addEventListener('paste', onPaste);
    return () => document.removeEventListener('paste', onPaste);
  }, []);

  const pasteFromClipboard = async () => {
    setError('');
    try {
      for (const item of await navigator.clipboard.read()) {
        const type = item.types.find((t) => t.startsWith('image/'));
        if (type) return void (await addOwn(await item.getType(type), 'Pasted'));
      }
      setError('There is no picture on the clipboard.');
    } catch {
      setError('This browser did not allow reading the clipboard. Use Upload instead.');
    }
  };

  const useBookCover = async () => {
    setBusy('file');
    setError('');
    try {
      const blob = await onReadBookCover();
      if (blob) await addOwn(blob, 'Book File');
      else setError('This book file has no cover inside.');
    } catch (e: any) {
      setError(`The book file could not be read: ${e?.message || String(e)}`);
    } finally {
      setBusy(null);
    }
  };

  const pick = async () => {
    if (!chosen) return;
    setBusy('save');
    setError('');
    try {
      await onPick(await prepareCover(chosen.blob));
    } catch (e: any) {
      setError(e?.message || String(e));
      setBusy(null);
    }
  };

  const input = (key: 'title' | 'author' | 'isbn', text: string, className = '') => (
    <div className={className}>
      <label className={label} htmlFor={`cover-${key}`}>{text}</label>
      <input
        id={`cover-${key}`}
        value={form[key]}
        onChange={(e) => setForm({ ...form, [key]: e.target.value })}
        className={field}
      />
    </div>
  );

  const tile = (key: string, choice: Choice) => (
    <button
      key={key}
      onClick={() => setChosen(choice)}
      aria-pressed={chosen === choice}
      aria-label={`${nameOf(choice)}, ${choice.width} by ${choice.height}`}
      className={`flex flex-col overflow-hidden rounded-xl border text-left transition ${
        chosen === choice
          ? 'border-emerald-500 ring-2 ring-emerald-500/70'
          : 'border-slate-200 hover:border-slate-400 dark:border-slate-800 dark:hover:border-slate-600'
      }`}
    >
      <img src={choice.objectUrl} alt="" className="aspect-[2/3] w-full bg-slate-100 object-contain dark:bg-slate-800" />
      <span className="px-2 py-1.5 text-xs">
        <span className="block truncate font-medium">{nameOf(choice)}</span>
        <span className="block tabular-nums text-slate-500 dark:text-slate-400">{choice.width} × {choice.height}</span>
      </span>
    </button>
  );

  const nothing = covers.length === 0 && waiting.length === 0;

  return (
    <div className="fixed inset-0 z-[60] !mt-0 flex items-stretch justify-center bg-slate-950/60 backdrop-blur-sm sm:items-center sm:p-4">
      <div
        ref={dialog}
        role="dialog"
        aria-modal="true"
        aria-label="Find Cover"
        tabIndex={-1}
        className="flex w-full max-w-4xl flex-col dark:[color-scheme:dark] bg-white shadow-xl outline-none dark:bg-slate-900 sm:h-[85vh] sm:rounded-2xl sm:border sm:border-slate-200 sm:dark:border-slate-800"
      >
        <div className="flex items-center justify-between px-4 pt-2 sm:px-6 sm:pt-4">
          <h3 className="text-lg font-semibold">Find Cover</h3>
          <button onClick={onClose} aria-label="Close" className={closeButton}><X className="h-5 w-5" /></button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-6 sm:px-6">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              setChosen(null);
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

          <div className="mt-3 flex flex-wrap gap-2">
            <button onClick={() => fileRef.current?.click()} className={secondaryButton}><Upload className="h-4 w-4" /> Upload</button>
            <button onClick={pasteFromClipboard} className={secondaryButton}><Clipboard className="h-4 w-4" /> Paste</button>
            <button onClick={useBookCover} disabled={busy !== null} className={secondaryButton}>
              <FileText className="h-4 w-4" /> {busy === 'file' ? 'Reading...' : 'From Book File'}
            </button>
            <input
              ref={fileRef}
              type="file"
              accept="image/*"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void addOwn(file, 'Uploaded');
                e.target.value = '';
              }}
            />
          </div>

          {offering && (
            <div className="mt-4 rounded-xl border border-emerald-500/30 bg-emerald-500/5 p-4">
              <p className="text-sm font-semibold">Look in more places?</p>
              <p className="mt-0.5 text-xs text-slate-600 dark:text-slate-400">
                Nimbus searches Open Library. These often have better covers. The book's title, author or ISBN is sent to
                each one you turn on. You can change this in Settings.
              </p>
              <div className="mt-2"><CoverSourceSwitches settings={settings} onChange={changeSettings} /></div>
              <div className="mt-2 flex gap-2">
                <button
                  onClick={() => {
                    const next = { ...settings, asked: true };
                    changeSettings(next);
                    setOffering(false);
                    if (next.apple || next.amazon) search(next);
                  }}
                  className={secondaryButton}
                >
                  {settings.apple || settings.amazon ? 'Search These Too' : 'No Thanks'}
                </button>
              </div>
            </div>
          )}

          {error && <p role="alert" className="mt-3 text-sm text-rose-600 dark:text-rose-300">{error}</p>}
          {(Object.entries(failed) as [CoverSourceId, string][]).map(([id, message]) => (
            <p key={id} className="mt-3 text-sm text-amber-700 dark:text-amber-300">{SOURCE_NAMES[id]}: {message}</p>
          ))}

          <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4 md:grid-cols-5">
            <div className="flex flex-col overflow-hidden rounded-xl border border-dashed border-slate-300 dark:border-slate-700">
              {currentUrl ? (
                <img src={currentUrl} alt="Current cover" className="aspect-[2/3] w-full bg-slate-100 object-contain dark:bg-slate-800" />
              ) : (
                <span className="flex aspect-[2/3] items-center justify-center bg-slate-100 dark:bg-slate-800"><BookOpen className="h-8 w-8 text-slate-400" /></span>
              )}
              <span className="px-2 py-1.5 text-xs font-medium">{currentUrl ? 'Current' : 'No Cover Yet'}</span>
            </div>
            {own.map((c) => tile(c.objectUrl, c))}
            {covers.filter(bookShaped).map((c) => tile(c.objectUrl, c))}
            {covers.filter((c) => !bookShaped(c)).map((c) => tile(c.objectUrl, c))}
          </div>

          <p role="status" className="mt-4 text-sm text-slate-500 dark:text-slate-400">
            {waiting.length > 0
              ? `Searching ${waiting.map((id) => SOURCE_NAMES[id]).join(', ')}...`
              : nothing
                ? 'No covers found. Try a shorter title, or search by ISBN.'
                : ''}
          </p>
        </div>

        {chosen && (
          <div className="flex items-center gap-3 border-t border-slate-200 p-4 pb-[max(1rem,env(safe-area-inset-bottom))] dark:border-slate-800 sm:gap-5 sm:px-6">
            {currentUrl && (
              <img src={currentUrl} alt="Current cover" className="hidden h-44 rounded shadow sm:block" />
            )}
            <img src={chosen.objectUrl} alt="Chosen cover" className="h-28 rounded shadow sm:h-44" />
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-semibold">{nameOf(chosen)}</p>
              <p className="text-xs tabular-nums text-slate-500 dark:text-slate-400">{chosen.width} × {chosen.height}</p>
              {'link' in chosen && (
                <a href={chosen.link} target="_blank" rel="noreferrer" className="mt-1 inline-flex items-center gap-1 text-xs text-emerald-700 hover:underline dark:text-emerald-400">
                  View on {nameOf(chosen)} <ExternalLink className="h-3 w-3" />
                </a>
              )}
              <div className="mt-2 flex flex-wrap gap-2">
                <button onClick={pick} disabled={busy !== null} className={primaryButton}>
                  {busy === 'save' ? 'Saving...' : 'Use This Cover'}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
