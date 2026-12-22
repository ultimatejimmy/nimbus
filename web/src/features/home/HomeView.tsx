import '@fontsource-variable/literata/wght.css';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { CloudLightning, GripVertical, LayoutDashboard, Paintbrush, Palette, X } from 'lucide-react';
import { AnnotationRecord, BookCatalogEntry, ProgressRecord, ReadingGoals, ReadingSession } from '../../cloud/types';
import { allFolders, booksInFolder } from '../../sync/folders';
import { primaryButton, secondaryButton } from '../library/FolderParts';
import { visibleXRay, XRayFile } from '../reader/xray';
import { dayKey, finishDates, indexByDay, streaks } from '../stats/statsCalc';
import { CustomizePanel } from './CustomizePanel';
import { useCoverColors } from './coverColor';
import {
  allSeries, currentBooks, finishedIn, greeting, hoursOfDay, lastFiveWeeks, lastSevenDays, nextInSeries, passages, recentlyAdded,
} from './homeData';
import {
  applyTheme, currentTheme, DEFAULT_LAYOUT, HomeLayout, HomeModule, moduleDef, ModuleSize, ModuleType, moveModule, newModule, phoneSpans, wideSpans,
} from './layout';
import { moduleColors } from './look';
import { HomePage, ModulePage } from './ModulePage';
import { HomeData, HomeTarget, ModuleBody } from './modules';
import { useHold } from './useHold';
import { useModuleDrag } from './useModuleDrag';

interface Props {
  books: BookCatalogEntry[];
  progressByBook: Record<string, ProgressRecord>;
  annotationsByBook: Record<string, AnnotationRecord[]>;
  sessions: ReadingSession[];
  goals: ReadingGoals;
  coverUrls: Record<string, string>;
  layout: HomeLayout;
  /** The modules being arranged, or null when not customizing. */
  draft: HomeModule[] | null;
  onDraft: (next: HomeModule[] | null) => void;
  onSave: (modules: HomeModule[]) => void;
  onLoadXRay: (bookId: string) => Promise<XRayFile | null>;
  onOpenBook: (book: BookCatalogEntry) => void;
  /** The full page being shown instead of the modules. */
  page: HomePage | null;
  onGo: (target: HomeTarget) => void;
  onBack: () => void;
}

