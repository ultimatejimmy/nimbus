import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  Highlighter,
  List,
  Maximize,
  Minimize,
  Moon,
  Sun,
  Type,
} from 'lucide-react';
import { AnnotationRecord, BookCatalogEntry, ProgressRecord, ReadingSession } from '../../cloud/types';
import { ReadingSessionTracker } from './readingSession';
import { HighlightPopover } from './HighlightPopover';
import { PdfPage } from './PdfPage';
import { useHighlights } from './useHighlights';
import { cancelTouchToSearch, colorCss, visibleHighlights } from './highlights';
import { PICKABLE_STATUSES, ReadingStatus, statusForPosition } from '../../sync/readingStatus';

interface ReaderPrefs {
  theme: 'dark' | 'light' | 'sepia';
  fontFamily: 'serif' | 'sans' | 'mono' | 'publisher';
  fontSize: number;
  lineHeight: number;
  margin: 'narrow' | 'medium' | 'wide';
  flow: 'paginated' | 'scrolled';
  columns: '1' | '2' | '3';
}

const READER_PREFS_KEY = 'nimbus_reader_prefs_v1';

const ACTIVITY_EVENTS = ['keydown', 'pointerdown', 'pointermove', 'touchstart', 'wheel', 'scroll'] as const;
// Input that can move the position; until one arrives, the book has only been opened.
const INPUT_EVENTS = ['keydown', 'pointerdown', 'touchstart', 'wheel'] as const;

// Taps on the outer parts of the screen turn the page; the middle shows or hides the controls.
const TAP_EDGE = 0.3;

const DEFAULT_PREFS: ReaderPrefs = {
  theme: 'dark',
  fontFamily: 'serif',
  fontSize: 18,
  lineHeight: 1.6,
  margin: 'medium',
  flow: 'paginated',
  columns: '2',
};

function loadReaderPrefs(): ReaderPrefs {
  try {
    const raw = localStorage.getItem(READER_PREFS_KEY);
    if (raw) return { ...DEFAULT_PREFS, ...JSON.parse(raw) };
  } catch {
    // ignore
  }
  return DEFAULT_PREFS;
}

function buildReaderCss(prefs: ReaderPrefs): string {
  const palette =
    prefs.theme === 'dark'
      ? { bg: '#090d16', fg: '#e2e8f0', link: '#34d399', scheme: 'dark' }
      : prefs.theme === 'sepia'
        ? { bg: '#f4ecd8', fg: '#433422', link: '#047857', scheme: 'light' }
        : { bg: '#ffffff', fg: '#0f172a', link: '#059669', scheme: 'light' };

  const fontStack =
    prefs.fontFamily === 'serif'
      ? 'Literata, Georgia, "Times New Roman", serif'
      : prefs.fontFamily === 'sans'
        ? 'Inter, system-ui, -apple-system, sans-serif'
        : prefs.fontFamily === 'mono'
          ? 'ui-monospace, SFMono-Regular, Menlo, monospace'
          : 'inherit';

  const fontRule = prefs.fontFamily === 'publisher' ? '' : `font-family: ${fontStack} !important;`;

  return `
    :root {
      color-scheme: ${palette.scheme};
    }
    html, body {
      background-color: ${palette.bg} !important;
      color: ${palette.fg} !important;
      ${fontRule}
      font-size: ${prefs.fontSize}px !important;
      line-height: ${prefs.lineHeight} !important;
    }
    body, p, div, span, li, blockquote, h1, h2, h3, h4, h5, h6 {
      color: ${palette.fg} !important;
      background-color: transparent !important;
      ${fontRule}
      line-height: ${prefs.lineHeight} !important;
    }
    p, li, blockquote {
      font-size: ${prefs.fontSize}px !important;
    }
    a, a * {
      color: ${palette.link} !important;
    }
  `;
}

