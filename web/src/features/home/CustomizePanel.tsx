import React from 'react';
import {
  ArrowLeft, BookOpen, CalendarDays, Check, Clock, Flame, Folder, Hourglass, Library, LucideIcon, Plus, Quote, Sparkles, Target,
  Timer, Trash2, Users, X,
} from 'lucide-react';
import {
  COLORS, currentTheme, HomeModule, moduleDef, MODULE_TYPES, ModuleStyle, ModuleType, SIZES, ThemeId, THEMES, themeStyle,
} from './layout';
import type { BookColors } from './coverColor';
import { moduleColors, swatch, swatchInk } from './look';
import { HomeData, ModuleBody } from './modules';
import { QUOTE_SOURCES } from './quotes';

const ICONS: Record<ModuleType, LucideIcon> = {
  continue: BookOpen, today: Timer, week: CalendarDays, highlight: Quote, series: Library, added: Sparkles, streak: Flame,
  year: Target, people: Users, tonight: Hourglass, hours: Clock, folder: Folder,
};

const MUTED = 'text-slate-600 dark:text-slate-400';
const RING = 'ring-2 ring-emerald-600 ring-offset-2 ring-offset-white dark:ring-emerald-400 dark:ring-offset-slate-900';
const iconButton = 'flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-slate-700 transition hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800';

interface Props {
  modules: HomeModule[];
  selected: HomeModule | null;
  data: HomeData;
  bookColors: BookColors;
  folders: string[];
  onTheme: (theme: ThemeId) => void;
  onAdd: (type: ModuleType) => void;
  onChange: (id: string, change: Partial<HomeModule>) => void;
  onRemove: (id: string) => void;
  /** Leaves one module's options. */
  onBack: () => void;
  /** Closes the panel, on screens where it slides up from the bottom. */
  onClose: () => void;
}

export const CustomizePanel: React.FC<Props> = (p) => (p.selected ? <ModuleOptions {...p} module={p.selected} /> : <Overview {...p} />);

const PREVIEW = ['continue', 'today', 'week', 'highlight'] as const;

const Overview: React.FC<Props> = ({ modules, bookColors, onTheme, onAdd, onClose }) => {
  const theme = currentTheme(modules);
  const missing = MODULE_TYPES.filter((t) => moduleDef(t).many || !modules.some((m) => m.type === t));
  return (
    <>
      <div className="flex items-center justify-between">
        <h3 className="text-lg font-semibold">Theme</h3>
        <button onClick={onClose} aria-label="Close" className={`${iconButton} -mr-2 xl:hidden`}><X className="h-5 w-5" /></button>
      </div>
      <div className="mt-2 space-y-2.5" role="group" aria-label="Theme">
        {THEMES.map(([id, label, about]) => (
          <button
            key={id}
            onClick={() => onTheme(id)}
            aria-pressed={theme === id}
            className={`flex w-full items-center gap-3.5 rounded-xl bg-slate-100 p-3 text-left dark:bg-slate-800/70 ${theme === id ? RING : ''}`}
          >
            <span aria-hidden="true" className="grid w-20 shrink-0 grid-cols-3 gap-1">
              {PREVIEW.map((type, i) => (
                <span
                  key={type}
                  className={`rounded ${i === 0 ? 'col-span-3 h-5' : 'h-4 bg-slate-300 dark:bg-slate-600'}`}
                  style={
                    i === 0 ? { background: bookColors.main }
                    : themeStyle(id, type) === 'bold' ? { background: swatch(moduleDef(type).color, bookColors.main) }
                    : undefined
                  }
                />
              ))}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-[15px] font-semibold">{label}</span>
              <span className={`block text-[13px] leading-snug ${MUTED}`}>{about}</span>
            </span>
            {theme === id && <Check className="h-5 w-5 shrink-0 text-emerald-600 dark:text-emerald-400" />}
          </button>
        ))}
      </div>
      <p className={`mt-3 text-[13px] leading-relaxed ${MUTED}`}>
        {theme ? 'A theme sets the style and color of every module. You can still change any of them. On Home, press and hold a module to come straight to its options.' : "You've styled some modules yourself. Choosing a theme replaces those styles."}
      </p>

      <h3 className="mt-6 text-lg font-semibold">Add a module</h3>
      <ul className="mt-2 space-y-1">
        {missing.map((type) => {
          const Icon = ICONS[type];
          const def = moduleDef(type);
          return (
            <li key={type}>
              <button onClick={() => onAdd(type)} className="flex w-full items-center gap-3 rounded-xl p-2 text-left transition hover:bg-slate-100 dark:hover:bg-slate-800">
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-slate-100 text-emerald-700 dark:bg-slate-800 dark:text-emerald-400">
                  <Icon className="h-5 w-5" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-semibold">{def.label}</span>
                  <span className={`block text-[13px] leading-snug ${MUTED}`}>{def.about}</span>
                </span>
                <Plus className="h-5 w-5 shrink-0" />
              </button>
            </li>
          );
        })}
      </ul>
    </>
  );
};

const STYLES: [ModuleStyle, string][] = [['classic', 'Classic'], ['bold', 'Bold']];
const SCALE = 0.5;

const Label: React.FC<{ children: React.ReactNode }> = ({ children }) => <h4 className="mb-2.5 mt-6 text-sm font-semibold">{children}</h4>;

