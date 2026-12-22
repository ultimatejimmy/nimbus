import React, { useEffect, useMemo, useState } from 'react';
import { BookOpen, Image, RotateCcw, Search, X } from 'lucide-react';
import { BookChange } from '../../sync/bookEdits';
import { BookSources, canReset, currentDetails, EditableDetails } from '../../sync/bookInfo';
import { primaryButton, secondaryButton } from '../library/FolderParts';
import { CoverPicker } from './CoverPicker';
import { FindDetails } from './FindDetails';
import { closeButton, DuplicateWarning, field, label, linkButton, Panel, PickedCover, split } from './parts';

interface Props {
  sources: BookSources;
  coverUrl?: string;
  /** Go straight to the cover picker and save only the cover. */
  coverOnly?: boolean;
  onReadBookCover: () => Promise<Blob | null>;
  onSave: (change: BookChange) => Promise<void>;
  /** Books that these details would make look like the same one. */
  findDuplicates: (changes: { id: string; details: EditableDetails }[]) => [string, string][];
  onClose: () => void;
}

interface Form {
  title: string;
  authors: string;
  series: string;
  series_index: string;
  tags: string;
  language: string;
  isbn: string;
  description: string;
}

const toForm = (d: EditableDetails): Form => ({
  ...d,
  authors: d.authors.join(' & '),
  tags: d.tags.join(', '),
  series_index: d.series_index == null ? '' : String(d.series_index),
});

function fromForm(f: Form): EditableDetails {
  const index = Number(f.series_index.replace(',', '.'));
  const series = f.series.trim();
  return {
    title: f.title.trim(),
    authors: split(f.authors, '&'),
    series,
    series_index: series && f.series_index.trim() && Number.isFinite(index) ? index : null,
    tags: split(f.tags, ','),
    language: f.language.trim(),
    isbn: f.isbn.trim(),
    description: f.description.trim(),
  };
}

