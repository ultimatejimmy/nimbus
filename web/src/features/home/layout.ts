/** The home screen's layout: which modules, in what order, and how each one looks. */
import { QUOTE_SOURCES, QuoteSource } from './quotes';

export type ModuleSize = 's' | 'm' | 'l';
export type ModuleStyle = 'classic' | 'bold';
export type ModuleColor =
  | 'yellow' | 'orange' | 'red' | 'pink' | 'lilac'
  | 'violet' | 'blue' | 'navy' | 'teal' | 'mint'
  | 'green' | 'lime' | 'sand' | 'graphite' | 'book';
export type ThemeId = 'mixed' | 'classic' | 'bold';

interface ModuleDef {
  label: string;
  about: string;
  size: ModuleSize;
  /** The color used when the module is Bold. */
  color: ModuleColor;
  /** Bold in the Mixed theme. */
  mixedBold?: boolean;
  /** Takes a row's spare width first. */
  wide?: boolean;
  /** Always takes the whole row; its size sets how tall it is. */
  banner?: boolean;
  /** Can be added more than once. */
  many?: boolean;
}

export const MODULES = {
  continue: { label: 'Continue reading', about: 'Pick up where you left off', size: 'm', color: 'book', banner: true },
  today: { label: 'Today', about: 'Minutes read against your daily goal', size: 's', color: 'yellow', mixedBold: true },
  week: { label: 'Your week', about: 'Minutes read over the last seven days', size: 'm', color: 'blue', wide: true },
  highlight: { label: 'Quote of the day', about: 'A famous line or one of your highlights', size: 'm', color: 'lilac', mixedBold: true },
  series: { label: 'Next in series', about: 'The next book in a series you read', size: 'm', color: 'teal' },
  added: { label: 'Recently added', about: 'The newest books in your library', size: 'm', color: 'orange', wide: true },
  streak: { label: 'Streak', about: 'Days in a row you have read', size: 's', color: 'green', mixedBold: true },
  year: { label: 'Books this year', about: 'Finished books against your goal', size: 'm', color: 'orange', mixedBold: true, wide: true },
  people: { label: "Who's who", about: "X-Ray people, up to where you are", size: 'm', color: 'pink' },
  tonight: { label: 'Finish tonight', about: 'Books you can end in the time you have', size: 'm', color: 'navy' },
  hours: { label: 'When you read', about: 'Your best hours of the day', size: 'm', color: 'violet', wide: true },
  folder: { label: 'A folder', about: 'Any library folder as its own row', size: 'm', color: 'teal', wide: true, many: true },
} satisfies Record<string, ModuleDef>;

export type ModuleType = keyof typeof MODULES;
export const moduleDef = (type: ModuleType): ModuleDef => MODULES[type];
export const MODULE_TYPES = Object.keys(MODULES) as ModuleType[];

export interface HomeModule {
  id: string;
  type: ModuleType;
  size: ModuleSize;
  style: ModuleStyle;
  color: ModuleColor;
  /** Which library folder a folder module shows. */
  folder?: string;
  /** Where a quote module's quotes come from; both when not set. */
  quotes?: QuoteSource;
}

export interface HomeLayout {
  modules: HomeModule[];
  /** Unix seconds of the last change; 0 for a layout nobody has changed. */
  updated_at: number;
}

export const SIZES: [ModuleSize, string][] = [
  ['s', 'Small'],
  ['m', 'Medium'],
  ['l', 'Large'],
];
export const COLORS: [ModuleColor, string][] = [
  ['yellow', 'Yellow'],
  ['orange', 'Orange'],
  ['red', 'Red'],
  ['pink', 'Pink'],
  ['lilac', 'Lilac'],
  ['violet', 'Violet'],
  ['blue', 'Light blue'],
  ['navy', 'Navy'],
  ['teal', 'Teal'],
  ['mint', 'Mint'],
  ['green', 'Green'],
  ['lime', 'Lime'],
  ['sand', 'Sand'],
  ['graphite', 'Graphite'],
  ['book', "Match the book you're reading"],
];
export const THEMES: [ThemeId, string, string][] = [
  ['mixed', 'Mixed', 'Some of each. The default.'],
  ['classic', 'Classic', 'Quiet cards, with color from your book.'],
  ['bold', 'Bold', 'Every module in full color.'],
];

export function themeStyle(theme: ThemeId, type: ModuleType): ModuleStyle {
  if (theme !== 'mixed') return theme;
  return moduleDef(type).mixedBold ? 'bold' : 'classic';
}

export function newModule(type: ModuleType, theme: ThemeId, taken: string[] = [], folder?: string): HomeModule {
  let id: string = type;
  for (let n = 2; taken.includes(id); n++) id = `${type}-${n}`;
  const { size, color } = moduleDef(type);
  return { id, type, size, style: themeStyle(theme, type), color, ...(folder ? { folder } : {}) };
}

