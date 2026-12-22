import React, { useEffect, useRef, useState } from 'react';
import { AnnotationRecord } from '../../cloud/types';
import type { Anchor } from './popoverPlacement';
import { cancelTouchToSearch, cleanText, colorCss, findTextRanges, pickRange, visibleHighlights } from './highlights';

export interface PdfSelection {
  text: string;
  anchor: Anchor;
  page: number;
  textIndex: number;
  clear: () => void;
}

interface Props {
  doc: any;
  page: number;
  filter: string;
  annotations: AnnotationRecord[];
  onSelect: (selection: PdfSelection | null) => void;
  onOpen: (id: string, anchor: Anchor) => void;
}

interface Box {
  id: string;
  color: string;
  left: number;
  top: number;
  width: number;
  height: number;
}

const MAX_SCALE = 1.5;

/** One PDF page: the picture, an invisible text layer to select from, and the highlights. */
export const PdfPage: React.FC<Props> = ({ doc, page, filter, annotations, onSelect, onOpen }) => {
  const wrapperRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const textRef = useRef<HTMLDivElement>(null);
  const [boxes, setBoxes] = useState<Box[]>([]);
  // Counts finished renders, so highlights are placed against the text that is there.
  const [rendered, setRendered] = useState(0);
  const [width, setWidth] = useState(() => window.innerWidth);

  useEffect(() => {
    const onResize = () => setWidth(window.innerWidth);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  useEffect(() => {
    let cancelled = false;
    let task: any;
    let layer: any;
    setBoxes([]);
    (async () => {
      const pdfjs = await import('pdfjs-dist');
      const pdfPage = await doc.getPage(page);
      const canvas = canvasRef.current;
      const text = textRef.current;
      const wrapper = wrapperRef.current;
      if (cancelled || !canvas || !text || !wrapper) return;
      // The text layer must match the picture exactly, so the page is sized rather than squeezed by CSS.
      const available = (wrapper.parentElement?.clientWidth || width) - 32;
      const scale = Math.min(MAX_SCALE, available / pdfPage.getViewport({ scale: 1 }).width);
      const viewport = pdfPage.getViewport({ scale });
      const ratio = window.devicePixelRatio || 1;
      canvas.width = Math.floor(viewport.width * ratio);
      canvas.height = Math.floor(viewport.height * ratio);
      canvas.style.width = `${viewport.width}px`;
      canvas.style.height = `${viewport.height}px`;
      wrapper.style.width = `${viewport.width}px`;
      wrapper.style.height = `${viewport.height}px`;
      wrapper.style.setProperty('--scale-factor', String(scale));
      task = pdfPage.render({
        canvasContext: canvas.getContext('2d')!,
        viewport,
        transform: ratio === 1 ? undefined : [ratio, 0, 0, ratio, 0, 0],
      });
      await task.promise;
      if (cancelled) return;
      text.replaceChildren();
      layer = new pdfjs.TextLayer({ textContentSource: pdfPage.streamTextContent(), container: text, viewport });
      await layer.render();
      if (!cancelled) setRendered((n) => n + 1);
    })().catch((e) => {
      if (e?.name !== 'RenderingCancelledException' && !cancelled) console.warn('PDF page failed to render', e);
    });
    return () => {
      cancelled = true;
      task?.cancel();
      layer?.cancel();
    };
  }, [doc, page, width]);

  useEffect(() => {
    const wrapper = wrapperRef.current;
    const text = textRef.current;
    if (!wrapper || !text || !rendered) return;
    const origin = wrapper.getBoundingClientRect();
    const next: Box[] = [];
    for (const ann of visibleHighlights(annotations)) {
      // KOReader records the page too, under `pdf` as well as `page`.
      if (ann.page !== page) continue;
      const range = pickRange(findTextRanges(text, ann.text), ann);
      if (!range) continue;
      for (const r of Array.from(range.getClientRects())) {
        if (r.width < 1) continue;
        next.push({
          id: ann.id,
          color: colorCss(ann.color),
          left: r.left - origin.left,
          top: r.top - origin.top,
          width: r.width,
          height: r.height,
        });
      }
    }
    setBoxes(next);
  }, [annotations, rendered, page]);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let pointerDown = false;
    // Set by a plain tap. The reader did not make a selection that appears after one.
    let tapped = false;
    const check = () => {
      const layer = textRef.current;
      const selection = document.getSelection();
      if (!layer || !selection || selection.isCollapsed || !layer.contains(selection.anchorNode)) {
        onSelect(null);
        return;
      }
      if (tapped) {
        selection.removeAllRanges();
        return;
      }
      const range = selection.getRangeAt(0).cloneRange();
      const text = cleanText(selection.toString());
      if (!text) return;
      const rect = range.getBoundingClientRect();
      // Which occurrence of these words was picked, counting from the top of the page.
      const textIndex = findTextRanges(layer, text).findIndex(
        (r) => r.compareBoundaryPoints(Range.END_TO_END, range) >= 0,
      );
      onSelect({
        text,
        page,
        textIndex: Math.max(0, textIndex),
        anchor: { x: rect.left + rect.width / 2, top: rect.top, bottom: rect.bottom },
        clear: () => document.getSelection()?.removeAllRanges(),
      });
    };
    const later = () => {
      clearTimeout(timer);
      timer = setTimeout(() => !pointerDown && check(), 300);
    };
    const down = (e: Event) => {
      tapped = false;
      if (textRef.current?.contains(e.target as Node)) pointerDown = true;
    };
    const up = () => {
      if (!pointerDown) return;
      pointerDown = false;
      later();
    };
    const keydown = () => {
      tapped = false;
    };
    const click = () => {
      tapped = !!document.getSelection()?.isCollapsed;
    };
    document.addEventListener('keydown', keydown);
    // Captured, as a tap on a highlight stops the click from bubbling.
    document.addEventListener('click', click, true);
    document.addEventListener('pointerdown', down);
    document.addEventListener('pointerup', up);
    document.addEventListener('pointercancel', up);
    document.addEventListener('selectionchange', later);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('keydown', keydown);
      document.removeEventListener('click', click, true);
      document.removeEventListener('pointerdown', down);
      document.removeEventListener('pointerup', up);
      document.removeEventListener('pointercancel', up);
      document.removeEventListener('selectionchange', later);
    };
  }, [page, onSelect]);

  const onClick = (e: React.MouseEvent) => {
    if (!document.getSelection()?.isCollapsed) return;
    const origin = wrapperRef.current!.getBoundingClientRect();
    const x = e.clientX - origin.left;
    const y = e.clientY - origin.top;
    const hit = [...boxes]
      .reverse()
      .find((b) => x >= b.left && x <= b.left + b.width && y >= b.top && y <= b.top + b.height);
    if (!hit) return;
    // A tap on a highlight opens it rather than turning the page.
    e.stopPropagation();
    cancelTouchToSearch(e);
    onOpen(hit.id, { x: e.clientX, top: origin.top + hit.top, bottom: origin.top + hit.top + hit.height });
  };

  return (
    <div className="flex justify-center p-4">
      <div ref={wrapperRef} onClick={onClick} className="relative shadow-lg">
        <canvas ref={canvasRef} style={{ filter }} />
        {boxes.map((b, i) => (
          <div
            key={`${b.id}:${i}`}
            data-highlight={b.id}
            className="pointer-events-none absolute"
            style={{ left: b.left, top: b.top, width: b.width, height: b.height, backgroundColor: b.color, opacity: 0.4 }}
          />
        ))}
        <div ref={textRef} className="pdf-text-layer" />
      </div>
    </div>
  );
};
