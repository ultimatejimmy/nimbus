import { RefObject, useCallback, useEffect, useRef, useState } from 'react';
import { AnnotationRecord } from '../../cloud/types';
import { annotationId } from '../../sync/hasher';
import type { Anchor } from './popoverPlacement';
import type { PdfSelection } from './PdfPage';
import {
  cleanText,
  colorCss,
  findTextRanges,
  lastColor,
  pickRange,
  rememberColor,
  reviseAnnotation,
  sectionFromXPointer,
  visibleHighlights,
} from './highlights';

interface Selection {
  text: string;
  anchor: Anchor;
  cfi?: string;
  page?: number;
  textIndex?: number;
  clear: () => void;
}

type Open = { kind: 'selection'; selection: Selection } | { kind: 'saved'; id: string; anchor: Anchor; picking?: boolean };

interface Options {
  bookId: string;
  annotations: AnnotationRecord[];
  onSave: (ann: AnnotationRecord) => void;
  viewRef: RefObject<any>;
  pdfPage: number | null;
  percent: number;
  chapter: string;
  onLookUp: (term: string) => void;
}

/** A range inside the book's frame, as viewport coordinates of the outer page. */
function anchorFor(range: Range): Anchor {
  const rect = range.getBoundingClientRect();
  const frame = range.startContainer.ownerDocument?.defaultView?.frameElement?.getBoundingClientRect();
  const dx = frame?.left || 0;
  const dy = frame?.top || 0;
  return { x: rect.left + rect.width / 2 + dx, top: rect.top + dy, bottom: rect.bottom + dy };
}

/**
 * Making, drawing and editing highlights. EPUB-like books are drawn through foliate's overlay;
 * PDF pages draw their own and report selections and clicks here.
 */
