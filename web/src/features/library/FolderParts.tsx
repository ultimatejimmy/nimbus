import React, { useState } from 'react';
import { Check, Folder, FolderInput, Pencil, Trash2, X } from 'lucide-react';
import { ProgressRecord } from '../../cloud/types';
import { baseName, FolderListing, pasteBlocker } from '../../sync/folders';
import { LibraryFolders, PendingConflict } from './useLibraryFolders';
import { BookCatalogEntry } from '../../cloud/types';

export const secondaryButton =
  'inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-medium text-slate-700 transition hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800';
export const primaryButton =
  'inline-flex items-center justify-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-emerald-500 disabled:opacity-50 dark:bg-button dark:text-on-button dark:hover:bg-button dark:hover:brightness-110';
export const cardButton =
  'rounded p-1 text-slate-500 hover:bg-slate-100 hover:text-slate-900 disabled:opacity-40 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-200';

export function describeItems(folders: number, books: number): string {
  const parts: string[] = [];
  if (folders > 0) parts.push(`${folders} folder(s)`);
  if (books > 0 || folders === 0) parts.push(`${books} book(s)`);
  return parts.join(', ');
}

export const SelectMark: React.FC<{ selected: boolean }> = ({ selected }) => (
  <span
    className={`absolute left-2 top-2 z-10 flex h-6 w-6 items-center justify-center rounded-full border shadow ${
      selected ? 'border-emerald-500 bg-emerald-500 text-white' : 'border-white/80 bg-slate-900/60 text-transparent'
    }`}
  >
    <Check className="h-3.5 w-3.5" />
  </span>
);

export const Modal: React.FC<{ title: string; children: React.ReactNode }> = ({ title, children }) => (
  <div className="fixed inset-0 z-50 !mt-0 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-sm">
    <div
      role="dialog"
      aria-modal="true"
      aria-label={title}
      className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-xl dark:border-slate-800 dark:bg-slate-900"
    >
      <h3 className="break-words text-lg font-semibold text-slate-900 dark:text-slate-100">{title}</h3>
      {children}
    </div>
  </div>
);

interface FolderCardProps {
  folder: FolderListing['folders'][number];
  coverUrls: Record<string, string>;
  selecting: boolean;
  selected: boolean;
  busy: boolean;
  canPaste: boolean;
  onOpen: () => void;
  onPaste: () => void;
  onCut: () => void;
  onRename: () => void;
  onDelete: () => void;
}