export const HomeView: React.FC<Props> = (props) => {
  const { books, progressByBook, annotationsByBook, sessions, goals, coverUrls, layout, draft, onDraft } = props;
  const now = new Date();
  const todayId = dayKey(now);
  const editing = draft !== null;
  const modules = draft ?? layout.modules;

  const reading = useMemo(() => {
    const today = new Date();
    const days = indexByDay(sessions);
    const finished = finishDates(sessions, progressByBook);
    const run = streaks(days, today);
    const current = currentBooks(books, progressByBook, sessions, today);
    return {
      current,
      todayBooks: [...(days.get(dayKey(today))?.byBook || [])]
        .map(([id, seconds]) => ({ book: books.find((b) => b.id === id && !b.deleted), minutes: Math.round(seconds / 60) }))
        .filter((t): t is { book: BookCatalogEntry; minutes: number } => !!t.book && t.minutes > 0)
        .sort((a, b) => b.minutes - a.minutes),
      todayMinutes: Math.round((days.get(dayKey(today))?.seconds || 0) / 60),
      week: lastSevenDays(days, today),
      streak: run.current?.length || 0,
      bestStreak: run.best?.length || 0,
      fiveWeeks: lastFiveWeeks(days, today),
      series: nextInSeries(books, progressByBook, finished, current),
      finished,
      finishedThisYear: finishedIn(today.getFullYear(), books, finished),
      hours: hoursOfDay(sessions, today),
    };
  }, [books, progressByBook, sessions, todayId]);
  const series = useMemo(() => allSeries(books, reading.series.map((s) => s.name)), [books, reading]);
  const added = useMemo(() => recentlyAdded(books), [books]);
  const quotes = useMemo(() => passages(books, annotationsByBook), [books, annotationsByBook]);
  const folders = useMemo(() => [...allFolders(books)].sort((a, b) => a.localeCompare(b, undefined, { numeric: true })), [books]);

  const open = reading.current[0];
  const bookColors = useCoverColors(open && coverUrls[open.book.id]);
  const xray = useXRay(open?.book.id, props.onLoadXRay);
  const people = useMemo(
    () => (xray && open ? visibleXRay(xray, [], open.percent).filter((e) => e.kind === 'characters') : []),
    [xray, open?.percent],
  );
  const chapters = useMemo(() => (Array.isArray(xray?.toc) ? xray.toc.map((t) => t.percent) : []), [xray]);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [sheet, setSheet] = useState(false);
  const [spoken, setSpoken] = useState('');
  const grid = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLElement>(null);
  const selected = (editing && modules.find((m) => m.id === selectedId)) || null;

  const data: HomeData = {
    ...reading,
    today: now,
    goals,
    coverUrls,
    chapters,
    people,
    passages: quotes,
    books,
    added,
    folderBooks: (path) =>
      booksInFolder(books, path).sort(
        (a, b) => (a.series_index ?? 1e9) - (b.series_index ?? 1e9) || a.title.localeCompare(b.title, undefined, { numeric: true }),
      ),
    onOpen: props.onOpenBook,
    allSeries: series,
    onGo: props.onGo,
  };

  const byId = (ids: string[]) => ids.map((id) => modules.find((m) => m.id === id)!);
  const drag = useModuleDrag(modules.map((m) => m.id), (ids) => onDraft(byId(ids)));
  const arranged = byId(drag.order);
  const wide = wideSpans(arranged);
  const phone = phoneSpans(arranged);

  const cell = (id: string) => grid.current?.querySelector<HTMLElement>(`[data-module="${CSS.escape(id)}"]`);
  const showCell = (id: string) => {
      const el = cell(id);
      if (!el) return;
      const { top, bottom } = el.getBoundingClientRect();
      const floor = window.matchMedia('(min-width: 1280px)').matches ? window.innerHeight : window.innerHeight * 0.45;
      // Above the sheet on a phone, so changes can be seen as they are made.
      if (top < 130 || bottom > floor) el.scrollIntoView({ block: 'start' });
    };
  const select = (id: string) => {
    setSelectedId(id);
    setSheet(true);
  };
  useEffect(() => {
    panel.current?.scrollTo(0, 0);
    if (editing && selectedId && sheet) showCell(selectedId);
  }, [selectedId, sheet]);

  const hold = useHold((id) => {
    onDraft(layout.modules);
    select(id);
  });

  const leave = () => {
    setSelectedId(null);
    setSheet(false);
  };
  const add = (type: ModuleType) => {
    const made = newModule(type, currentTheme(modules) ?? 'mixed', modules.map((m) => m.id), type === 'folder' ? folders[0] : undefined);
    onDraft([...modules, made]);
    select(made.id);
    setSpoken(`${moduleDef(type).label} added`);
  };
  const remove = (id: string) => {
    onDraft(modules.filter((m) => m.id !== id));
    if (id === selectedId) leave();
    setSpoken('Module removed');
  };
  const nudge = (id: string, step: number) => {
    const at = modules.findIndex((m) => m.id === id);
    const target = modules[at + step];
    if (!target) return;
    onDraft(byId(moveModule(modules.map((m) => m.id), id, target.id)));
    setSpoken(`Moved to position ${at + step + 1} of ${modules.length}`);
    requestAnimationFrame(() => cell(id)?.querySelector<HTMLElement>('[data-grip]')?.focus());
  };

  if (props.page && !editing) return <ModulePage page={props.page} data={data} onBack={props.onBack} />;

  return (
    <div className={editing && sheet ? 'pb-[60vh] xl:pb-0' : editing ? 'pb-24 xl:pb-0' : ''}>
      {editing ? (
        <div className="sticky top-[57px] z-20 -mx-4 mb-4 flex flex-wrap items-center gap-2 bg-page/95 px-4 py-3 backdrop-blur dark:bg-slate-950/95">
          <div className="mr-auto">
            <h2 className="text-xl font-semibold tracking-tight sm:text-2xl">Customize<span className="hidden sm:inline"> Home</span></h2>
            <p className="hidden text-sm text-slate-600 dark:text-slate-400 sm:block">Drag a module by its handle to move it, or select it to change how it looks.</p>
          </div>
          <button onClick={() => { onDraft(DEFAULT_LAYOUT.modules); leave(); }} className="h-11 rounded-lg px-3 text-sm font-medium text-slate-600 hover:underline dark:text-slate-400">Reset</button>
          <button onClick={() => { onDraft(null); leave(); }} className={`${secondaryButton} h-11`}>Cancel</button>
          <button onClick={() => { props.onSave(modules); leave(); }} className={`${primaryButton} h-11`}>Done</button>
        </div>
      ) : (
        <div className="mb-4 flex items-center justify-between gap-4">
          <div>
            {/* The top bar has no room for the name on phones. */}
            <p className="mb-0.5 flex items-center gap-1.5 text-sm font-semibold tracking-tight text-emerald-700 dark:text-emerald-400 sm:hidden">
              <CloudLightning className="h-4 w-4" /> Nimbus
            </p>
            <h2 className="text-2xl font-semibold tracking-tight">{greeting(now)}</h2>
          </div>
          <button onClick={() => onDraft(layout.modules)} className={`${secondaryButton} h-11 !px-3.5`}>
            <LayoutDashboard className="h-4 w-4" /> Customize
          </button>
        </div>
      )}
      <p className="sr-only" aria-live="polite">{spoken}</p>

      <div className="flex items-start gap-6">
        <div ref={grid} className="grid min-w-0 flex-1 grid-cols-2 gap-3 lg:grid-cols-12 lg:gap-5">
          {modules.map((m) => {
            const at = drag.order.indexOf(m.id);
            const name = m.type === 'folder' && m.folder ? `${moduleDef(m.type).label}, ${m.folder}` : moduleDef(m.type).label;
            const lifted = drag.dragging === m.id;
            const mark = lifted || (!drag.dragging && selected?.id === m.id);
            return (
              <section
                key={m.id}
                data-module={m.id}
                aria-label={name}
                {...(editing ? {} : hold(m.id))}
                onClick={(e) => {
                  if (editing) return select(m.id);
                  // Buttons inside do their own thing, and marking text with the mouse is not a click.
                  if ((e.target as Element).closest('button, a') || window.getSelection()?.toString()) return;
                  // The module holds its narrow and full versions, one of them hidden.
                  [...e.currentTarget.querySelectorAll<HTMLElement>('[data-open]')].find((el) => el.offsetWidth > 0)?.click();
                }}
                style={{ ...moduleColors(m, bookColors), order: at, '--phone': phone[at], '--wide': wide[at], ...(editing ? { '--above': '4.75rem' } : {}) } as React.CSSProperties}
                className={`home-cell home-classic relative isolate flex min-w-0 overflow-hidden scroll-mt-36 flex-col rounded-2xl p-[var(--p)] ${m.style === 'classic' && m.type !== 'continue' ? 'home-page' : ''} ${
                  m.type === 'continue' ? (m.style === 'bold' ? '' : CLASSIC_BANNER[m.size]) : 'min-h-[10.5rem] lg:min-h-[15.75rem]'
                } cursor-pointer ${editing ? 'select-none' : 'home-hold transition-shadow hover:shadow-lg'} ${mark ? 'z-10 outline outline-[3px] outline-offset-[3px] outline-emerald-500' : ''} ${lifted ? 'opacity-80 shadow-2xl' : ''}`}
              >
                {editing && (
                  <div className="relative z-10 mb-3 flex items-center justify-between gap-1" onClick={(e) => e.stopPropagation()}>
                    <button
                      data-grip
                      onPointerDown={drag.start(m.id)}
                      onKeyDown={(e) => {
                        const step = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 }[e.key];
                        if (!step) return;
                        e.preventDefault();
                        nudge(m.id, step);
                      }}
                      aria-label={`Move ${name}. Use the arrow keys, or drag.`}
                      className={`${EDIT_BUTTON} touch-none ${lifted ? 'cursor-grabbing' : 'cursor-grab'}`}
                    >
                      <GripVertical className="h-[18px] w-[18px]" />
                    </button>
                    <span className="flex gap-1 lg:gap-1.5">
                      <button onClick={() => select(m.id)} aria-label={`Change how ${name} looks`} title="Style, color and size" className={EDIT_BUTTON}>
                        <Paintbrush className="h-[18px] w-[18px]" />
                      </button>
                      <button onClick={() => remove(m.id)} aria-label={`Remove ${name}`} title="Remove" className={EDIT_BUTTON}>
                        <X className="h-[18px] w-[18px]" />
                      </button>
                    </span>
                  </div>
                )}
                <div {...(editing ? { inert: '' } : {})} className={`flex min-w-0 flex-1 flex-col ${editing ? 'pointer-events-none' : ''}`}>
                  <ModuleBody module={m} data={data} />
                </div>
              </section>
            );
          })}
          {modules.length === 0 && (
            <p className="col-span-full rounded-2xl border border-dashed border-slate-300 p-12 text-center text-sm text-slate-600 dark:border-slate-700 dark:text-slate-400">
              {editing ? 'No modules. Add one from the list.' : 'Your home screen is empty. Use Customize to add modules.'}
            </p>
          )}
        </div>

        {editing && (
          <aside
            ref={panel}
            aria-label={selected ? 'Module options' : 'Themes and modules'}
            className={`${sheet ? 'block' : 'hidden'} fixed inset-x-0 bottom-0 z-40 max-h-[55vh] overflow-y-auto overscroll-contain rounded-t-3xl border border-slate-200 bg-white p-5 shadow-[0_-12px_40px_rgb(0_0_0/0.25)] dark:border-slate-700 dark:bg-slate-900 xl:sticky xl:inset-x-auto xl:bottom-auto xl:top-[9.5rem] xl:z-10 xl:block xl:max-h-[calc(100vh-10.5rem)] xl:w-[20.5rem] xl:shrink-0 xl:rounded-2xl xl:shadow-none`}
          >
            <CustomizePanel
              modules={modules}
              selected={selected}
              data={data}
              bookColors={bookColors}
              folders={folders}
              onTheme={(theme) => onDraft(applyTheme(modules, theme))}
              onAdd={add}
              onChange={(id, change) => onDraft(modules.map((m) => (m.id === id ? { ...m, ...change } : m)))}
              onRemove={remove}
              onBack={() => setSelectedId(null)}
              onClose={leave}
            />
          </aside>
        )}
      </div>

      {editing && !sheet && (
        <button onClick={() => setSheet(true)} className={`${primaryButton} fixed bottom-5 left-1/2 z-30 h-12 -translate-x-1/2 whitespace-nowrap !rounded-full !px-6 shadow-xl xl:hidden`}>
          <Palette className="h-5 w-5" /> Themes and modules
        </button>
      )}
    </div>
  );
};

const CLASSIC_BANNER: Record<ModuleSize, string> = { s: 'lg:min-h-[17rem]', m: 'lg:min-h-[23rem]', l: 'lg:min-h-[28rem]' };

const EDIT_BUTTON =
  'flex h-11 w-10 shrink-0 items-center justify-center rounded-xl bg-white text-slate-900 shadow-sm ring-1 ring-black/10 transition hover:bg-slate-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-emerald-500 lg:h-10 lg:w-10';

// Kept while the app is open, so going back to Home does not ask the cloud again.
const loadedXRay = new Map<string, XRayFile | null>();

function useXRay(bookId: string | undefined, load: (id: string) => Promise<XRayFile | null>): XRayFile | null {
  const [, redraw] = useState(0);
  const loader = useRef(load);
  loader.current = load;
  useEffect(() => {
    if (!bookId || loadedXRay.has(bookId)) return;
    let live = true;
    loader.current(bookId).then(
      (file) => {
        loadedXRay.set(bookId, file);
        if (live) redraw((n) => n + 1);
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [bookId]);
  return (bookId && loadedXRay.get(bookId)) || null;
}
