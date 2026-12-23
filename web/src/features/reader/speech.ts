const BLOCKS = 'p, li, h1, h2, h3, h4, h5, h6, blockquote, dd, dt, pre, figcaption, td, th, div, section, article, body';
/** Some voices stop partway through very long passages. */
const MAX_LENGTH = 300;

/** Titles whose full stop does not end the sentence. */
const TITLE = /(?:^|[\s("“‘'])(?:Mrs?|Ms|Mx|Dr|Prof|Rev|St|Capt|Col|Gen|Lt|Sgt|Hon)\.\s*$/;

/** Splits text into sentences as [start, end] offsets; very long ones are cut at a space. */
export function sentenceOffsets(text: string, language?: string): [number, number][] {
  const raw: [number, number][] = [];
  const Segmenter = (Intl as any).Segmenter;
  if (Segmenter) {
    let segmenter;
    try {
      segmenter = new Segmenter(language || undefined, { granularity: 'sentence' });
    } catch {
      segmenter = new Segmenter(undefined, { granularity: 'sentence' });
    }
    for (const s of segmenter.segment(text)) raw.push([s.index, s.index + s.segment.length]);
  } else {
    for (const m of text.matchAll(/[^.!?…]+[.!?…]*["”’)]*\s*/g)) raw.push([m.index!, m.index! + m[0].length]);
  }
  for (let i = raw.length - 2; i >= 0; i--) {
    if (!TITLE.test(text.slice(...raw[i]))) continue;
    raw[i][1] = raw[i + 1][1];
    raw.splice(i + 1, 1);
  }
  const out: [number, number][] = [];
  for (let [start, end] of raw) {
    while (end - start > MAX_LENGTH) {
      const space = text.lastIndexOf(' ', start + MAX_LENGTH);
      const cut = space > start ? space + 1 : start + MAX_LENGTH;
      out.push([start, cut]);
      start = cut;
    }
    if (text.slice(start, end).trim()) out.push([start, end]);
  }
  return out;
}

export interface Sentence {
  text: string;
  range: Range;
}

/** Whether any of a sentence is on the page shown. */
export function isOnPage(sentence: Range, page?: Range | null): boolean {
  return (
    !!page &&
    page.startContainer.ownerDocument === sentence.startContainer.ownerDocument &&
    sentence.compareBoundaryPoints(Range.START_TO_END, page) > 0 &&
    sentence.compareBoundaryPoints(Range.END_TO_START, page) < 0
  );
}

/** The sentences of a book section with where each one is. */
export function sentencesIn(doc: Document, language?: string): Sentence[] {
  if (!doc.body) return [];
  const walker = doc.createTreeWalker(doc.body, 4 /* NodeFilter.SHOW_TEXT */);
  const blocks: Text[][] = [];
  let current: Element | null = null;
  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    // Footnote numbers interrupt the sentence when read out.
    if (!node.data.trim() && blocks.length === 0) continue;
    if (node.parentElement?.closest('script, style, rt, rp, sup')) continue;
    const block = node.parentElement?.closest(BLOCKS) ?? null;
    if (block !== current || blocks.length === 0) {
      blocks.push([]);
      current = block;
    }
    blocks[blocks.length - 1].push(node);
  }
  return blocks.flatMap((nodes) => {
    const text = nodes.map((n) => n.data).join('');
    const locate = (offset: number, atEnd: boolean): [Text, number] => {
      let left = offset;
      for (const node of nodes) {
        if (left < node.length || (atEnd && left === node.length)) return [node, left];
        left -= node.length;
      }
      const last = nodes[nodes.length - 1];
      return [last, last.length];
    };
    return sentenceOffsets(text, language).map(([start, end]) => {
      const range = doc.createRange();
      const lead = text.slice(start, end).search(/\S/);
      range.setStart(...locate(start + Math.max(0, lead), false));
      range.setEnd(...locate(start + text.slice(start, end).trimEnd().length, true));
      return { text: text.slice(start, end).replace(/­/g, '').replace(/\s+/g, ' ').trim(), range };
    });
  });
}
