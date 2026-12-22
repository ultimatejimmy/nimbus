import React, { useState } from 'react';
import { BookA, Copy, StickyNote, Trash2 } from 'lucide-react';
import { HIGHLIGHT_COLORS } from './highlights';
import { Anchor, popoverTop } from './popoverPlacement';

interface Props {
  anchor: Anchor;
  color?: string | null;
  note?: string | null;
  /** Set for a saved highlight; a fresh selection has nothing to delete yet. */
  onDelete?: () => void;
  onColor: (color: string) => void;
  onNote: (note: string) => void;
  onCopy: () => void;
  onLookUp?: () => void;
}

const WIDTH = 320;

export const HighlightPopover: React.FC<Props> = ({ anchor, color, note, onDelete, onColor, onNote, onCopy, onLookUp }) => {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(note || '');

  const left = Math.max(8, Math.min(window.innerWidth - WIDTH - 8, anchor.x - WIDTH / 2));
  const height = editing ? 170 : note ? 100 : 52;
  // A fresh selection on a touch screen also has the phone's own toolbar beside it.
  const [phoneToolbar] = useState(() => !onDelete && window.matchMedia('(pointer: coarse)').matches);
  // The keyboard takes the lower half of the screen, and the phone's toolbar goes away.
  const top = phoneToolbar && editing ? 8 : popoverTop(anchor, height, window.innerHeight, phoneToolbar);

  return (
    <div
      role="dialog"
      aria-label="Highlight"
      style={{ left, top, width: WIDTH }}
      // Keeps the text selected while a button is pressed.
      onMouseDown={(e) => {
        if (!(e.target instanceof HTMLTextAreaElement)) e.preventDefault();
      }}
      className="fixed z-50 rounded-xl border border-slate-700/60 bg-slate-900 p-2 text-slate-100 shadow-2xl"
    >
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-1.5">
          {HIGHLIGHT_COLORS.map((c) => (
            <button
              key={c.name}
              onClick={() => onColor(c.name)}
              aria-label={`Highlight ${c.name}`}
              title={c.name}
              style={{ backgroundColor: c.css }}
              className={`h-7 w-7 rounded-full ${color === c.name ? 'ring-2 ring-white ring-offset-2 ring-offset-slate-900' : ''}`}
            />
          ))}
        </div>
        <div className="flex items-center">
          {onLookUp && (
            <button onClick={onLookUp} className="rounded-lg p-2 hover:bg-slate-800" title="Look up or translate">
              <BookA className="h-4 w-4" />
            </button>
          )}
          <button onClick={() => setEditing((v) => !v)} className="rounded-lg p-2 hover:bg-slate-800" title="Note">
            <StickyNote className="h-4 w-4" />
          </button>
          <button onClick={onCopy} className="rounded-lg p-2 hover:bg-slate-800" title="Copy text">
            <Copy className="h-4 w-4" />
          </button>
          {onDelete && (
            <button onClick={onDelete} className="rounded-lg p-2 text-rose-400 hover:bg-slate-800" title="Delete highlight">
              <Trash2 className="h-4 w-4" />
            </button>
          )}
        </div>
      </div>

      {!editing && note && <p className="mt-2 max-h-12 overflow-auto px-1 text-xs text-slate-300">{note}</p>}

      {editing && (
        <div className="mt-2">
          <textarea
            autoFocus
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) onNote(draft.trim());
            }}
            placeholder="Add a note..."
            className="h-20 w-full resize-none rounded-lg border border-slate-700 bg-slate-950 p-2 text-xs focus:border-emerald-500 focus:outline-none"
          />
          <div className="flex justify-end">
            <button
              onClick={() => onNote(draft.trim())}
              className="rounded-lg bg-emerald-600 px-3 py-1 text-xs font-semibold text-white hover:bg-emerald-500"
            >
              Save note
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
