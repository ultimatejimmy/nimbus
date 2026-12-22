import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Bookmark,
  ChevronLeft,
  ChevronRight,
  Highlighter,
  List,
  Maximize,
  Minimize,
  Moon,
  Search,
  Sun,
  Type,
  Undo2,
  X,
} from 'lucide-react';
import { AnnotationRecord, BookCatalogEntry, ProgressRecord, ReadingSession } from '../../cloud/types';
import { annotationId } from '../../sync/hasher';
import { ReadingStatus, statusForPosition } from '../../sync/readingStatus';
import { AppearancePanel } from './AppearancePanel';
import { rangeFromXPointer, visibleBookmarks, xpointerFor } from './bookmarks';
import { ContentsItem, chapterEnd, flattenContents, formatTimeLeft, secondsPerBook } from './contents';
import { fontById, fontFaceCss } from './fonts';
import { HighlightPopover } from './HighlightPopover';
import {
  cancelTouchToSearch,
  cleanText,
  colorCss,
  reviseAnnotation,
  sectionFromXPointer,
  visibleHighlights,
} from './highlights';
import { LookupSheet } from './LookupSheet';
import { PdfPage } from './PdfPage';
import { ReaderFooter, SpeechBar } from './ReaderFooter';
import { ContentsPanel, SearchPanel } from './ReaderPanels';
import {
  PALETTES,
  ReaderPrefs,
  ReaderTheme,
  buildReaderCss,
  loadReaderPrefs,
  markBodyText,
  resolveTheme,
  storeReaderPrefs,
} from './readerPrefs';
import { ReadingSessionTracker } from './readingSession';
import { useBookSearch } from './useBookSearch';
import { useHighlights } from './useHighlights';
import { canReadAloud, useReadAloud } from './useReadAloud';
import { tapAction } from './tapZones';
import { useWakeLock } from './useWakeLock';
import { XRayFile, findXRay, visibleXRay } from './xray';

const ACTIVITY_EVENTS = ['keydown', 'pointerdown', 'pointermove', 'touchstart', 'wheel', 'scroll'] as const;
// Input that can move the position; until one arrives, the book has only been opened.
const INPUT_EVENTS = ['keydown', 'pointerdown', 'touchstart', 'wheel'] as const;

const cssFor = (prefs: ReaderPrefs, theme: ReaderTheme) =>
  buildReaderCss(prefs, theme, fontFaceCss(prefs.fontFamily), fontById(prefs.fontFamily).stack);

function applyRendererPrefs(view: any, prefs: ReaderPrefs, theme: ReaderTheme) {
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
    renderer.setStyles(cssFor(prefs, theme));
  }
}

type Panel = 'contents' | 'search' | 'highlights' | 'appearance';

/** Somewhere to return to after a jump: a CFI, or a page of a PDF. */
interface Place {
  target: string | number;
  percent: number;
}

interface Props {
  book: BookCatalogEntry;
  fileBlob: Blob;
  initialProgress?: ProgressRecord;
  annotations: AnnotationRecord[];
  /** This book's earlier reading, to work out how fast it is being read. */
  sessions: ReadingSession[];
  onSaveProgress: (prog: ProgressRecord) => void;
  onSetStatus: (bookIds: string[], status: ReadingStatus) => void;
  onSaveAnnotation: (ann: AnnotationRecord) => void;
  onRecordSession: (session: ReadingSession) => void;
  onLoadXRay: (bookId: string) => Promise<XRayFile | null>;
  onClose: () => void;
}