const ModuleOptions: React.FC<Props & { module: HomeModule }> = ({ module, data, bookColors, folders, onChange, onRemove, onBack }) => {
  const set = (change: Partial<HomeModule>) => onChange(module.id, change);
  return (
    <>
      <div className="flex items-center gap-1">
        <button onClick={onBack} aria-label="Back to themes and modules" className={`${iconButton} -ml-2`}><ArrowLeft className="h-5 w-5" /></button>
        <h3 className="min-w-0 truncate text-lg font-semibold">{moduleDef(module.type).label}</h3>
      </div>

      {module.type === 'folder' && (
        <>
          <Label>Folder</Label>
          {folders.length ? (
            <select
              aria-label="Folder"
              value={module.folder || ''}
              onChange={(e) => set({ folder: e.target.value })}
              className="h-11 w-full rounded-xl border border-slate-300 bg-white px-3 text-sm dark:border-slate-700 dark:bg-slate-950"
            >
              {!folders.includes(module.folder || '') && <option value={module.folder || ''}>{module.folder || 'Choose a folder'}</option>}
              {folders.map((f) => <option key={f} value={f}>{f}</option>)}
            </select>
          ) : (
            <p className={`text-[13px] ${MUTED}`}>Your library has no folders yet. You can make one in the Library tab.</p>
          )}
        </>
      )}

      {module.type === 'highlight' && (
        <>
          <Label>Quotes from</Label>
          <div className="flex rounded-xl bg-slate-100 p-1 dark:bg-slate-800" role="group" aria-label="Quotes from">
            {QUOTE_SOURCES.map(([source, label]) => {
              const on = (module.quotes || 'mix') === source;
              return (
                <button key={source} onClick={() => set({ quotes: source })} aria-pressed={on} className={`h-10 flex-auto rounded-lg px-1.5 text-[13px] font-semibold transition ${on ? 'bg-emerald-600 text-white dark:bg-emerald-500 dark:text-slate-950' : ''}`}>
                  {label}
                </button>
              );
            })}
          </div>
        </>
      )}

      <Label>Style</Label>
      <div className="flex gap-4">
        {STYLES.map(([style, label]) => {
          const sample = { ...module, style };
          const on = module.style === style;
          return (
            <div key={style} className="relative min-w-0 flex-1 text-center">
              {/* The module itself, drawn small. It has buttons of its own, so the real button lies over it. */}
              <div aria-hidden="true" {...{ inert: '' }} className={`relative mb-2 h-[7.5rem] overflow-hidden rounded-xl ${on ? RING : 'ring-1 ring-slate-300 dark:ring-slate-700'}`}>
                <div
                  className="home-cell home-classic pointer-events-none absolute left-0 top-0 flex origin-top-left flex-col p-5 text-left font-normal"
                  style={{ ...moduleColors(sample, bookColors), width: `${100 / SCALE}%`, height: `${100 / SCALE}%`, transform: `scale(${SCALE})` }}
                >
                  <ModuleBody module={sample} data={data} />
                </div>
              </div>
              <button onClick={() => set({ style })} aria-pressed={on} className="text-sm font-semibold after:absolute after:inset-0 after:rounded-xl focus-visible:outline-none focus-visible:after:outline focus-visible:after:outline-2 focus-visible:after:outline-offset-4 focus-visible:after:outline-emerald-500">
                {label}
              </button>
            </div>
          );
        })}
      </div>

      {module.style === 'bold' ? (
        <>
          <Label>Color</Label>
          <div className="grid grid-cols-5 justify-items-center gap-x-2 gap-y-3">
            {COLORS.map(([color, label]) => {
              const on = module.color === color;
              return (
                <button
                  key={color}
                  onClick={() => set({ color })}
                  aria-label={label}
                  title={label}
                  aria-pressed={on}
                  className={`flex h-11 w-11 items-center justify-center rounded-full ${on ? RING : 'ring-1 ring-black/10 dark:ring-white/15'}`}
                  style={{ background: swatch(color, bookColors.main), color: swatchInk(color) }}
                >
                  {on ? <Check className="h-5 w-5" /> : color === 'book' ? <BookOpen className="h-[18px] w-[18px]" /> : null}
                </button>
              );
            })}
          </div>
          <p className={`mt-2.5 text-[13px] ${MUTED}`}>The book matches the cover of what you're reading.</p>
        </>
      ) : (
        <p className={`mt-4 text-[13px] ${MUTED}`}>
          {module.type === 'continue' ? "Classic takes its color from the book's cover." : 'Classic follows light and dark mode. Bold lets you choose a color.'}
        </p>
      )}

      <Label>Size</Label>
      <div className="flex rounded-xl bg-slate-100 p-1 dark:bg-slate-800" role="group" aria-label="Size">
        {SIZES.map(([size, label]) => (
          <button
            key={size}
            onClick={() => set({ size })}
            aria-pressed={module.size === size}
            className={`h-10 flex-1 rounded-lg text-sm font-semibold transition ${module.size === size ? 'bg-emerald-600 text-white dark:bg-emerald-500 dark:text-slate-950' : ''}`}
          >
            {label}
          </button>
        ))}
      </div>
      <p className={`mt-2.5 text-[13px] ${MUTED}`}>{moduleDef(module.type).banner ? 'Sets how tall the banner is.' : 'Modules stretch a little to fill their row.'}</p>

      <button
        onClick={() => onRemove(module.id)}
        className="mt-6 inline-flex h-11 w-full items-center justify-center gap-2 rounded-xl border border-slate-300 text-sm font-semibold text-rose-700 transition hover:bg-rose-50 dark:border-slate-700 dark:text-rose-300 dark:hover:bg-rose-950/40"
      >
        <Trash2 className="h-4 w-4" /> Remove from Home
      </button>
    </>
  );
};