export const DEFAULT_LAYOUT: HomeLayout = {
  modules: (['continue', 'today', 'week', 'highlight', 'series', 'added', 'streak'] as ModuleType[]).map((t) =>
    newModule(t, 'mixed'),
  ),
  updated_at: 0,
};

/** A theme sets every module's style and color, and leaves the modules, order and sizes alone. */
export function applyTheme(modules: HomeModule[], theme: ThemeId): HomeModule[] {
  return modules.map((m) => ({ ...m, style: themeStyle(theme, m.type), color: moduleDef(m.type).color }));
}

/** The theme these modules follow, or null once any of them has been restyled by hand. */
export function currentTheme(modules: HomeModule[]): ThemeId | null {
  const follows = (theme: ThemeId) =>
    modules.every(
      (m) =>
        m.style === themeStyle(theme, m.type) && (m.style === 'classic' || m.color === moduleDef(m.type).color),
    );
  return THEMES.map(([id]) => id).find(follows) ?? null;
}

/** Puts one module where another one is, moving the ones between along. */
export function moveModule(ids: string[], id: string, target: string): string[] {
  const from = ids.indexOf(id);
  const to = ids.indexOf(target);
  if (from < 0 || to < 0 || from === to) return ids;
  const next = ids.filter((x) => x !== id);
  next.splice(to, 0, id);
  return next;
}

const COLUMNS = 12;
const WIDTH: Record<ModuleSize, number> = { s: 3, m: 4, l: 12 };
/** A small module looks empty beyond half the screen. */
const WIDEST: Record<ModuleSize, number> = { s: 6, m: 12, l: 12 };

/** Columns out of 12 for each module on a wide screen. Rows are stretched so they have no gaps. */
export function wideSpans(modules: Pick<HomeModule, 'type' | 'size'>[]): number[] {
  const spans = modules.map((m) => (moduleDef(m.type).banner ? COLUMNS : WIDTH[m.size]));
  const fill = (row: number[]) => {
    let spare = COLUMNS - row.reduce((n, i) => n + spans[i], 0);
    // Wide modules first, then medium ones, then small.
    const rank = (i: number) => (modules[i].size === 's' ? 2 : moduleDef(modules[i].type).wide ? 0 : 1);
    const order = [...row].sort((a, b) => rank(a) - rank(b));
    while (spare > 0) {
      const before = spare;
      for (const i of order) {
        if (spare > 0 && spans[i] < WIDEST[modules[i].size]) {
          spans[i]++;
          spare--;
        }
      }
      if (spare === before) break;
    }
  };
  let row: number[] = [];
  let used = 0;
  spans.forEach((span, i) => {
    if (used + span > COLUMNS) {
      fill(row);
      row = [];
      used = 0;
    }
    row.push(i);
    used += span;
  });
  fill(row);
  return spans;
}

/** Columns out of 2 on a phone: small modules pair up, and one left alone takes the row. */
export function phoneSpans(modules: Pick<HomeModule, 'type' | 'size'>[]): number[] {
  const spans = modules.map(() => 2);
  const small = (m: Pick<HomeModule, 'type' | 'size'>) => m.size === 's' && !moduleDef(m.type).banner;
  for (let i = 0; i + 1 < modules.length; i++) {
    if (small(modules[i]) && small(modules[i + 1])) {
      spans[i] = 1;
      spans[++i] = 1;
    }
  }
  return spans;
}

const isOneOf = <T extends string>(value: unknown, list: readonly T[]): value is T => list.includes(value as T);

/** A layout read from storage, without anything this version does not know. Null when it is not a layout. */
export function readLayout(raw: unknown): HomeLayout | null {
  const data = raw as Partial<HomeLayout> | null;
  if (!data || !Array.isArray(data.modules)) return null;
  const modules: HomeModule[] = [];
  for (const m of data.modules as Partial<HomeModule>[]) {
    if (!m || !isOneOf(m.type, MODULE_TYPES)) continue;
    const def = moduleDef(m.type);
    if (!def.many && modules.some((x) => x.type === m.type)) continue;
    const base = newModule(m.type, 'mixed', modules.map((x) => x.id));
    modules.push({
      id: typeof m.id === 'string' && !modules.some((x) => x.id === m.id) ? m.id : base.id,
      type: m.type,
      size: isOneOf(m.size, SIZES.map(([s]) => s)) ? m.size : base.size,
      style: isOneOf(m.style, ['classic', 'bold'] as const) ? m.style : base.style,
      color: isOneOf(m.color, COLORS.map(([c]) => c)) ? m.color : base.color,
      ...(typeof m.folder === 'string' ? { folder: m.folder } : {}),
      ...(isOneOf(m.quotes, QUOTE_SOURCES.map(([q]) => q)) ? { quotes: m.quotes } : {}),
    });
  }
  return { modules, updated_at: Number(data.updated_at) || 0 };
}
