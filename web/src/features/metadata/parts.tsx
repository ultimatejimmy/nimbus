import React, { useEffect, useRef } from 'react';
import { coverThumbnail } from '../../sync/bookFileDetails';
import { primaryButton, secondaryButton } from '../library/FolderParts';

export const field =
  'w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-base text-slate-900 focus:border-emerald-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 sm:text-sm';
export const label = 'mb-1 block text-xs font-medium text-slate-600 dark:text-slate-400';
export const closeButton =
  '-mr-2 inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100';
export const linkButton =
  'text-sm font-medium text-emerald-700 hover:underline disabled:opacity-50 dark:text-emerald-400';

/** A cover ready to save: a large copy for e-readers and a small one for the library. */
export interface PickedCover {
  full: Blob;
  thumb: Blob;
}

const FULL_WIDTH = 1200;

export async function prepareCover(image: Blob): Promise<PickedCover> {
  try {
    const [full, thumb] = await Promise.all([coverThumbnail(image, FULL_WIDTH), coverThumbnail(image)]);
    return { full, thumb };
  } catch {
    throw new Error('This picture could not be read. Try a JPEG or PNG.');
  }
}

/** Keeps the page behind still, moves the focus in and back out, and keeps Tab inside. */
export function useDialog(onEscape: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  const escape = useRef(onEscape);
  escape.current = onEscape;
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    ref.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      // With one dialog over another, only the one holding the focus reacts.
      if (!ref.current?.contains(document.activeElement)) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        escape.current();
      } else if (e.key === 'Tab') {
        const items = Array.from(
          ref.current.querySelectorAll<HTMLElement>('a[href], button:not(:disabled), input:not(:disabled), select, textarea'),
        ).filter((el) => el.offsetParent !== null);
        const [first, last] = [items[0], items[items.length - 1]];
        const at = document.activeElement;
        if (e.shiftKey && (at === first || at === ref.current)) {
          e.preventDefault();
          last?.focus();
        } else if (!e.shiftKey && at === last) {
          e.preventDefault();
          first?.focus();
        }
      }
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = overflow;
      before?.focus?.();
    };
  }, []);
  return ref;
}

export const split = (text: string, by: string) =>
  Array.from(new Set(text.split(by).map((s) => s.trim()).filter(Boolean)));

/** Asks before a save that would make two books look like one. */
export const DuplicateWarning: React.FC<{ pairs: [string, string][]; saving: boolean; onKeep: () => void; onSave: () => void }> = ({ pairs, saving, onKeep, onSave }) => (
  <div role="alertdialog" aria-label="These will look like the same book">
    <p className="text-sm font-semibold">These will look like the same book</p>
    <ul className="my-2 max-h-32 space-y-1 overflow-y-auto text-sm">
      {pairs.map(([a, b], i) => <li key={i} className="break-words">“{a}” and “{b}”</li>)}
    </ul>
    <p className="mb-3 text-sm text-slate-600 dark:text-slate-400">
      Older versions of the Nimbus plugin for KOReader remove one of two books that share an ISBN, or an author and a
      title up to the colon or bracket. If any of your devices has one, change the title or ISBN first.
    </p>
    <div className="flex justify-end gap-2">
      <button type="button" autoFocus onClick={onKeep} disabled={saving} className={secondaryButton}>Keep Editing</button>
      <button type="button" onClick={onSave} disabled={saving} className={primaryButton}>{saving ? 'Saving...' : 'Save Anyway'}</button>
    </div>
  </div>
);

/** A form at the right-hand side, or over the whole screen on a phone. */
export const Panel: React.FC<{ title: string; onClose: () => void; children: React.ReactNode }> = ({ title, onClose, children }) => {
  const ref = useDialog(onClose);
  return (
    <div className="fixed inset-0 z-50 !mt-0 flex justify-end bg-slate-950/50" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        className="flex h-full w-full flex-col dark:[color-scheme:dark] bg-white shadow-2xl outline-none dark:bg-slate-900 sm:max-w-md sm:border-l sm:border-slate-200 sm:dark:border-slate-800"
      >
        {children}
      </div>
    </div>
  );
};
