import { AnnotationRecord } from '../../cloud/types';

const textChildren = (parent: Node) =>
  Array.from(parent.childNodes).filter((n) => n.nodeType === 3 && n.nodeValue?.trim()) as Text[];

const indexAmong = (list: unknown[], item: unknown) => (list.length > 1 ? `[${list.indexOf(item) + 1}]` : '');

/** The reverse of rangeFromXPointer: a position in an EPUB that KOReader can open. */
export function xpointerFor(node: Node, offset: number, section: number): string | null {
  const body = node.ownerDocument?.body;
  if (!body || !body.contains(node)) return null;
  let el = (node.nodeType === 1 ? node : node.parentElement) as Element | null;
  let tail = '.0';
  if (node.nodeType === 3 && node.nodeValue?.trim()) {
    // KOReader counts a run of white space as one character.
    const before = node.nodeValue.slice(0, offset).replace(/\s+/g, ' ').length;
    tail = `/text()${indexAmong(textChildren(node.parentNode!), node)}.${before}`;
  } else if (node.nodeType === 1 && node.childNodes[offset]?.nodeType === 1) {
    el = node.childNodes[offset] as Element;
  }
  const steps: string[] = [];
  for (; el && el !== body; el = el.parentElement) {
    if (!/^[\w-]+$/.test(el.localName)) return null;
    const name = el.localName;
    const same = Array.from(el.parentElement?.children || []).filter((c) => c.localName === name);
    steps.unshift(name + indexAmong(same, el));
  }
  return ['/body', `DocFragment[${section + 1}]`, 'body', ...steps].join('/') + tail;
}

/** Where a KOReader position is in this document, or null when its path doesn't fit. */
export function rangeFromXPointer(doc: Document, pos?: string | null): Range | null {
  const path = /^\/body\/DocFragment(?:\[\d+\])?\/body(?:\/(.*)|\.\d+)?$/.exec(pos || '');
  if (!path || !doc.body) return null;
  const range = doc.createRange();
  let el: Element = doc.body;
  for (const step of (path[1] || '').split('/').filter(Boolean)) {
    const text = /^text\(\)(?:\[(\d+)\])?(?:\.(\d+))?$/.exec(step);
    if (text) {
      const node = textChildren(el)[Number(text[1] || 1) - 1];
      if (!node) break;
      let wanted = Number(text[2] || 0);
      let at = 0;
      // Skip over white space that KOReader counted once.
      for (; at < node.length && wanted > 0; at++) {
        if (!/\s/.test(node.data[at]) || !/\s/.test(node.data[at + 1] || '')) wanted--;
      }
      range.setStart(node, at);
      range.collapse(true);
      return range;
    }
    const m = /^([\w-]+)(?:\[(\d+)\])?(?:\.\d+)?$/.exec(step);
    if (!m) return null;
    const next = Array.from(el.children).filter((c) => c.localName === m[1])[Number(m[2] || 1) - 1];
    if (!next) return null;
    el = next;
  }
  range.selectNodeContents(el);
  range.collapse(true);
  return range;
}

export function visibleBookmarks(annotations: AnnotationRecord[]): AnnotationRecord[] {
  return annotations
    .filter((a) => !a.deleted && a.type === 'bookmark')
    .sort((a, b) => (a.percent || 0) - (b.percent || 0) || a.created_at - b.created_at);
}