export const ReaderView: React.FC<Props> = ({
  book,
  fileBlob,
  initialProgress,
  annotations,
  sessions,
  onSaveProgress,
  onSetStatus,
  onSaveAnnotation,
  onRecordSession,
  onLoadXRay,
  onClose,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<any>(null);

  const [prefs, setPrefs] = useState<ReaderPrefs>(() => loadReaderPrefs());
  const [systemDark, setSystemDark] = useState(() => window.matchMedia('(prefers-color-scheme: dark)').matches);
  const theme = resolveTheme(prefs.theme, systemDark);
  const palette = PALETTES[theme];
  const [panel, setPanel] = useState<Panel | null>(null);
  const [status, setStatus] = useState<ReadingStatus | undefined>(initialProgress?.status);
  // The page listeners are set up once, so they read the status through a ref.
  const statusRef = useRef(status);
  statusRef.current = status;
  const [percent, setPercent] = useState<number>(initialProgress?.percent || 0);
  const [chapter, setChapter] = useState<string>(initialProgress?.chapter || '');
  const [contents, setContents] = useState<ContentsItem[]>([]);
  const [tocId, setTocId] = useState<number | null>(null);
  /** Foliate's own estimate for the rest of the book, in minutes. */
  const [estimate, setEstimate] = useState<number | null>(null);
  /** Counts page changes, for what depends on the text now on screen. */
  const [turns, setTurns] = useState(0);
  const [xrayFile, setXRayFile] = useState<XRayFile | null>(null);
  const [lookup, setLookup] = useState<string | null>(null);
  const [footnote, setFootnote] = useState<{ view: any; href: string } | null>(null);
  const footnoteRef = useRef(footnote);
  footnoteRef.current = footnote;
  const footnoteHostRef = useRef<HTMLDivElement>(null);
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
  const keepAwake = useWakeLock(prefs.keepAwake);
  const noteActivity = () => {
    keepAwake();
    recordSession(tracker.activity(Date.now()));
  };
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
    onLookUp: setLookup,
  });
  const search = useBookSearch(viewRef, pdfDocRef);
  const readAloud = useReadAloud({
    viewRef,
    rate: prefs.speechRate,
    voice: prefs.speechVoice,
    onSentence: () => noteActivity(),
    onVoice: (v) => updatePref('speechVoice', v),
  });
  const readAloudRef = useRef(readAloud);
  readAloudRef.current = readAloud;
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

        const items = flattenContents(view.book?.toc);
        setContents(items);
        void locateContents(view, items).then((located) => !disposed && setContents(located));
        await watchFootnotes(view);
        if (disposed) return;

        view.addEventListener('load', (e: any) => {
          const doc = e.detail?.doc as Document | undefined;
          if (!doc) return;
          markBodyText(doc);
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
            const origin = frame?.getBoundingClientRect();
            const x = (origin?.left ?? 0) + ev.clientX;
            const y = (origin?.top ?? 0) + ev.clientY;
            // Foliate reports a tapped highlight after this listener runs.
            setTimeout(() => {
              if (Date.now() - lastAnnotationTapRef.current < 300) return;
              handleTapRef.current(x, y);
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
          readAloudRef.current.relocated();
          noteMoved();
          setTurns((n) => n + 1);
          setTocId(detail.tocItem?.id ?? null);
          setEstimate(detail.time?.total ?? null);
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

        applyRendererPrefs(view, prefs, theme);
        if (initialProgress?.cfi) {
          await view.init({ lastLocation: initialProgress.cfi });
        } else if (initialProgress?.percent && initialProgress.percent > 0) {
          await view.init({ lastLocation: { fraction: initialProgress.percent } });
        } else {
          await view.init({});
        }
      } catch (err: any) {
        console.error('Reader open error:', err);
        if (!disposed) setErrorMsg(err?.message || `Failed to open ${book.filename}.`);
      } finally {
        if (!disposed) setLoading(false);
      }
    })();

    return () => {
      disposed = true;
      footnoteRef.current?.view.close();
      if (viewRef.current?.close) viewRef.current.close();
    };
  }, [book.id]);

  useEffect(() => {
    let current = true;
    setXRayFile(null);
    onLoadXRay(book.id)
      .then((file) => current && setXRayFile(file))
      .catch((e) => console.warn('X-Ray data could not be loaded', e));
    return () => {
      current = false;
    };
  }, [book.id]);

  useEffect(() => storeReaderPrefs(prefs), [prefs]);

  useEffect(() => {
    if (viewRef.current) applyRendererPrefs(viewRef.current, prefs, theme);
  }, [
    theme,
    prefs.fontFamily,
    prefs.fontSize,
    prefs.lineHeight,
    prefs.margin,
    prefs.flow,
    prefs.columns,
    prefs.align,
    prefs.hyphenate,
  ]);

  useEffect(() => {
    const query = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = () => setSystemDark(query.matches);
    query.addEventListener('change', onChange);
    return () => query.removeEventListener('change', onChange);
  }, []);

  // The phone's own bars take the color of the page while a book is open.
  useEffect(() => {
    const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
    const before = meta?.content;
    const root = document.documentElement.style;
    const beforeRoot = root.backgroundColor;
    if (meta) meta.content = palette.bg;
    root.backgroundColor = palette.bg;
    return () => {
      if (meta && before != null) meta.content = before;
      root.backgroundColor = beforeRoot;
    };
  }, [palette.bg]);

  /** Adds where each chapter's file begins. */
  const locateContents = async (view: any, items: ContentsItem[]): Promise<ContentsItem[]> => {
    const fractions: number[] = view.getSectionFractions?.() || [];
    return Promise.all(
      items.map(async (item) => {
        try {
          const resolved = item.href ? await view.book.resolveHref(item.href) : null;
          return { ...item, start: fractions[resolved?.index] ?? null };
        } catch {
          return item;
        }
      }),
    );
  };

  const watchFootnotes = async (view: any) => {
    const { FootnoteHandler } = await import('foliate-js/footnotes.js');
    const handler = new FootnoteHandler();
    let href = '';
    handler.addEventListener('before-render', (e: any) => {
      const note = e.detail.view;
      note.style.cssText = 'display: block; width: 100%; height: 100%';
      footnoteHostRef.current?.replaceChildren(note);
      const now = prefsRef.current;
      note.renderer.setAttribute('flow', 'scrolled');
      note.renderer.setAttribute('margin', '16px');
      note.renderer.setAttribute('gap', '5%');
      note.renderer.setStyles?.(cssFor(now.prefs, now.theme));
      setFootnote({ view: note, href });
    });
    view.addEventListener('link', (e: any) => {
      closeFootnote();
      href = e.detail.href;
      const shown = handler.handle(view.book, e);
      if (!shown) {
        rememberPlace();
        return;
      }
      shown.catch((err: unknown) => {
        console.warn('Footnote could not be shown', err);
        closeFootnote();
        rememberPlace();
        void view.goTo(href);
      });
    });
  };

  const closeFootnote = () => {
    const open = footnoteRef.current;
    if (!open) return;
    footnoteRef.current = null;
    setFootnote(null);
    open.view.close();
    footnoteHostRef.current?.replaceChildren();
  };

  // Listeners that are set up once read the settings through this.
  const prefsRef = useRef({ prefs, theme });
  prefsRef.current = { prefs, theme };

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
    noteMoved();
    setPdfPage(pageNum);
    savePdfProgress(pdfDocRef.current, pageNum);
  };

  const percentRef = useRef(percent);
  percentRef.current = percent;
  const pdfPageRef = useRef(pdfPage);
  pdfPageRef.current = pdfPage;
  const [places, setPlaces] = useState<Place[]>([]);
  // Set by a jump until the reader turns a page. More jumps meanwhile keep the first place.
  const [justJumped, setJustJumped] = useState(false);
  const jumpRef = useRef({ active: false, at: 0 });

  const rememberPlace = () => {
    const jump = jumpRef.current;
    if (!jump.active) {
      const target = book.format === 'pdf' ? pdfPageRef.current : viewRef.current?.lastLocation?.cfi;
      if (target) setPlaces((list) => [...list.slice(-19), { target, percent: percentRef.current }]);
    }
    jumpRef.current = { active: true, at: Date.now() };
    setJustJumped(true);
  };

  const noteMoved = () => {
    // A jump settles over a moment, and may move the page more than once.
    if (!jumpRef.current.active || Date.now() - jumpRef.current.at < 1500) return;
    jumpRef.current.active = false;
    setJustJumped(false);
  };

  const goBack = () => {
    const place = places[places.length - 1];
    if (!place) return;
    setPlaces(places.slice(0, -1));
    jumpRef.current.active = false;
    setJustJumped(false);
    if (typeof place.target === 'number') showPdfPage(place.target);
    else void viewRef.current?.goTo(place.target);
  };

  const jumpTo = (target: string | number) => {
    rememberPlace();
    hideChrome();
    if (book.format === 'pdf') showPdfPage(Number(target));
    else void viewRef.current?.goTo(target);
  };

  const seek = (fraction: number) => {
    rememberPlace();
    if (book.format === 'pdf') showPdfPage(Math.min(pdfTotal, Math.max(1, Math.round(fraction * pdfTotal))));
    else void viewRef.current?.goToFraction(Math.min(0.9999, fraction));
  };

  const goToHighlight = (ann: AnnotationRecord) => {
    rememberPlace();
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
    setPanel(null);
  };

  const hideChrome = () => {
    closePanels();
    setChromeVisible(false);
  };

  const toggleChrome = (next: Panel) => setPanel((cur) => (cur === next ? null : next));

  const isOnPage = (mark: AnnotationRecord): boolean => {
    if (book.format === 'pdf') return mark.page === pdfPage;
    const view = viewRef.current;
    const here = view?.lastLocation;
    const shown = view?.renderer?.getContents?.()[0];
    if (!here || !shown) return false;
    if (mark.cfi_range && mark.cfi_range === here.cfi) return true;
    if (!here.range) return false;
    try {
      let at: Range | Element | null = null;
      if (mark.cfi_range) {
        const { index, anchor } = view.resolveCFI(mark.cfi_range);
        if (index === shown.index) at = anchor(shown.doc);
      } else if (sectionFromXPointer(mark.pos0) === shown.index) {
        at = rangeFromXPointer(shown.doc, mark.pos0);
      }
      if (!at) return false;
      return 'startContainer' in at
        ? here.range.comparePoint(at.startContainer, at.startOffset) === 0
        : here.range.intersectsNode(at);
    } catch {
      return false;
    }
  };

  const bookmarks = useMemo(() => visibleBookmarks(annotations), [annotations]);
  const pageBookmarks = useMemo(() => bookmarks.filter(isOnPage), [bookmarks, turns, pdfPage]);

  const removeBookmark = (mark: AnnotationRecord) => onSaveAnnotation(reviseAnnotation(mark, { deleted: true }));

  const toggleBookmark = async () => {
    if (pageBookmarks.length > 0) {
      pageBookmarks.forEach(removeBookmark);
      return;
    }
    const pdf = book.format === 'pdf';
    const view = viewRef.current;
    const cfi: string | null = pdf ? null : view?.lastLocation?.cfi || null;
    if (!pdf && !cfi) return;
    const range: Range | undefined = pdf ? undefined : view.lastLocation.range;
    const index = view?.renderer?.getContents?.()[0]?.index;
    const id = await annotationId(book.id, 'bookmark', cfi || `page:${pdfPage}`);
    const previous = annotations.find((a) => a.id === id);
    const now = Math.floor(Date.now() / 1000);
    onSaveAnnotation({
      id,
      book_id: book.id,
      type: 'bookmark',
      chapter: pdf ? null : chapter || null,
      page: pdf ? pdfPage : null,
      percent: Math.min(1, Math.max(0, percent)),
      cfi_range: cfi,
      // The position KOReader opens it at. Other formats are laid out differently there.
      pos0: range && book.format === 'epub' ? xpointerFor(range.startContainer, range.startOffset, index) : null,
      ...(pdf ? { pdf: { page: pdfPage } } : {}),
      text: pdf ? `Page ${pdfPage}` : cleanText(range?.toString() || '').slice(0, 100),
      note: null,
      created_at: now,
      updated_at: previous ? Math.max(now, previous.updated_at + 1) : now,
      deleted: false,
    });
  };

  const openBookmark = async (mark: AnnotationRecord) => {
    if (book.format === 'pdf') return jumpTo(Math.min(pdfTotal, mark.page || 1));
    if (mark.cfi_range) return jumpTo(mark.cfi_range);
    const view = viewRef.current;
    const section = sectionFromXPointer(mark.pos0);
    try {
      const doc = section != null ? await view.book.sections[section].createDocument() : null;
      const range = doc && rangeFromXPointer(doc, mark.pos0);
      if (range) return jumpTo(view.getCFI(section, range));
    } catch (e) {
      console.warn('Could not find bookmark', e);
    }
    hideChrome();
    seek(mark.percent || 0);
  };

  const pace = useMemo(() => secondsPerBook(sessions), [sessions]);
  const timeLeft = useMemo(() => {
    const bookSeconds = pace ?? (estimate && percent < 1 ? (estimate * 60) / (1 - percent) : null);
    if (!bookSeconds) return '';
    const end = chapterEnd(contents, tocId);
    const parts = [`${formatTimeLeft((1 - percent) * bookSeconds)} left in book`];
    if (end != null && end < 1 && end > percent) {
      parts.unshift(`${formatTimeLeft((end - percent) * bookSeconds)} left in chapter`);
    }
    return parts.join(' · ');
  }, [pace, estimate, percent, contents, tocId]);

  const labelAt = (fraction: number): string => {
    if (book.format === 'pdf') return `Page ${Math.max(1, Math.round(fraction * pdfTotal))} of ${pdfTotal}`;
    const at = [...contents].reverse().find((c) => c.start != null && c.start <= fraction + 1e-6);
    return `${(fraction * 100).toFixed(1)}%${at?.label ? ` · ${at.label}` : ''}`;
  };

  const xray = useMemo(
    () => (xrayFile ? visibleXRay(xrayFile, contents, percent) : null),
    [xrayFile, contents, percent],
  );
  const metaLanguage = viewRef.current?.book?.metadata?.language;
  const language = String((Array.isArray(metaLanguage) ? metaLanguage[0] : metaLanguage) || book.language || 'en')
    .toLowerCase()
    .split(/[-_]/)[0];

  const handleTapRef = useRef<(x: number, y: number) => void>(() => {});
  handleTapRef.current = (x: number, y: number) => {
    if (lookup || footnote) {
      setLookup(null);
      closeFootnote();
      return;
    }
    if (highlightsRef.current.popover) {
      highlightsRef.current.dismiss();
      return;
    }
    const action = tapAction(x, y, window.innerWidth, window.innerHeight);
    const view = viewRef.current;
    if (action === 'left') {
      hideChrome();
      // goLeft/goRight follow the book's direction, so right-to-left books turn the right way.
      if (book.format !== 'pdf' && view?.goLeft) view.goLeft();
      else goPrev();
    } else if (action === 'right') {
      hideChrome();
      if (book.format !== 'pdf' && view?.goRight) view.goRight();
      else goNext();
    } else if (chromeVisible) {
      hideChrome();
    } else {
      setChromeVisible(true);
    }
  };

  // PDF pages, and the margins around other books: clicks on their text stay inside the book's frame.
  const onPageClick = (e: React.MouseEvent) => {
    if (loading || errorMsg) return;
    if (!document.getSelection()?.isCollapsed) return;
    cancelTouchToSearch(e);
    handleTapRef.current(e.clientX, e.clientY);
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
    if (e.key === 'Escape') {
      highlightsRef.current.dismiss();
      setLookup(null);
      closeFootnote();
    }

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

  const pdfFilter = {
    light: 'none',
    sepia: 'sepia(0.35)',
    dark: 'invert(0.92) hue-rotate(180deg)',
    black: 'invert(1) hue-rotate(180deg)',
  }[theme];
  const surface = { backgroundColor: palette.bg, color: palette.fg, colorScheme: palette.scheme };
  const barButton = (active = false) =>
    `inline-flex h-11 min-w-[2.75rem] items-center justify-center rounded-lg hover:bg-slate-500/15 ${active ? 'bg-emerald-500/20 text-emerald-500' : ''}`;
  const lastPlace = places[places.length - 1];
  const backLabel = lastPlace ? `Back to ${(lastPlace.percent * 100).toFixed(0)}%` : null;

  return (
    <div style={surface} className="fixed inset-0 z-40">
      <div className="absolute inset-0 overflow-auto" onClick={onPageClick}>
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
            style={surface}
            className="pointer-events-auto relative z-10 flex flex-col border-b border-slate-500/20 px-2 py-1 shadow-lg sm:flex-row sm:items-center sm:justify-between sm:gap-2 sm:px-4"
          >
            <div className="flex min-w-0 items-center gap-1.5 sm:gap-3">
              <button onClick={onClose} className={`${barButton()} shrink-0`} title="Back to library">
                <ArrowLeft className="h-5 w-5" />
              </button>
              <div className="min-w-0">
                <h2 className="text-sm font-semibold line-clamp-1">{book.title}</h2>
                <p className="text-xs opacity-70 line-clamp-1">
                  {chapter ? `${chapter} · ` : ''}
                  {(percent * 100).toFixed(1)}%
                </p>
              </div>
            </div>

            <div className="flex shrink-0 items-center justify-between sm:gap-1">
              <button
                onClick={() => toggleChrome('contents')}
                className={barButton(panel === 'contents')}
                title={xray ? 'Contents, bookmarks and X-Ray' : 'Contents and bookmarks'}
              >
                <List className="h-5 w-5" />
              </button>
              <button onClick={() => toggleChrome('search')} className={barButton(panel === 'search')} title="Search in this book">
                <Search className="h-5 w-5" />
              </button>
              <button
                onClick={() => void toggleBookmark()}
                aria-pressed={pageBookmarks.length > 0}
                className={barButton()}
                title={pageBookmarks.length > 0 ? 'Remove bookmark' : 'Bookmark this page'}
              >
                <Bookmark className={`h-5 w-5 ${pageBookmarks.length > 0 ? 'fill-current text-emerald-500' : ''}`} />
              </button>
              <button onClick={() => toggleChrome('highlights')} className={barButton(panel === 'highlights')} title="Highlights">
                <Highlighter className="h-5 w-5" />
              </button>
              <button
                onClick={() => toggleChrome('appearance')}
                className={barButton(panel === 'appearance')}
                title="Reader Appearance & Typography"
              >
                <Type className="h-5 w-5" />
              </button>
              <button
                onClick={() => updatePref('theme', palette.scheme === 'dark' ? 'sepia' : theme === 'sepia' ? 'light' : 'dark')}
                className={`${barButton()} max-sm:hidden`}
                title={`Theme: ${theme} (click to cycle)`}
              >
                {palette.scheme === 'dark' ? <Sun className="h-5 w-5" /> : <Moon className="h-5 w-5" />}
              </button>
              {canFullscreen && (
                <button
                  onClick={toggleFullscreen}
                  className={barButton()}
                  title={isFullscreen ? 'Exit Full Screen' : 'Full Screen'}
                >
                  {isFullscreen ? <Minimize className="h-5 w-5" /> : <Maximize className="h-5 w-5" />}
                </button>
              )}
            </div>

            {panel === 'appearance' && (
              <AppearancePanel
                prefs={prefs}
                onChange={updatePref}
                status={status}
                onStatus={(next) => {
                  setStatus(next);
                  onSetStatus([book.id], next);
                }}
                pdf={book.format === 'pdf'}
              />
            )}
          </header>

          <div className="relative flex-1">
            {panel === 'contents' && (
              <ContentsPanel
                contents={contents}
                currentId={tocId}
                bookmarks={bookmarks}
                xray={xray}
                onOpenItem={(item) => item.href && jumpTo(item.href)}
                onOpenBookmark={(mark) => void openBookmark(mark)}
                onDeleteBookmark={removeBookmark}
              />
            )}

            {panel === 'search' && <SearchPanel search={search} onOpen={(hit) => jumpTo(hit.target)} />}

            {panel === 'highlights' && (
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

          {!loading && !errorMsg && (
            <ReaderFooter
              background={palette.bg}
              color={palette.fg}
              percent={percent}
              rtl={viewRef.current?.book?.dir === 'rtl'}
              pages={book.format === 'pdf' ? pdfTotal : undefined}
              timeLeft={timeLeft}
              labelAt={labelAt}
              onSeek={seek}
              backLabel={backLabel}
              onBack={goBack}
              onListen={
                canReadAloud && book.format !== 'pdf' && book.format !== 'cbz' && readAloud.state === 'off'
                  ? () => {
                      hideChrome();
                      readAloud.play();
                    }
                  : undefined
              }
            />
          )}
        </div>
      )}

      {(readAloud.state !== 'off' || (!chromeVisible && justJumped && backLabel)) && (
        <div className={`pointer-events-none absolute inset-x-0 z-20 ${chromeVisible ? 'bottom-24' : 'bottom-2'}`}>
          {!chromeVisible && justJumped && backLabel && (
            <button
              onClick={goBack}
              className="pointer-events-auto mx-auto mb-3 flex items-center gap-1.5 rounded-full border border-slate-700/60 bg-slate-900 px-4 py-2 text-xs font-medium text-slate-100 shadow-2xl"
            >
              <Undo2 className="h-4 w-4" />
              {backLabel}
            </button>
          )}
          {readAloud.state !== 'off' && (
            <SpeechBar
              speech={readAloud}
              rate={prefs.speechRate}
              voice={prefs.speechVoice}
              onRate={(v) => updatePref('speechRate', v)}
              onVoice={(v) => updatePref('speechVoice', v)}
            />
          )}
        </div>
      )}

      {/* Phones turn pages by tapping, so the arrows are only for mouse users. */}
      {chromeVisible && panel === null && (
        <>
          <button
            onClick={goPrev}
            className="absolute bottom-28 left-6 z-30 rounded-full bg-slate-900/80 p-3 text-slate-100 shadow-lg hover:bg-slate-800 [@media(pointer:coarse)]:hidden"
            title="Previous Page"
          >
            <ChevronLeft className="h-5 w-5" />
          </button>
          <button
            onClick={goNext}
            className="absolute bottom-28 right-6 z-30 rounded-full bg-slate-900/80 p-3 text-slate-100 shadow-lg hover:bg-slate-800 [@media(pointer:coarse)]:hidden"
            title="Next Page"
          >
            <ChevronRight className="h-5 w-5" />
          </button>
        </>
      )}

      {highlights.popover && <HighlightPopover key={highlights.popover.id} {...highlights.popover} />}

      {lookup && (
        <LookupSheet
          key={lookup}
          term={lookup}
          language={language}
          xray={xray ? findXRay(xray, lookup) : []}
          onClose={() => setLookup(null)}
        />
      )}

      {/* Always here, since a note can only be laid out inside the page. */}
      <div
        role="dialog"
        aria-label="Footnote"
        aria-hidden={!footnote}
        style={surface}
        className={`fixed inset-x-0 bottom-0 z-40 mx-auto flex h-[40vh] max-w-xl flex-col rounded-t-2xl border border-slate-500/30 shadow-2xl ${
          footnote ? '' : 'pointer-events-none invisible'
        }`}
      >
        <div className="flex items-center justify-between border-b border-slate-500/20 px-4 py-2 text-xs">
          <button
            onClick={() => {
              const href = footnote?.href;
              closeFootnote();
              if (href) jumpTo(href);
            }}
            className="rounded-lg px-2 py-1.5 hover:bg-slate-500/15"
          >
            Go to note
          </button>
          <button onClick={closeFootnote} className="rounded-lg p-1.5 hover:bg-slate-500/15" title="Close">
            <X className="h-4 w-4" />
          </button>
        </div>
        <div ref={footnoteHostRef} className="min-h-0 flex-1" />
      </div>
    </div>
  );
};
