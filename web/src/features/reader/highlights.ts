import { AnnotationRecord } from '../../cloud/types';

/** KOReader's color names, so a highlight keeps its color on the e-reader. */
export const HIGHLIGHT_COLORS = [
  { name: 'yellow', css: '#facc15' },
  { name: 'green', css: '#4ade80' },
  { name: 'blue', css: '#60a5fa' },
  { name: 'red', css: '#f87171' },
  { name: 'purple', css: '#c084fc' },
] as const;

const EXTRA_COLORS: Record<string, string> = {
  orange: '#fb923c',
  olive: '#a3a830',
  cyan: '#22d3ee',
  gray: '#9ca3af',
};

export function colorCss(name?: string | null): string {
  return HIGHLIGHT_COLORS.find((c) => c.name === name)?.css || EXTRA_COLORS[name || ''] || '#facc15';
}

const LAST_COLOR_KEY = 'nimbus_highlight_color_v1';

/** The color new highlights get: the one picked last. */
export function lastColor(): string {
  try {
    const saved = localStorage.getItem(LAST_COLOR_KEY);
    if (HIGHLIGHT_COLORS.some((c) => c.name === saved)) return saved!;
  } catch {
    /* Storage can be blocked. */
  }
  return 'yellow';
}

export function rememberColor(name: string) {
  try {
    localStorage.setItem(LAST_COLOR_KEY, name);
  } catch {
    /* Storage can be blocked. */
  }
}

export function cleanText(text: string): string {
  return (text || '').replace(/­/g, '').replace(/\s+/g, ' ').trim();
}

export interface Occurrence {
  startChunk: number;
  startOffset: number;
  endChunk: number;
  endOffset: number;
}

const IGNORED = /[\s­]/;

/**
 * Finds `needle` in text that is split into chunks (DOM text nodes). Whitespace and soft hyphens
 * are ignored, since every reader breaks lines and words its own way.
 */
export function findOccurrences(chunks: string[], needle: string): Occurrence[] {
  const target = Array.from(needle || '').filter((c) => !IGNORED.test(c)).join('');
  if (!target) return [];
  let haystack = '';
  const at: [number, number][] = [];
  chunks.forEach((chunk, c) => {
    for (let i = 0; i < chunk.length; i++) {
      if (IGNORED.test(chunk[i])) continue;
      haystack += chunk[i];
      at.push([c, i]);
    }
  });
  const found: Occurrence[] = [];
  for (let i = haystack.indexOf(target); i !== -1; i = haystack.indexOf(target, i + target.length)) {
    const [startChunk, startOffset] = at[i];
    const [endChunk, endOffset] = at[i + target.length - 1];
    found.push({ startChunk, startOffset, endChunk, endOffset: endOffset + 1 });
  }
  return found;
}

/** The ranges under `root` that read as `text`. */
export function findTextRanges(root: Node, text: string): Range[] {
  const doc = root.ownerDocument!;
  const walker = doc.createTreeWalker(root, 4 /* NodeFilter.SHOW_TEXT */);
  const nodes: Text[] = [];
  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    if (!node.parentElement?.closest('script, style')) nodes.push(node);
  }
  return findOccurrences(
    nodes.map((n) => n.data),
    text,
  ).map((o) => {
    const range = doc.createRange();
    range.setStart(nodes[o.startChunk], o.startOffset);
    range.setEnd(nodes[o.endChunk], o.endOffset);
    return range;
  });
}

/** KOReader's EPUB positions name the spine item: "/body/DocFragment[4]/..." is the fourth. */
export function sectionFromXPointer(pos?: string | null): number | null {
  const m = /^\/body\/DocFragment(?:\[(\d+)\])?\//.exec(pos || '');
  return m ? Number(m[1] || 1) - 1 : null;
}

/** The element a KOReader position points into, when its path matches this document. */
export function elementFromXPointer(doc: Document, pos?: string | null): Element | null {
  const path = /^\/body\/DocFragment(?:\[\d+\])?\/body\/(.*)$/.exec(pos || '')?.[1];
  if (path === undefined) return null;
  let el: Element | null = doc.body || doc.querySelector('body');
  for (const step of path.split('/')) {
    if (!el || step.startsWith('text()')) break;
    const m = /^([\w-]+)(?:\[(\d+)\])?(?:\.\d+)?$/.exec(step);
    if (!m) return null;
    el = Array.from(el.children).filter((c) => c.localName === m[1])[Number(m[2] || 1) - 1] || null;
  }
  return el;
}

/** Which of several matches a record means, or null when there is no telling. */
export function pickRange(ranges: Range[], ann: AnnotationRecord): Range | null {
  if (ranges.length <= 1) return ranges[0] || null;
  if (ann.text_index != null && ranges[ann.text_index]) return ranges[ann.text_index];
  const el = ranges[0] && elementFromXPointer(ranges[0].startContainer.ownerDocument!, ann.pos0);
  const inside = el ? ranges.filter((r) => el.contains(r.startContainer)) : [];
  return inside.length === 1 ? inside[0] : null;
}

/** Highlights and notes to show; bookmarks have no passage to mark. */
export function visibleHighlights(annotations: AnnotationRecord[]): AnnotationRecord[] {
  return annotations
    .filter((a) => !a.deleted && a.type !== 'bookmark' && cleanText(a.text))
    .sort((a, b) => (a.percent || 0) - (b.percent || 0) || a.created_at - b.created_at);
}

/** A changed copy that wins over the version it was made from. */
export function reviseAnnotation(
  ann: AnnotationRecord,
  changes: Partial<AnnotationRecord>,
  now = Math.floor(Date.now() / 1000),
): AnnotationRecord {
  const next = { ...ann, ...changes, updated_at: Math.max(now, ann.updated_at + 1) };
  if (!next.deleted && next.type !== 'bookmark') next.type = next.note ? 'note' : 'highlight';
  return next;
}

export function upsertAnnotation(list: AnnotationRecord[], ann: AnnotationRecord): AnnotationRecord[] {
  return [...list.filter((a) => a.id !== ann.id), ann];
}

/**
 * Chrome on Android selects the word under a plain tap to offer a web search ("Touch to Search").
 * Cancelling the click stops that. Long presses still select text.
 */
export function cancelTouchToSearch(e: { target: EventTarget | null; preventDefault: () => void }) {
  // Cancelling these would stop them working. Chrome does not search from them anyway.
  if ((e.target as Element | null)?.closest?.('summary, label, input, select, textarea, button, audio, video')) return;
  e.preventDefault();
}