export function useHighlights(options: Options) {
  const [open, setOpen] = useState<Open | null>(null);
  const latest = useRef(options);
  latest.current = options;
  const openRef = useRef(open);
  openRef.current = open;
  // What is on the page now: CFI -> record id.
  const drawn = useRef(new Map<string, string>());
  // Where a record without a CFI was found: record id -> CFI.
  const located = useRef(new Map<string, string>());

  /** The CFI to draw a record at, if its section is among those loaded. */
  const cfiFor = (view: any, ann: AnnotationRecord): string | null => {
    if (ann.cfi_range) return ann.cfi_range;
    const known = located.current.get(ann.id);
    if (known) return known;
    const section = sectionFromXPointer(ann.pos0);
    const fractions: number[] = view.getSectionFractions?.() || [];
    for (const { doc, index } of view.renderer?.getContents?.() || []) {
      if (!doc?.body) continue;
      if (section != null) {
        if (index !== section) continue;
      } else if (
        // Without a position, only look near the saved percentage.
        ann.percent != null &&
        fractions.length > index + 1 &&
        (ann.percent < fractions[index] - 0.05 || ann.percent > fractions[index + 1] + 0.05)
      ) {
        continue;
      }
      const range = pickRange(findTextRanges(doc.body, ann.text), ann);
      if (range) {
        const cfi = view.getCFI(index, range);
        located.current.set(ann.id, cfi);
        return cfi;
      }
    }
    return null;
  };

  const redraw = async () => {
    const view = latest.current.viewRef.current;
    if (!view?.addAnnotation || latest.current.pdfPage != null) return;
    const wanted = new Map<string, AnnotationRecord>();
    for (const ann of visibleHighlights(latest.current.annotations)) {
      const cfi = cfiFor(view, ann);
      if (cfi) wanted.set(cfi, ann);
    }
    const stale = [...drawn.current.keys()].filter((cfi) => !wanted.has(cfi));
    drawn.current = new Map([...wanted].map(([cfi, ann]) => [cfi, ann.id]));
    for (const value of stale) await view.deleteAnnotation({ value }).catch(() => {});
    for (const [value, ann] of wanted) {
      await view
        .addAnnotation({ value, color: colorCss(ann.color), drawer: ann.drawer })
        .catch((e: unknown) => console.warn('Could not draw highlight', e));
    }
  };

  useEffect(() => {
    void redraw();
  }, [options.annotations]);

  const attach = (view: any) => {
    view.addEventListener('draw-annotation', async (e: any) => {
      const { draw, annotation } = e.detail;
      const { Overlayer } = await import('foliate-js/overlayer.js');
      const style =
        annotation.drawer === 'underscore'
          ? Overlayer.underline
          : annotation.drawer === 'strikeout'
            ? Overlayer.strikethrough
            : Overlayer.highlight;
      draw(style, { color: annotation.color });
    });
    // A section's overlay is attached just after this event.
    view.addEventListener('create-overlay', () => setTimeout(() => void redraw(), 0));
    view.addEventListener('show-annotation', (e: any) => {
      const { value, range } = e.detail;
      const id = drawn.current.get(value);
      if (!id || !range) return;
      // Dragging a new selection across a highlight also ends in a click.
      if (!range.startContainer.ownerDocument.getSelection()?.isCollapsed) return;
      setOpen({ kind: 'saved', id, anchor: anchorFor(range) });
    });
  };

  /** Offers the popover once a selection in a book section settles. */
  const watchSelection = (doc: Document, index: number) => {
    let pointerDown = false;
    // Set by a plain tap. The reader did not make a selection that appears after one.
    let tapped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const check = () => {
      const selection = doc.getSelection();
      const view = latest.current.viewRef.current;
      const text = selection && !selection.isCollapsed ? cleanText(selection.toString()) : '';
      if (!text || !view) {
        if (openRef.current?.kind === 'selection') setOpen(null);
        return;
      }
      if (tapped) {
        selection!.removeAllRanges();
        return;
      }
      const range = selection!.getRangeAt(0).cloneRange();
      setOpen({
        kind: 'selection',
        selection: {
          text,
          anchor: anchorFor(range),
          cfi: view.getCFI(index, range),
          clear: () => doc.getSelection()?.removeAllRanges(),
        },
      });
    };
    const later = () => {
      clearTimeout(timer);
      // Long enough for touch selection handles to come to rest.
      timer = setTimeout(() => !pointerDown && check(), 300);
    };
    doc.addEventListener('pointerdown', () => {
      pointerDown = true;
      tapped = false;
      setOpen(null);
    });
    doc.addEventListener('keydown', () => {
      tapped = false;
    });
    doc.addEventListener('click', () => {
      tapped = !!doc.getSelection()?.isCollapsed;
    });
    const release = () => {
      pointerDown = false;
      later();
    };
    doc.addEventListener('pointerup', release);
    doc.addEventListener('pointercancel', release);
    doc.addEventListener('selectionchange', later);
  };

  const selectPdf = useCallback((selection: PdfSelection | null) => {
    if (selection) setOpen({ kind: 'selection', selection });
    else setOpen((cur) => (cur?.kind === 'selection' ? null : cur));
  }, []);

  const openSaved = (id: string, anchor: Anchor) => setOpen({ kind: 'saved', id, anchor });

  const dismiss = () => setOpen(null);

  const create = async (selection: Selection, note: string | null) => {
    const { bookId, annotations, onSave, percent, chapter } = latest.current;
    const anchor = selection.cfi || `${selection.page}:${selection.textIndex}`;
    const id = await annotationId(bookId, selection.text, anchor);
    const previous = annotations.find((a) => a.id === id);
    const now = Math.floor(Date.now() / 1000);
    const record: AnnotationRecord = {
      id,
      book_id: bookId,
      type: note ? 'note' : 'highlight',
      chapter: selection.page ? null : chapter || null,
      page: selection.page ?? null,
      percent: Math.min(1, Math.max(0, percent)),
      cfi_range: selection.cfi ?? null,
      text_index: selection.textIndex ?? null,
      text: selection.text,
      note,
      color: lastColor(),
      drawer: 'lighten',
      created_at: now,
      // Newer than a deletion of the same passage.
      updated_at: previous ? Math.max(now, previous.updated_at + 1) : now,
      deleted: false,
    };
    onSave(record);
    selection.clear();
    // Offers the other colors. Reading on leaves the highlight as it is.
    setOpen(note ? null : { kind: 'saved', id, anchor: selection.anchor, picking: true });
  };

  const goTo = (ann: AnnotationRecord) => {
    const view = latest.current.viewRef.current;
    if (!view) return;
    const target = ann.cfi_range || located.current.get(ann.id);
    const section = sectionFromXPointer(ann.pos0);
    const move = target ? view.goTo(target) : section != null ? view.goTo(section) : view.goToFraction(ann.percent || 0);
    Promise.resolve(move)
      // Turn on to the page holding a highlight that was only just found by its text.
      .then(() => redraw())
      .then(() => {
        const found = located.current.get(ann.id);
        if (!target && found) return view.goTo(found);
      })
      .catch((e: unknown) => console.warn('Could not open highlight', e));
  };

  let popover = null;
  const saved =
    open?.kind === 'saved' ? options.annotations.find((a) => a.id === open.id && !a.deleted) : undefined;
  if (open?.kind === 'selection') {
    const { selection } = open;
    popover = {
      id: `new:${selection.cfi || `${selection.page}:${selection.textIndex}`}:${selection.text}`,
      anchor: selection.anchor,
      color: lastColor(),
      onHighlight: () => void create(selection, null),
      onNote: (note: string) => void create(selection, note || null),
      onLookUp: () => {
        options.onLookUp(selection.text);
        selection.clear();
        setOpen(null);
      },
      onCopy: () => {
        void navigator.clipboard?.writeText(selection.text);
        selection.clear();
        setOpen(null);
      },
    };
  } else if (open?.kind === 'saved' && saved) {
    popover = {
      id: `${saved.id}:${!!open.picking}`,
      picking: open.picking,
      anchor: open.anchor,
      color: saved.color,
      note: saved.note,
      onColor: (color: string) => {
        rememberColor(color);
        options.onSave(reviseAnnotation(saved, { color }));
        setOpen(null);
      },
      onNote: (note: string) => {
        options.onSave(reviseAnnotation(saved, { note: note || null }));
        setOpen(null);
      },
      onLookUp: () => {
        options.onLookUp(saved.text);
        setOpen(null);
      },
      onDelete: () => {
        options.onSave(reviseAnnotation(saved, { deleted: true }));
        setOpen(null);
      },
    };
  }

  return { popover, attach, watchSelection, selectPdf, openSaved, dismiss, goTo };
}
