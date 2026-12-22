import type { FontId } from './fonts';

export type ThemeChoice = 'auto' | 'light' | 'sepia' | 'dark' | 'black';
export type ReaderTheme = Exclude<ThemeChoice, 'auto'>;

export interface ReaderPrefs {
  theme: ThemeChoice;
  fontFamily: FontId;
  fontSize: number;
  lineHeight: number;
  margin: 'narrow' | 'medium' | 'wide';
  flow: 'paginated' | 'scrolled';
  columns: '1' | '2' | '3';
  align: 'book' | 'justify' | 'left';
  hyphenate: boolean;
  keepAwake: boolean;
  speechRate: number;
  /** voiceURI of the chosen voice; empty picks one for the book's language. */
  speechVoice: string;
}

const READER_PREFS_KEY = 'nimbus_reader_prefs_v1';

export const DEFAULT_PREFS: ReaderPrefs = {
  theme: 'dark',
  fontFamily: 'literata',
  fontSize: 18,
  lineHeight: 1.6,
  margin: 'medium',
  flow: 'paginated',
  columns: '2',
  align: 'book',
  hyphenate: true,
  keepAwake: true,
  speechRate: 1,
  speechVoice: '',
};

// Names saved before there was a list of fonts.
const OLD_FONTS: Record<string, FontId> = { serif: 'literata', sans: 'inter' };

export function parsePrefs(raw: string | null): ReaderPrefs {
  try {
    const saved = JSON.parse(raw || '{}');
    const prefs = { ...DEFAULT_PREFS, ...saved };
    prefs.fontFamily = OLD_FONTS[prefs.fontFamily] || prefs.fontFamily;
    return prefs;
  } catch {
    return DEFAULT_PREFS;
  }
}

export function loadReaderPrefs(): ReaderPrefs {
  try {
    return parsePrefs(localStorage.getItem(READER_PREFS_KEY));
  } catch {
    return DEFAULT_PREFS;
  }
}

export function storeReaderPrefs(prefs: ReaderPrefs) {
  try {
    localStorage.setItem(READER_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // ignore
  }
}

export interface Palette {
  bg: string;
  fg: string;
  link: string;
  scheme: 'light' | 'dark';
}

export const PALETTES: Record<ReaderTheme, Palette> = {
  light: { bg: '#ffffff', fg: '#0f172a', link: '#059669', scheme: 'light' },
  sepia: { bg: '#f4ecd8', fg: '#433422', link: '#047857', scheme: 'light' },
  dark: { bg: '#090d16', fg: '#e2e8f0', link: '#34d399', scheme: 'dark' },
  black: { bg: '#000000', fg: '#d4d4d8', link: '#34d399', scheme: 'dark' },
};

export const resolveTheme = (choice: ThemeChoice, systemDark: boolean): ReaderTheme =>
  choice === 'auto' ? (systemDark ? 'dark' : 'light') : choice;

/** Set on running text, so headings, verse and centered lines keep the book's own alignment. */
export const BODY_TEXT_ATTR = 'data-nimbus-body';

export function buildReaderCss(prefs: ReaderPrefs, theme: ReaderTheme, fontFaces: string, fontStack?: string): string {
  const palette = PALETTES[theme];
  const fontRule = fontStack ? `font-family: ${fontStack} !important;` : '';
  const hyphens = prefs.hyphenate ? 'auto' : 'manual';
  const align =
    prefs.align === 'book'
      ? ''
      : `[${BODY_TEXT_ATTR}] { text-align: ${prefs.align === 'left' ? 'start' : 'justify'} !important; }`;

  return `
    ${fontFaces}
    :root {
      color-scheme: ${palette.scheme};
      /* Foliate paints the page edges with this. */
      --theme-bg-color: ${palette.bg};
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
    p, li, dd, blockquote, [${BODY_TEXT_ATTR}] {
      -webkit-hyphens: ${hyphens} !important;
      hyphens: ${hyphens} !important;
    }
    ${align}
    a, a * {
      color: ${palette.link} !important;
    }
    ::highlight(nimbus-speech) {
      background-color: ${palette.scheme === 'dark' ? '#065f46' : '#a7f3d0'};
    }
  `;
}

/** Marks the paragraphs that the alignment setting may change. */
export function markBodyText(doc: Document) {
  const win = doc.defaultView;
  if (!win) return;
  for (const el of Array.from(doc.querySelectorAll('p, li, dd, blockquote, div'))) {
    // A div only counts when it holds text itself, not when it wraps other blocks.
    if (el.localName === 'div' && !Array.from(el.childNodes).some((n) => n.nodeType === 3 && n.nodeValue?.trim())) continue;
    if (['justify', 'start', 'left', '-webkit-auto'].includes(win.getComputedStyle(el).textAlign)) {
      el.setAttribute(BODY_TEXT_ATTR, '');
    }
  }
}
