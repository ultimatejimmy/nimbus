/** Reads the parts of a Calibre `metadata.opf` that Nimbus shows. */
import { BookDetails } from './folderBooks';

function decode(text: string): string {
  return text
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
    .trim();
}

function elements(xml: string, tag: string): { attrs: string; text: string }[] {
  const re = new RegExp(`<dc:${tag}\\b([^>]*)>([\\s\\S]*?)</dc:${tag}>`, 'g');
  return Array.from(xml.matchAll(re), (m) => ({ attrs: m[1], text: decode(m[2]) })).filter((e) => e.text);
}

function calibreMeta(xml: string, name: string): string {
  for (const tag of xml.match(/<meta\b[^>]*>/g) || []) {
    if (!tag.includes(`name="calibre:${name}"`)) continue;
    const content = /content="([^"]*)"/.exec(tag);
    if (content) return decode(content[1]);
  }
  return '';
}

export function parseOpf(xml: string): BookDetails {
  const identifier = (scheme: string) =>
    elements(xml, 'identifier').find((e) => e.attrs.toLowerCase().includes(`scheme="${scheme}"`))?.text || null;
  const index = Number(calibreMeta(xml, 'series_index'));
  const series = calibreMeta(xml, 'series') || null;
  return {
    title: elements(xml, 'title')[0]?.text,
    authors: elements(xml, 'creator').map((e) => e.text),
    series,
    series_index: series && Number.isFinite(index) && index > 0 ? index : null,
    isbn: identifier('isbn'),
    calibre_uuid: identifier('uuid'),
    language: elements(xml, 'language')[0]?.text || null,
    tags: elements(xml, 'subject').map((e) => e.text),
  };
}
