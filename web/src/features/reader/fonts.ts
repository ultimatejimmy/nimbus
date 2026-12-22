import atkinson400 from '@fontsource/atkinson-hyperlegible/400.css?inline';
import atkinson400i from '@fontsource/atkinson-hyperlegible/400-italic.css?inline';
import atkinson700 from '@fontsource/atkinson-hyperlegible/700.css?inline';
import atkinson700i from '@fontsource/atkinson-hyperlegible/700-italic.css?inline';
import dyslexic400 from '@fontsource/opendyslexic/400.css?inline';
import dyslexic400i from '@fontsource/opendyslexic/400-italic.css?inline';
import dyslexic700 from '@fontsource/opendyslexic/700.css?inline';
import dyslexic700i from '@fontsource/opendyslexic/700-italic.css?inline';
import inter from '@fontsource-variable/inter/wght.css?inline';
import interItalic from '@fontsource-variable/inter/wght-italic.css?inline';
import literata from '@fontsource-variable/literata/wght.css?inline';
import literataItalic from '@fontsource-variable/literata/wght-italic.css?inline';
import sourceSerif from '@fontsource-variable/source-serif-4/wght.css?inline';
import sourceSerifItalic from '@fontsource-variable/source-serif-4/wght-italic.css?inline';

export type FontId = 'literata' | 'source-serif' | 'inter' | 'atkinson' | 'opendyslexic' | 'mono' | 'publisher';

interface ReaderFont {
  id: FontId;
  label: string;
  /** Missing for the book's own fonts. */
  stack?: string;
  /** The @font-face rules. The files are only fetched once text uses them. */
  faces?: string[];
}

const SERIF = 'Georgia, "Times New Roman", serif';
const SANS = 'system-ui, -apple-system, sans-serif';

export const READER_FONTS: ReaderFont[] = [
  { id: 'literata', label: 'Literata', stack: `"Literata Variable", ${SERIF}`, faces: [literata, literataItalic] },
  {
    id: 'source-serif',
    label: 'Source Serif',
    stack: `"Source Serif 4 Variable", ${SERIF}`,
    faces: [sourceSerif, sourceSerifItalic],
  },
  { id: 'inter', label: 'Inter', stack: `"Inter Variable", ${SANS}`, faces: [inter, interItalic] },
  {
    id: 'atkinson',
    label: 'Atkinson Hyperlegible',
    stack: `"Atkinson Hyperlegible", ${SANS}`,
    faces: [atkinson400, atkinson400i, atkinson700, atkinson700i],
  },
  {
    id: 'opendyslexic',
    label: 'OpenDyslexic',
    stack: `"OpenDyslexic", ${SANS}`,
    faces: [dyslexic400, dyslexic400i, dyslexic700, dyslexic700i],
  },
  { id: 'mono', label: 'Monospace', stack: 'ui-monospace, SFMono-Regular, Menlo, monospace' },
  { id: 'publisher', label: "Book's own font" },
];

export const fontById = (id: string) => READER_FONTS.find((f) => f.id === id) || READER_FONTS[0];

/** Book pages have a blob: address, so font files need the full address of the site. */
export function absoluteUrls(css: string, origin: string): string {
  return css.replace(/url\((['"]?)\/(?!\/)/g, (_, quote) => `url(${quote}${origin}/`);
}

export function fontFaceCss(id: FontId): string {
  return absoluteUrls((fontById(id).faces || []).join('\n'), window.location.origin);
}

const PREVIEW_ID = 'nimbus-reader-fonts';

/** Lets the font menu show each name in its own typeface. */
export function loadFontPreviews() {
  if (document.getElementById(PREVIEW_ID)) return;
  const style = document.createElement('style');
  style.id = PREVIEW_ID;
  style.textContent = READER_FONTS.map((f) => fontFaceCss(f.id)).join('\n');
  document.head.append(style);
}