function applyRendererPrefs(view: any, prefs: ReaderPrefs) {
  const renderer = view?.renderer;
  if (!renderer) return;
  const marginMap = {
    narrow: { gap: '3%', margin: '24px', maxInline: '920px' },
    medium: { gap: '7%', margin: '48px', maxInline: '720px' },
    wide: { gap: '12%', margin: '72px', maxInline: '580px' },
  }[prefs.margin];

  renderer.setAttribute('flow', prefs.flow);
  renderer.setAttribute('gap', marginMap.gap);
  renderer.setAttribute('margin', marginMap.margin);
  renderer.setAttribute('max-inline-size', marginMap.maxInline);
  renderer.setAttribute('max-column-count', prefs.columns);
  if (typeof renderer.setStyles === 'function') {
    renderer.setStyles(buildReaderCss(prefs));
  }
}

interface Props {
  book: BookCatalogEntry;
  fileBlob: Blob;
  initialProgress?: ProgressRecord;
  annotations: AnnotationRecord[];
  onSaveProgress: (prog: ProgressRecord) => void;
  onSetStatus: (bookIds: string[], status: ReadingStatus) => void;
  onSaveAnnotation: (ann: AnnotationRecord) => void;
  onRecordSession: (session: ReadingSession) => void;
  onClose: () => void;
}

