import { RefObject, useRef, useState } from 'react';

export interface SearchHit {
  /** A CFI, or a page number in a PDF. */
  target: string | number;
  label: string;
  pre: string;
  match: string;
  post: string;
}

const MAX_HITS = 300;
const CONTEXT = 50;

async function* searchPdf(doc: any, query: string): AsyncGenerator<{ hits: SearchHit[]; progress: number }> {
  const needle = query.toLocaleLowerCase();
  for (let page = 1; page <= doc.numPages; page++) {
    const content = await (await doc.getPage(page)).getTextContent();
    const text = content.items
      .map((i: any) => (i.str || '') + (i.hasEOL ? ' ' : ''))
      .join('')
      .replace(/\s+/g, ' ');
    const lower = text.toLocaleLowerCase();
    const hits: SearchHit[] = [];
    for (let at = lower.indexOf(needle); at !== -1; at = lower.indexOf(needle, at + needle.length)) {
      const end = at + needle.length;
      hits.push({
        target: page,
        label: `Page ${page}`,
        pre: (at > CONTEXT ? '…' : '') + text.slice(Math.max(0, at - CONTEXT), at),
        match: text.slice(at, end),
        post: text.slice(end, end + CONTEXT) + (end + CONTEXT < text.length ? '…' : ''),
      });
    }
    yield { hits, progress: page / doc.numPages };
  }
}

async function* searchBook(view: any, query: string): AsyncGenerator<{ hits: SearchHit[]; progress?: number }> {
  for await (const result of view.search({ query })) {
    if (result === 'done') return;
    if (result.subitems) {
      yield {
        hits: result.subitems.map((s: any) => ({ target: s.cfi, label: (result.label || '').trim(), ...s.excerpt })),
      };
    } else yield { hits: [], progress: result.progress };
  }
}

/** Search results are kept here so they survive the panel closing when one is opened. */
export function useBookSearch(viewRef: RefObject<any>, pdfRef: RefObject<any>) {
  const [query, setQuery] = useState('');
  const [searched, setSearched] = useState('');
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [progress, setProgress] = useState<number | null>(null);
  const token = useRef(0);

  const clear = () => {
    token.current++;
    setQuery('');
    setSearched('');
    setHits([]);
    setProgress(null);
    viewRef.current?.clearSearch?.();
  };

  const search = async () => {
    const wanted = query.trim().replace(/\s+/g, ' ');
    if (!wanted) return clear();
    const mine = ++token.current;
    setSearched(wanted);
    setHits([]);
    setProgress(0);
    const found: SearchHit[] = [];
    try {
      const results = pdfRef.current ? searchPdf(pdfRef.current, wanted) : searchBook(viewRef.current, wanted);
      for await (const part of results) {
        if (mine !== token.current) return;
        if (part.progress != null) setProgress(part.progress);
        if (part.hits.length === 0) continue;
        found.push(...part.hits);
        setHits(found.slice(0, MAX_HITS));
        if (found.length >= MAX_HITS) break;
      }
    } catch (e) {
      console.warn('Search failed', e);
    } finally {
      if (mine === token.current) setProgress(null);
    }
  };

  return { query, setQuery, searched, hits, progress, full: hits.length >= MAX_HITS, search, clear };
}

export type BookSearch = ReturnType<typeof useBookSearch>;