export const FolderCard: React.FC<FolderCardProps> = (p) => {
  const covers = p.folder.books.map((b) => p.coverUrls[b.id]).filter(Boolean).slice(0, 4);
  return (
    <div
      className={`flex flex-col overflow-hidden rounded-xl border bg-white transition dark:bg-slate-900/70 ${
        p.selected
          ? 'border-emerald-500 ring-2 ring-emerald-500/70 dark:border-emerald-400'
          : 'border-slate-200 hover:border-slate-300 dark:border-slate-800 dark:hover:border-slate-700'
      }`}
    >
      <button
        type="button"
        onClick={p.onOpen}
        aria-label={p.selecting ? `Select folder ${p.folder.name}` : `Open folder ${p.folder.name}`}
        className="relative aspect-[2/3] overflow-hidden bg-slate-100 dark:bg-slate-800"
      >
        {p.selecting && <SelectMark selected={p.selected} />}
        {covers.length > 0 && (
          <div className="grid h-full grid-cols-2 grid-rows-2 gap-0.5">
            {covers.map((url, i) => (
              <img key={i} src={url} alt="" className="h-full w-full object-cover" />
            ))}
          </div>
        )}
        <span className="absolute inset-0 flex items-center justify-center">
          <span className="rounded-full bg-white/90 p-3 shadow dark:bg-slate-900/90">
            <Folder className="h-8 w-8 text-emerald-600 dark:text-emerald-400" />
          </span>
        </span>
      </button>
      <div className="flex flex-1 flex-col justify-between p-3">
        <h3 className="line-clamp-2 break-words text-sm font-medium text-slate-900 dark:text-slate-100">
          {p.folder.name}
        </h3>
        <div className="mt-3 flex items-center justify-between gap-1 text-xs text-slate-500 dark:text-slate-400">
          <span>{p.folder.books.length === 0 ? 'Empty' : `${p.folder.books.length} book(s)`}</span>
          {!p.selecting && (
            <div className="flex items-center gap-1">
              {p.canPaste && (
                <button
                  disabled={p.busy}
                  onClick={p.onPaste}
                  className="rounded bg-emerald-500/15 p-1 text-emerald-700 hover:bg-emerald-500/30 disabled:opacity-40 dark:text-emerald-300"
                  title="Move into this folder"
                >
                  <FolderInput className="h-3.5 w-3.5" />
                </button>
              )}
              <button disabled={p.busy} onClick={p.onCut} className={cardButton} title="Move">
                <FolderInput className="h-3.5 w-3.5" />
              </button>
              <button disabled={p.busy} onClick={p.onRename} className={cardButton} title="Rename folder">
                <Pencil className="h-3.5 w-3.5" />
              </button>
              <button disabled={p.busy} onClick={p.onDelete} className={cardButton} title="Delete folder">
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

/** The bar shown while something is on the clipboard. */
export const PasteBar: React.FC<{ folders: LibraryFolders; books: BookCatalogEntry[] }> = ({ folders, books }) => {
  const { clipboard, dir } = folders;
  if (!clipboard) return null;
  const items = clipboard.items.filter((i) => i.kind === 'folder' || books.some((b) => b.id === i.id));
  if (items.length === 0) return null;
  const folderCount = items.filter((i) => i.kind === 'folder').length;
  const blocker = pasteBlocker(items, books, dir);
  const names = items
    .map((i) => (i.kind === 'folder' ? baseName(i.path) : books.find((b) => b.id === i.id)!.title))
    .join(', ');
  const subtitle =
    blocker === 'inside'
      ? 'A folder cannot be moved into itself.'
      : blocker === 'same'
        ? 'These are already in this folder.'
        : `From ${baseName(clipboard.sourceDir) || 'Library'}: ${names}`;

  return (
    <div className="sticky bottom-3 z-20 flex flex-wrap items-center gap-3 rounded-xl border-2 border-emerald-500 bg-white p-3 shadow-lg dark:bg-slate-900">
      <FolderInput className="h-5 w-5 shrink-0 text-emerald-600 dark:text-emerald-400" />
      <div className="min-w-0 flex-1">
        <p className="text-sm font-semibold">Moving {describeItems(folderCount, items.length - folderCount)}</p>
        <p className="line-clamp-2 text-xs text-slate-500 dark:text-slate-400">{subtitle}</p>
      </div>
      <button disabled={folders.busy || blocker !== null} onClick={() => folders.paste(dir)} className={primaryButton}>
        <FolderInput className="h-4 w-4" />
        {folders.working ? 'Moving...' : 'Move here'}
      </button>
      <button disabled={folders.working} onClick={folders.clearClipboard} className={cardButton} title="Cancel move">
        <X className="h-4 w-4" />
      </button>
    </div>
  );
};

export const NameDialog: React.FC<{
  title: string;
  initial: string;
  okText: string;
  onCancel: () => void;
  /** Returns an error to show, or null once accepted. */
  onSubmit: (name: string) => string | null;
}> = ({ title, initial, okText, onCancel, onSubmit }) => {
  const [name, setName] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  return (
    <Modal title={title}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          setError(onSubmit(name));
        }}
      >
        <input
          autoFocus
          value={name}
          onChange={(e) => {
            setName(e.target.value);
            setError(null);
          }}
          aria-label="Folder name"
          placeholder="Folder name"
          className="mt-3 w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-900 focus:border-emerald-500 focus:outline-none dark:border-slate-800 dark:bg-slate-950 dark:text-slate-100"
        />
        {error && <p className="mt-2 text-xs text-rose-600 dark:text-rose-400">{error}</p>}
        <div className="mt-6 flex justify-end gap-3">
          <button type="button" onClick={onCancel} className={secondaryButton}>
            Cancel
          </button>
          <button type="submit" disabled={!name.trim()} className={primaryButton}>
            {okText}
          </button>
        </div>
      </form>
    </Modal>
  );
};

/** Asks what to do about one taken name. */
export const ConflictDialog: React.FC<{
  pending: PendingConflict;
  progressByBook: Record<string, ProgressRecord>;
}> = ({ pending, progressByBook }) => {
  const [applyToAll, setApplyToAll] = useState(false);
  const { conflict, remaining, dest, reply } = pending;
  const answer = (choice: 'keep' | 'replace' | 'skip' | 'cancel') => reply({ choice, applyToAll });
  const box = (heading: string, book: BookCatalogEntry) => {
    const percent = progressByBook[book.id]?.percent || 0;
    return (
      <div className="min-w-0 flex-1 rounded-lg border border-slate-200 p-2 text-xs dark:border-slate-700">
        <p className="font-semibold">{heading}</p>
        <p className="truncate text-slate-500 dark:text-slate-400">{book.title}</p>
        <p>
          {book.size_bytes < 1048576
            ? `${Math.ceil((book.size_bytes || 0) / 1024)} KB`
            : `${(book.size_bytes / 1048576).toFixed(1)} MB`}
        </p>
        <p>{percent > 0 ? `${Math.round(percent * 100)}% read` : 'Not started'}</p>
      </div>
    );
  };

  return (
    <Modal title={`“${conflict.name}” is already here`}>
      <p className="mt-2 text-sm text-slate-600 dark:text-slate-400">
        {baseName(dest) || 'Library'} has something with the same name.
      </p>
      {conflict.canReplace && conflict.incoming && conflict.existing && (
        <>
          <div className="mt-3 flex gap-2">
            {box('Moving', conflict.incoming)}
            {box('Already there', conflict.existing)}
          </div>
          <p className="mt-2 text-xs text-rose-600 dark:text-rose-400">
            Replace permanently deletes the book already there from Nimbus Cloud.
          </p>
        </>
      )}
      {remaining > 0 && (
        <label className="mt-3 flex items-center gap-2 text-sm">
          <input type="checkbox" checked={applyToAll} onChange={(e) => setApplyToAll(e.target.checked)} />
          Do the same for the other {remaining}
        </label>
      )}
      <div className="mt-4 flex flex-col gap-2">
        <button onClick={() => answer('keep')} className={primaryButton}>
          Keep both (rename the moved one)
        </button>
        <div className="flex gap-2">
          {conflict.canReplace && (
            <button onClick={() => answer('replace')} className={`${secondaryButton} flex-1`}>
              Replace
            </button>
          )}
          <button onClick={() => answer('skip')} className={`${secondaryButton} flex-1`}>
            Skip
          </button>
        </div>
        <button onClick={() => answer('cancel')} className={secondaryButton}>
          Cancel move
        </button>
      </div>
    </Modal>
  );
};