export const ReaderView: React.FC<Props> = ({
  book,
  fileBlob,
  initialProgress,
  annotations,
  onSaveProgress,
  onSetStatus,
  onSaveAnnotation,
  onRecordSession,
  onClose,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<any>(null);

  const [prefs, setPrefs] = useState<ReaderPrefs>(() => loadReaderPrefs());
  const [showAppearance, setShowAppearance] = useState(false);
  const [status, setStatus] = useState<ReadingStatus | undefined>(initialProgress?.status);
  // The page listeners are set up once, so they read the status through a ref.
  const statusRef = useRef(status);
  statusRef.current = status;
  const [percent, setPercent] = useState<number>(initialProgress?.percent || 0);
  const [chapter, setChapter] = useState<string>(initialProgress?.chapter || '');
  const [toc, setToc] = useState<{ label: string; href: string }[]>([]);
  const [showToc, setShowToc] = useState(false);
  const [showHighlights, setShowHighlights] = useState(false);
  const [chromeVisible, setChromeVisible] = useState(true);
  const [isFullscreen, setIsFullscreen] = useState(() => !!document.fullscreenElement);
  const canFullscreen = !!document.fullscreenEnabled;
  // When a tap lands on a saved highlight, it opens that highlight instead of turning the page.
  const lastAnnotationTapRef = useRef(0);
  const [pdfDoc, setPdfDoc] = useState<any>(null);
  const [pdfPage, setPdfPage] = useState<number>(initialProgress?.page || 1);
  const [pdfTotal, setPdfTotal] = useState<number>(initialProgress?.total_pages || 1);
  const [loading, setLoading] = useState<boolean>(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const pdfDocRef = useRef<any>(null);

  const trackerRef = useRef<ReadingSessionTracker | null>(null);
  if (!trackerRef.current) {
    trackerRef.current = new ReadingSessionTracker({
      bookId: book.id,
      partialMd5: book.hashes.partial_md5,
      percent: initialProgress?.percent || 0,
      now: Date.now(),
      visible: document.visibilityState !== 'hidden',
    });
  }
  const tracker = trackerRef.current;
  // The listeners below are set up once, so they reach the latest callback through a ref.
  const onRecordSessionRef = useRef(onRecordSession);
  onRecordSessionRef.current = onRecordSession;

  const recordSession = (session: ReadingSession | null) => {
    if (session) onRecordSessionRef.current(session);
  };
  const noteActivity = () => recordSession(tracker.activity(Date.now()));
  // Opening a book must not make its position look newer than another device's.
  const usedRef = useRef(false);
  const noteInput = () => {
    usedRef.current = true;
  };
  const highlights = useHighlights({
    bookId: book.id,
    annotations,
    onSave: onSaveAnnotation,
    viewRef,
    pdfPage: book.format === 'pdf' ? pdfPage : null,
    percent,
    chapter,
  });
  const notePageTurn = (frac: number) => recordSession(tracker.pageTurn(Date.now(), frac));

  // Save the reading session when the page is hidden or unloaded, and on leaving the reader
  useEffect(() => {
    const save = () => recordSession(tracker.snapshot(Date.now()));
    const pause = () => {
      tracker.hide(Date.now());
      save();
    };
    const resume = () => recordSession(tracker.show(Date.now()));
    const onVisibility = () => (document.visibilityState === 'hidden' ? pause() : resume());
    const options = { capture: true, passive: true };

    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', pause);
    window.addEventListener('pageshow', resume);
    ACTIVITY_EVENTS.forEach((name) => window.addEventListener(name, noteActivity, options));
    INPUT_EVENTS.forEach((name) => window.addEventListener(name, noteInput, options));
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', pause);
      window.removeEventListener('pageshow', resume);
      ACTIVITY_EVENTS.forEach((name) => window.removeEventListener(name, noteActivity, options));
      INPUT_EVENTS.forEach((name) => window.removeEventListener(name, noteInput, options));
      save();
    };
  }, []);

  // Initialize foliate-js for EPUB/CBZ/MOBI/FB2 or pdf.js for PDF
  useEffect(() => {
    let disposed = false;
    setLoading(true);
    setErrorMsg(null);

    if (book.format === 'pdf') {
      (async () => {
        try {
          const pdfjs = await import('pdfjs-dist');
          pdfjs.GlobalWorkerOptions.workerSrc = new URL(
            'pdfjs-dist/build/pdf.worker.min.mjs',
            import.meta.url,
          ).toString();
          const data = await fileBlob.arrayBuffer();
          const doc = await pdfjs.getDocument({ data }).promise;
          if (disposed) return;
          pdfDocRef.current = doc;
          setPdfDoc(doc);
          setPdfTotal(doc.numPages);
          const startPage = Math.min(doc.numPages, Math.max(1, initialProgress?.page || 1));
          setPdfPage(startPage);
          savePdfProgress(doc, startPage);
        } catch (err: any) {
          if (!disposed) setErrorMsg(err?.message || 'Failed to open PDF.');
        } finally {
          if (!disposed) setLoading(false);
        }
      })();
      return () => {
        disposed = true;
      };
    }

    (async () => {
      try {
        await import('foliate-js/view.js');
        if (disposed || !containerRef.current) return;
        const view = document.createElement('foliate-view') as any;
        view.style.width = '100%';
        view.style.height = '100%';
        containerRef.current.innerHTML = '';
        containerRef.current.appendChild(view);
        viewRef.current = view;

        const file = new File([fileBlob], book.filename);
        await view.open(file);
        if (disposed) return;

        if (view.book?.toc) {
          setToc(view.book.toc.map((t: any) => ({ label: t.label, href: t.href })));
        }

        view.addEventListener('load', (e: any) => {
          const doc = e.detail?.doc as Document | undefined;
          if (!doc) return;
          highlightsRef.current.watchSelection(doc, e.detail.index);
          doc.addEventListener('keydown', handleKeyDownRef.current);
          // Events inside the book's frame never reach the window listeners.
          ACTIVITY_EVENTS.forEach((name) => doc.addEventListener(name, noteActivity, { capture: true, passive: true }));
          INPUT_EVENTS.forEach((name) => doc.addEventListener(name, noteInput, { capture: true, passive: true }));
          doc.addEventListener('click', (ev: MouseEvent) => {
            // Foliate has already handled links by now and marked the click as used.
            if (ev.defaultPrevented || !doc.getSelection()?.isCollapsed) return;
            cancelTouchToSearch(ev);
            const frame = doc.defaultView?.frameElement as HTMLElement | null;
            const x = (frame?.getBoundingClientRect().left ?? 0) + ev.clientX;
            // Foliate reports a tapped highlight after this listener runs.
            setTimeout(() => {
              if (Date.now() - lastAnnotationTapRef.current < 300) return;
              handleTapRef.current(x);
            }, 0);
          });
        });

        view.addEventListener('show-annotation', () => {
          lastAnnotationTapRef.current = Date.now();
        });
        highlightsRef.current.attach(view);

        view.addEventListener('relocate', (e: any) => {
          const detail = e.detail || {};
          highlightsRef.current.dismiss();
          const frac = Number(detail.fraction ?? 0);
          notePageTurn(frac);
          setPercent(frac);
          if (detail.tocItem?.label) setChapter(detail.tocItem.label);
          if (!usedRef.current) return;
          onSaveProgress({
            book_id: book.id,
            partial_md5: book.hashes.partial_md5,
            percent: frac,
            chapter: detail.tocItem?.label || chapter || null,
            cfi: detail.cfi || null,
            status: saveStatus(frac),
            updated_at: Math.floor(Date.now() / 1000),
          });
        });

        if (initialProgress?.cfi) {
          await view.init({ lastLocation: initialProgress.cfi });
        } else if (initialProgress?.percent && initialProgress.percent > 0) {
          await view.init({ lastLocation: { fraction: initialProgress.percent } });
        } else {
          await view.init({});
        }
        applyRendererPrefs(view, prefs);
      } catch (err: any) {
        console.error('Reader open error:', err);
        if (!disposed) setErrorMsg(err?.message || `Failed to open ${book.filename}.`);
      } finally {
        if (!disposed) setLoading(false);
      }
    })();

    return () => {
      disposed = true;
      if (viewRef.current?.close) viewRef.current.close();
    };
  }, [book.id]);

  useEffect(() => {
    try {
      localStorage.setItem(READER_PREFS_KEY, JSON.stringify(prefs));
    } catch {
      // ignore
    }
    if (viewRef.current) {
      applyRendererPrefs(viewRef.current, prefs);
    }
  }, [prefs]);

  const updatePref = <K extends keyof ReaderPrefs>(key: K, value: ReaderPrefs[K]) => {
    setPrefs((prev) => ({ ...prev, [key]: value }));
  };

  const saveStatus = (frac: number) => {
    const next = statusForPosition(frac, statusRef.current);
    statusRef.current = next;
    setStatus(next);
    return next;
  };

  const savePdfProgress = (doc: any, pageNum: number) => {
    const frac = doc.numPages > 0 ? pageNum / doc.numPages : 0;
    setPercent(frac);
    if (!usedRef.current) return;
    onSaveProgress({
      book_id: book.id,
      partial_md5: book.hashes.partial_md5,
      percent: frac,
      page: pageNum,
      total_pages: doc.numPages,
      status: saveStatus(frac),
      updated_at: Math.floor(Date.now() / 1000),
    });
  };

  const showPdfPage = (pageNum: number) => {
    if (!pdfDocRef.current) return;
    highlights.dismiss();
    setPdfPage(pageNum);
    savePdfProgress(pdfDocRef.current, pageNum);
  };

  const goToHighlight = (ann: AnnotationRecord) => {
    hideChrome();
    if (book.format === 'pdf') {
      const page = ann.page || Math.max(1, Math.round((ann.percent || 0) * pdfTotal));
      showPdfPage(Math.min(pdfTotal, page));
    } else {
      highlights.goTo(ann);
    }
  };

  const goPrev = () => {
    if (book.format === 'pdf' && pdfDocRef.current && pdfPage > 1) {
      const next = pdfPage - 1;
      notePageTurn(next / pdfTotal);
      showPdfPage(next);
    } else {
      viewRef.current?.prev();
    }
  };

  const goNext = () => {
    if (book.format === 'pdf' && pdfDocRef.current && pdfPage < pdfTotal) {
      const next = pdfPage + 1;
      notePageTurn(next / pdfTotal);
      showPdfPage(next);
    } else {
      viewRef.current?.next();
    }
  };

  const closePanels = () => {
    setShowAppearance(false);
    setShowToc(false);
    setShowHighlights(false);
  };

  const hideChrome = () => {
    closePanels();
    setChromeVisible(false);
  };

  const handleTapRef = useRef<(x: number) => void>(() => {});
  handleTapRef.current = (x: number) => {
    if (highlightsRef.current.popover) {
      highlightsRef.current.dismiss();
      return;
    }
    const width = window.innerWidth;
    const view = viewRef.current;
    if (x < width * TAP_EDGE) {
      hideChrome();
      // goLeft/goRight follow the book's direction, so right-to-left books turn the right way.
      if (book.format !== 'pdf' && view?.goLeft) view.goLeft();
      else goPrev();
    } else if (x > width * (1 - TAP_EDGE)) {
      hideChrome();
      if (book.format !== 'pdf' && view?.goRight) view.goRight();
      else goNext();
    } else if (chromeVisible) {
      hideChrome();
    } else {
      setChromeVisible(true);
    }
  };

  const onPdfClick = (e: React.MouseEvent) => {
    if (book.format !== 'pdf' || !pdfDoc) return;
    if (!document.getSelection()?.isCollapsed) return;
    cancelTouchToSearch(e);
    handleTapRef.current(e.clientX);
  };

  useEffect(() => {
    const onChange = () => setIsFullscreen(!!document.fullscreenElement);
    document.addEventListener('fullscreenchange', onChange);
    return () => {
      document.removeEventListener('fullscreenchange', onChange);
      if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    };
  }, []);

  const toggleFullscreen = () => {
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    else document.documentElement.requestFullscreen().catch(() => {});
  };

  const goPrevRef = useRef(goPrev);
  const goNextRef = useRef(goNext);
  goPrevRef.current = goPrev;
  goNextRef.current = goNext;

  // Foliate's listeners are set up once, so they reach the current handlers through a ref.
  const highlightsRef = useRef(highlights);
  highlightsRef.current = highlights;

  const handleKeyDownRef = useRef<(e: KeyboardEvent) => void>(() => {});
  handleKeyDownRef.current = (e: KeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const target = e.target as HTMLElement | null;
    const tag = target?.tagName?.toLowerCase();
    if (tag === 'input' || tag === 'textarea' || target?.isContentEditable) return;
    if (e.key === 'Escape') highlightsRef.current.dismiss();

    if (e.key === 'ArrowRight') {
      e.preventDefault();
      goNextRef.current();
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      goPrevRef.current();
    } else if (e.key === ' ' || e.code === 'Space') {
      e.preventDefault();
      if (e.shiftKey) goPrevRef.current();
      else goNextRef.current();
    }
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => handleKeyDownRef.current(e);
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const listed = visibleHighlights(annotations);

  const themeBg =
    prefs.theme === 'light'
      ? 'bg-white text-slate-900'
      : prefs.theme === 'sepia'
        ? 'bg-[#f4ecd8] text-[#433422]'
        : 'bg-[#090d16] text-slate-100';

  const pdfFilter =
    prefs.theme === 'dark'
      ? 'invert(0.92) hue-rotate(180deg)'
      : prefs.theme === 'sepia'
        ? 'sepia(0.35)'
        : 'none';

  return (
    <div className={`fixed inset-0 z-40 ${themeBg}`}>
      <div className="absolute inset-0 overflow-auto" onClick={onPdfClick}>
        {loading && (
          <div className="absolute inset-0 z-10 flex items-center justify-center bg-inherit/80">
            <p className="text-sm font-medium opacity-80">Opening “{book.title}”…</p>
          </div>
        )}
        {errorMsg && (
          <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 p-6 text-center">
            <p className="text-sm font-medium text-rose-500">{errorMsg}</p>
            <button
              onClick={onClose}
              className="rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-500"
            >
              Back to Library
            </button>
          </div>
        )}
        {book.format === 'pdf' ? (
          pdfDoc && (
            <PdfPage
              doc={pdfDoc}
              page={pdfPage}
              filter={pdfFilter}
              annotations={annotations}
              onSelect={highlights.selectPdf}
              onOpen={highlights.openSaved}
            />
          )
        ) : (
          <div ref={containerRef} className="absolute inset-0" />
        )}
      </div>

      {chromeVisible && (
        <div className="pointer-events-none absolute inset-0 z-30 flex flex-col">
          <header
            className={`pointer-events-auto relative flex items-center justify-between border-b border-slate-500/20 px-4 py-2.5 shadow-lg ${themeBg}`}
          >
            <div className="flex items-center gap-3">
              <button onClick={onClose} className="rounded-lg p-1.5 hover:bg-slate-500/15">
                <ArrowLeft className="h-5 w-5" />
              </button>
              <div>
                <h2 className="text-sm font-semibold line-clamp-1">{book.title}</h2>
                <p className="text-xs opacity-70">
                  {chapter ? `${chapter} · ` : ''}
                  {(percent * 100).toFixed(1)}%
                </p>
              </div>
            </div>

            <div className="flex items-center gap-1.5">
              {toc.length > 0 && (
                <button onClick={() => setShowToc((s) => !s)} className="rounded-lg p-2 hover:bg-slate-500/15" title="Table of Contents">
                  <List className="h-4 w-4" />
                </button>
              )}
              <button
                onClick={() => setShowHighlights((s) => !s)}
                className={`rounded-lg p-2 hover:bg-slate-500/15 ${showHighlights ? 'bg-emerald-500/20 text-emerald-500' : ''}`}
                title="Highlights"
              >
                <Highlighter className="h-4 w-4" />
              </button>
              <button
                onClick={() => setShowAppearance((s) => !s)}
                className={`rounded-lg p-2 hover:bg-slate-500/15 ${showAppearance ? 'bg-emerald-500/20 text-emerald-500' : ''}`}
                title="Reader Appearance & Typography"
              >
                <Type className="h-4 w-4" />
              </button>
              <button
                onClick={() =>
                  updatePref('theme', prefs.theme === 'dark' ? 'sepia' : prefs.theme === 'sepia' ? 'light' : 'dark')
                }
                className="rounded-lg p-2 hover:bg-slate-500/15"
                title={`Theme: ${prefs.theme} (click to cycle)`}
              >
                {prefs.theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
              </button>
              {canFullscreen && (
                <button
                  onClick={toggleFullscreen}
                  className="rounded-lg p-2 hover:bg-slate-500/15"
                  title={isFullscreen ? 'Exit Full Screen' : 'Full Screen'}
                >
                  {isFullscreen ? <Minimize className="h-4 w-4" /> : <Maximize className="h-4 w-4" />}
                </button>
              )}
            </div>

            {showAppearance && (
              <div className="absolute right-4 top-14 z-30 w-72 space-y-4 rounded-xl border border-slate-700/60 bg-slate-900 p-4 text-slate-100 shadow-2xl">
                <div>
                  <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-400">Status</p>
                  <div className="grid grid-cols-3 gap-1.5">
                    {PICKABLE_STATUSES.map((st) => (
                      <button
                        key={st.id}
                        onClick={() => {
                          setStatus(st.id);
                          onSetStatus([book.id], st.id);
                        }}
                        className={`rounded-lg border px-2 py-1.5 text-xs font-medium transition ${
                          status === st.id
                            ? 'border-emerald-500 bg-emerald-500/20 text-emerald-300'
                            : 'border-slate-700 bg-slate-800/60 text-slate-300 hover:border-slate-600'
                        }`}
                      >
                        {st.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-400">Theme</p>
                  <div className="grid grid-cols-3 gap-1.5">
                    {(
                      [
                        ['light', 'Light'],
                        ['sepia', 'Sepia'],
                        ['dark', 'Dark'],
                      ] as const
                    ).map(([t, label]) => (
                      <button
                        key={t}
                        onClick={() => updatePref('theme', t)}
                        className={`rounded-lg border px-2 py-1.5 text-xs font-medium transition ${
                          prefs.theme === t
                            ? 'border-emerald-500 bg-emerald-500/20 text-emerald-300'
                            : 'border-slate-700 bg-slate-800/60 text-slate-300 hover:border-slate-600'
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-400">Font Style</p>
                  <div className="grid grid-cols-2 gap-1.5">
                    {(
                      [
                        ['serif', 'Serif'],
                        ['sans', 'Sans'],
                        ['mono', 'Mono'],
                        ['publisher', 'Publisher'],
                      ] as const
                    ).map(([f, label]) => (
                      <button
                        key={f}
                        onClick={() => updatePref('fontFamily', f)}
                        className={`rounded-lg border px-2 py-1.5 text-xs font-medium transition ${
                          prefs.fontFamily === f
                            ? 'border-emerald-500 bg-emerald-500/20 text-emerald-300'
                            : 'border-slate-700 bg-slate-800/60 text-slate-300 hover:border-slate-600'
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="flex items-center justify-between">
                  <span className="text-xs text-slate-300">Font Size</span>
                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => updatePref('fontSize', Math.max(12, prefs.fontSize - 2))}
                      className="rounded border border-slate-700 px-2.5 py-0.5 text-xs hover:bg-slate-800"
                    >
                      A-
                    </button>
                    <span className="w-10 text-center text-xs font-medium">{prefs.fontSize}px</span>
                    <button
                      onClick={() => updatePref('fontSize', Math.min(32, prefs.fontSize + 2))}
                      className="rounded border border-slate-700 px-2.5 py-0.5 text-xs hover:bg-slate-800"
                    >
                      A+
                    </button>
                  </div>
                </div>

                <div className="flex items-center justify-between">
                  <span className="text-xs text-slate-300">Line Spacing</span>
                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => updatePref('lineHeight', Math.max(1.1, Number((prefs.lineHeight - 0.1).toFixed(1))))}
                      className="rounded border border-slate-700 px-2.5 py-0.5 text-xs hover:bg-slate-800"
                    >
                      -
                    </button>
                    <span className="w-10 text-center text-xs font-medium">{prefs.lineHeight.toFixed(1)}</span>
                    <button
                      onClick={() => updatePref('lineHeight', Math.min(2.4, Number((prefs.lineHeight + 0.1).toFixed(1))))}
                      className="rounded border border-slate-700 px-2.5 py-0.5 text-xs hover:bg-slate-800"
                    >
                      +
                    </button>
                  </div>
                </div>

                <div>
                  <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-400">Margins</p>
                  <div className="grid grid-cols-3 gap-1.5">
                    {(
                      [
                        ['narrow', 'Narrow'],
                        ['medium', 'Medium'],
                        ['wide', 'Wide'],
                      ] as const
                    ).map(([m, label]) => (
                      <button
                        key={m}
                        onClick={() => updatePref('margin', m)}
                        className={`rounded-lg border px-2 py-1.5 text-xs font-medium transition ${
                          prefs.margin === m
                            ? 'border-emerald-500 bg-emerald-500/20 text-emerald-300'
                            : 'border-slate-700 bg-slate-800/60 text-slate-300 hover:border-slate-600'
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-400">Layout</p>
                  <div className="grid grid-cols-2 gap-1.5">
                    {(
                      [
                        ['paginated', 'Paginated'],
                        ['scrolled', 'Scrolled'],
                      ] as const
                    ).map(([fl, label]) => (
                      <button
                        key={fl}
                        onClick={() => updatePref('flow', fl)}
                        className={`rounded-lg border px-2 py-1.5 text-xs font-medium transition ${
                          prefs.flow === fl
                            ? 'border-emerald-500 bg-emerald-500/20 text-emerald-300'
                            : 'border-slate-700 bg-slate-800/60 text-slate-300 hover:border-slate-600'
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                {prefs.flow === 'paginated' && (
                  <div>
                    <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-400">Columns</p>
                    <div className="grid grid-cols-3 gap-1.5">
                      {(
                        [
                          ['1', '1 Col'],
                          ['2', '2 Cols'],
                          ['3', '3 Cols'],
                        ] as const
                      ).map(([col, label]) => (
                        <button
                          key={col}
                          onClick={() => updatePref('columns', col)}
                          className={`rounded-lg border px-2 py-1.5 text-xs font-medium transition ${
                            prefs.columns === col
                              ? 'border-emerald-500 bg-emerald-500/20 text-emerald-300'
                              : 'border-slate-700 bg-slate-800/60 text-slate-300 hover:border-slate-600'
                          }`}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </header>

          <div className="relative flex-1">
            {showToc && (
              <aside className="pointer-events-auto absolute bottom-0 left-0 top-0 w-72 max-w-[85vw] overflow-y-auto border-r border-slate-800/40 bg-slate-900/95 p-4 text-slate-100 shadow-2xl">
                <h3 className="mb-3 text-xs font-semibold uppercase tracking-wider text-slate-400">Contents</h3>
                <ul className="space-y-1.5">
                  {toc.map((item, idx) => (
                    <li key={idx}>
                      <button
                        onClick={() => {
                          viewRef.current?.goTo(item.href);
                          hideChrome();
                        }}
                        className="w-full rounded px-2 py-1 text-left text-xs hover:bg-slate-800"
                      >
                        {item.label}
                      </button>
                    </li>
                  ))}
                </ul>
              </aside>
            )}

            {showHighlights && (
              <aside className="pointer-events-auto absolute bottom-0 right-0 top-0 w-80 max-w-full overflow-y-auto border-l border-slate-700/60 bg-slate-900 p-4 text-slate-100 shadow-2xl">
                <h4 className="mb-3 text-xs font-semibold uppercase tracking-wider text-slate-400">
                  Highlights ({listed.length})
                </h4>
                {listed.length === 0 && <p className="text-xs text-slate-400">Select text in the book to highlight it.</p>}
                <ul className="space-y-2">
                  {listed.map((a) => (
                    <li key={a.id}>
                      <button
                        onClick={() => goToHighlight(a)}
                        style={{ borderColor: colorCss(a.color) }}
                        className="w-full border-l-4 py-1 pl-2 text-left text-xs hover:bg-slate-800"
                      >
                        <span className="line-clamp-3">{a.text}</span>
                        {a.note && <span className="mt-1 block italic text-slate-400">{a.note}</span>}
                      </button>
                    </li>
                  ))}
                </ul>
              </aside>
            )}
          </div>
        </div>
      )}

      {/* Phones turn pages by tapping, so the arrows are only for mouse users. */}
      {chromeVisible && !showToc && !showHighlights && (
        <>
          <button
            onClick={goPrev}
            className="absolute bottom-6 left-6 z-30 rounded-full bg-slate-900/80 p-3 text-slate-100 shadow-lg hover:bg-slate-800 [@media(pointer:coarse)]:hidden"
            title="Previous Page"
          >
            <ChevronLeft className="h-5 w-5" />
          </button>
          <button
            onClick={goNext}
            className="absolute bottom-6 right-6 z-30 rounded-full bg-slate-900/80 p-3 text-slate-100 shadow-lg hover:bg-slate-800 [@media(pointer:coarse)]:hidden"
            title="Next Page"
          >
            <ChevronRight className="h-5 w-5" />
          </button>
        </>
      )}

      {highlights.popover && <HighlightPopover key={highlights.popover.id} {...highlights.popover} />}
    </div>
  );
};
