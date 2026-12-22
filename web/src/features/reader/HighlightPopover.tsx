import React, { useState } from 'react';
import { BookOpen, Copy, Highlighter, LucideIcon, Palette, StickyNote, Trash2 } from 'lucide-react';
import { HIGHLIGHT_COLORS, colorCss } from './highlights';
import { Anchor, popoverTop } from './popoverPlacement';

interface Props {
  anchor: Anchor;
  /** The highlight's color, or the one a new highlight will get. */
  color?: string | null;
  note?: string | null;
  /** Opens on the colors, for a highlight that was only just made. */
  picking?: boolean;
  /** For a fresh selection. */
  onHighlight?: () => void;
  onCopy?: () => void;
  /** For a saved highlight. */
  onColor?: (color: string) => void;
  onDelete?: () => void;
  onNote: (note: string) => void;
  onLookUp: () => void;
}

const WIDTH = 320;

const Action: React.FC<{ icon: LucideIcon; label: string; tint?: string; onClick: () => void }> = ({
  icon: Icon,
  label,
  tint,
  onClick,
}) => (
  <button
    onClick={onClick}
    className="flex h-14 flex-1 flex-col items-center justify-center gap-1 rounded-lg text-xs font-medium hover:bg-slate-800"
  >
    <Icon className="h-5 w-5" style={{ color: tint }} />
    {label}
  </button>
);

export const HighlightPopover: React.FC<Props> = (props) => {
  const { anchor, color, note } = props;
  const [view, setView] = useState<'actions' | 'colors' | 'note'>(props.picking ? 'colors' : 'actions');
  const [draft, setDraft] = useState(note || '');

  const left = Math.max(8, Math.min(window.innerWidth - WIDTH - 8, anchor.x - WIDTH / 2));
  const height = { actions: note ? 122 : 66, colors: 50, note: 134 }[view];
  // On a touch screen a selection also has the phone's own toolbar beside it.
  const [touch] = useState(() => window.matchMedia('(pointer: coarse)').matches);
  // The keyboard takes the lower half of the screen, and the phone's toolbar goes away.
  const top = touch && view === 'note' ? 8 : popoverTop(anchor, height, window.innerHeight, touch);

  return (
    <div
      role="dialog"
      aria-label="Highlight"
      style={{ left, top, width: WIDTH }}
      // Keeps the text selected while a button is pressed.
      onMouseDown={(e) => {
        if (!(e.target instanceof HTMLTextAreaElement)) e.preventDefault();
      }}
      className="fixed z-50 rounded-xl border border-slate-700/60 bg-slate-900 p-1 text-slate-100 shadow-2xl"
    >
      {view === 'actions' && (
        <>
          <div className="flex">
            <Action icon={BookOpen} label="Look up" onClick={props.onLookUp} />
            {props.onHighlight && (
              <Action icon={Highlighter} label="Highlight" tint={colorCss(color)} onClick={props.onHighlight} />
            )}
            {props.onColor && (
              <Action icon={Palette} label="Color" tint={colorCss(color)} onClick={() => setView('colors')} />
            )}
            <Action icon={StickyNote} label="Note" onClick={() => setView('note')} />
            {props.onCopy && <Action icon={Copy} label="Copy" onClick={props.onCopy} />}
            {props.onDelete && <Action icon={Trash2} label="Delete" tint="#fb7185" onClick={props.onDelete} />}
          </div>
          {note && <p className="m-1 max-h-12 overflow-auto px-2 text-xs text-slate-300">{note}</p>}
        </>
      )}

      {view === 'colors' && (
        <div className="flex items-center justify-between px-2">
          <span className="text-xs text-slate-400">Color</span>
          {HIGHLIGHT_COLORS.map((c) => (
            <button
              key={c.name}
              onClick={() => props.onColor?.(c.name)}
              aria-label={c.name}
              aria-pressed={color === c.name}
              title={c.name}
              className="flex h-10 w-11 items-center justify-center"
            >
              <span
                style={{ backgroundColor: c.css }}
                className={`h-5 w-5 rounded-full ${color === c.name ? 'ring-2 ring-white ring-offset-2 ring-offset-slate-900' : ''}`}
              />
            </button>
          ))}
        </div>
      )}

      {view === 'note' && (
        <div className="p-1">
          <textarea
            autoFocus
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) props.onNote(draft.trim());
            }}
            placeholder="Add a note..."
            className="h-20 w-full resize-none rounded-lg border border-slate-700 bg-slate-950 p-2 text-xs focus:border-emerald-500 focus:outline-none"
          />
          <div className="flex justify-end">
            <button
              onClick={() => props.onNote(draft.trim())}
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