export const BookEditor: React.FC<Props> = ({ sources, coverUrl, coverOnly, onReadBookCover, onSave, findDuplicates, onClose }) => {
  const start = useMemo(() => currentDetails(sources), [sources]);
  const [form, setForm] = useState<Form>(() => toForm(start));
  const [cover, setCover] = useState<PickedCover | null>(null);
  const [picking, setPicking] = useState(!!coverOnly);
  const [finding, setFinding] = useState(false);
  const [asking, setAsking] = useState<'discard' | 'reset' | null>(null);
  const [duplicates, setDuplicates] = useState<[string, string][]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const newCoverUrl = useMemo(() => (cover ? URL.createObjectURL(cover.thumb) : undefined), [cover]);
  useEffect(() => () => void (newCoverUrl && URL.revokeObjectURL(newCoverUrl)), [newCoverUrl]);

  const detailsChanged = JSON.stringify(form) !== JSON.stringify(toForm(start));
  const reset = canReset(sources);
  const close = () => (saving ? undefined : detailsChanged || cover ? setAsking('discard') : onClose());

  const save = async (change: BookChange) => {
    setSaving(true);
    setError('');
    try {
      await onSave(change);
      onClose();
    } catch (e: any) {
      setError(e?.message || String(e));
      setSaving(false);
      throw e;
    }
  };

  const query = {
    title: form.title,
    author: split(form.authors, '&').filter((a) => a !== 'Unknown Author')[0] || '',
    isbn: form.isbn,
    language: form.language,
  };
  const saveForm = () =>
    void save({ ...(detailsChanged ? { details: fromForm(form) } : {}), ...(cover ? { cover } : {}) }).catch(() => undefined);

  const picker = picking && (
    <CoverPicker
      query={query}
      currentUrl={newCoverUrl || coverUrl}
      onReadBookCover={onReadBookCover}
      onPick={async (picked) => {
        if (coverOnly) return save({ cover: picked });
        setCover(picked);
        setPicking(false);
      }}
      onClose={coverOnly ? onClose : () => setPicking(false)}
    />
  );
  if (coverOnly) return picker || null;

  const text = (key: keyof Form, name: string, hint?: string, extra: React.InputHTMLAttributes<HTMLInputElement> = {}) => (
    <div>
      <label className={label} htmlFor={`edit-${key}`}>{name}</label>
      <input
        id={`edit-${key}`}
        value={form[key]}
        onChange={(e) => setForm({ ...form, [key]: e.target.value })}
        className={field}
        aria-describedby={hint ? `edit-${key}-hint` : undefined}
        {...extra}
      />
      {hint && <p id={`edit-${key}-hint`} className="mt-1 text-xs text-slate-500 dark:text-slate-400">{hint}</p>}
    </div>
  );

  return (
    <>
      <Panel title="Edit Details" onClose={close}>
        <div className="flex items-center justify-between px-5 pt-3">
          <h3 className="text-lg font-semibold">Edit Details</h3>
          <button onClick={close} aria-label="Close" className={closeButton}><X className="h-5 w-5" /></button>
        </div>
        <form
          id="edit-book"
          onSubmit={(e) => {
            e.preventDefault();
            const pairs = detailsChanged ? findDuplicates([{ id: sources.entry.id, details: fromForm(form) }]) : [];
            if (pairs.length > 0) setDuplicates(pairs);
            else saveForm();
          }}
          className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain px-5 pb-6 pt-2"
        >
          <div className="flex items-end gap-4">
            {newCoverUrl || coverUrl ? (
              <img src={newCoverUrl || coverUrl} alt="Cover" className="w-28 rounded-lg shadow" />
            ) : (
              <span className="flex aspect-[2/3] w-28 items-center justify-center rounded-lg bg-slate-100 dark:bg-slate-800"><BookOpen className="h-8 w-8 text-slate-400" /></span>
            )}
            <div className="flex flex-col gap-2">
              <button type="button" onClick={() => setFinding(true)} className={secondaryButton}><Search className="h-4 w-4" /> Find Details</button>
              <button type="button" onClick={() => setPicking(true)} className={secondaryButton}><Image className="h-4 w-4" /> Find Cover</button>
            </div>
          </div>
          {text('title', 'Title', undefined, { required: true })}
          {text('authors', 'Authors', 'Separate authors with &')}
          <div className="grid grid-cols-[1fr_6rem] gap-3">
            {text('series', 'Series')}
            {text('series_index', 'Number', undefined, { inputMode: 'decimal', disabled: !form.series.trim() })}
          </div>
          {text('tags', 'Tags', 'Separate tags with commas')}
          <div className="grid grid-cols-[7rem_1fr] gap-3">
            {text('language', 'Language', undefined, { placeholder: 'en' })}
            {text('isbn', 'ISBN')}
          </div>
          <div>
            <label className={label} htmlFor="edit-description">Description</label>
            <textarea
              id="edit-description"
              rows={6}
              value={form.description}
              onChange={(e) => setForm({ ...form, description: e.target.value })}
              className={field}
            />
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            The book file itself is not changed. KOReader picks up the new details when you next open the book there; a
            field you leave empty goes back to what the book file says.
          </p>
          {(reset.details || reset.cover) && (
            <button type="button" onClick={() => setAsking('reset')} className={`${linkButton} inline-flex items-center gap-1.5`}>
              <RotateCcw className="h-3.5 w-3.5" /> Undo All Edits to This Book
            </button>
          )}
        </form>

        <div className="border-t border-slate-200 px-5 pt-4 pb-[max(1rem,env(safe-area-inset-bottom))] dark:border-slate-800">
          {error && <p role="alert" className="mb-3 text-sm text-rose-600 dark:text-rose-300">{error}</p>}
          {duplicates.length > 0 ? (
            <DuplicateWarning pairs={duplicates} saving={saving} onKeep={() => setDuplicates([])} onSave={saveForm} />
          ) : asking ? (
            <div role="alertdialog" aria-label={asking === 'reset' ? 'Undo all edits?' : 'Discard changes?'}>
              <p className="mb-3 text-sm">
                {asking === 'reset'
                  ? 'Go back to the details and cover this book had before it was edited?'
                  : 'Discard your changes?'}
              </p>
              <div className="flex justify-end gap-2">
                <button autoFocus onClick={() => setAsking(null)} disabled={saving} className={secondaryButton}>Keep Editing</button>
                <button
                  disabled={saving}
                  onClick={() =>
                    asking === 'discard'
                      ? onClose()
                      : void save({
                          ...(reset.details ? { details: null } : {}),
                          ...(reset.cover ? { cover: null } : {}),
                        }).catch(() => undefined)
                  }
                  className={primaryButton}
                >
                  {asking === 'reset' ? 'Undo All Edits' : 'Discard'}
                </button>
              </div>
            </div>
          ) : (
            <div className="flex justify-end gap-2">
              <button onClick={close} disabled={saving} className={secondaryButton}>Cancel</button>
              <button type="submit" form="edit-book" disabled={saving || (!detailsChanged && !cover) || !form.title.trim()} className={primaryButton}>
                {saving ? 'Saving...' : 'Save'}
              </button>
            </div>
          )}
        </div>
      </Panel>
      {picker}
      {finding && (
        <FindDetails
          query={query}
          current={fromForm(form)}
          onUse={(details) => {
            setForm(toForm(details));
            setFinding(false);
          }}
          onClose={() => setFinding(false)}
        />
      )}
    </>
  );
};
