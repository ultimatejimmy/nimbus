/** X-Ray data from the KOReader X-Ray plugin, uploaded by the Nimbus plugin. */
export interface XRayGate {
  chapter_index?: number;
  chapter_pct?: number;
}

export interface XRayState extends XRayGate {
  name?: string;
  role?: string;
  status?: string;
  description?: string;
}

export interface XRayEntity {
  name: string;
  aliases?: string[];
  alias_visible_from?: Record<string, XRayGate>;
  role?: string;
  status?: string;
  category?: string;
  description?: string;
  visible_from?: XRayGate;
  states?: XRayState[];
  /** Known from an earlier book in the series, so never a spoiler. */
  prior?: boolean;
}

export const XRAY_KINDS = [
  ['characters', 'Characters'],
  ['locations', 'Places'],
  ['terms', 'Terms'],
  ['historical_figures', 'Historical figures'],
] as const;
export type XRayKind = (typeof XRAY_KINDS)[number][0];

export interface XRayFile extends Partial<Record<XRayKind, XRayEntity[]>> {
  version: number;
  updated_at: string;
  /** KOReader's table of contents, which the chapter numbers refer to. */
  toc?: { title: string; percent: number }[];
}

export interface XRayEntry {
  kind: XRayKind;
  name: string;
  aliases: string[];
  detail: string;
  description: string;
}

// An empty Lua table may arrive as {} instead of [].
const list = <T>(value: T[] | undefined): T[] => (Array.isArray(value) ? value : []);
const norm = (text: string) =>
  text
    .normalize('NFKC')
    .replace(/[’‘]/g, "'")
    .replace(/[^\p{L}\p{N}'\s-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();

/** One set of data from several devices: the newest wins, and older ones only add missing names. */
export function mergeXRay(files: XRayFile[]): XRayFile | null {
  const sorted = [...files].sort((a, b) => (b.updated_at || '').localeCompare(a.updated_at || ''));
  // Chapter numbers belong to their own file's contents, so files with other contents stay out.
  const shape = (f: XRayFile) => list(f.toc).map((t) => norm(t.title)).join('|');
  const [newest, ...older] = sorted;
  if (!newest) return null;
  const merged: XRayFile = { ...newest };
  for (const [kind] of XRAY_KINDS) {
    const entries = [...list(newest[kind])];
    const seen = new Set(entries.map((e) => norm(e.name)));
    for (const file of older) {
      if (shape(file) !== shape(newest)) continue;
      for (const e of list(file[kind])) {
        if (seen.has(norm(e.name))) continue;
        seen.add(norm(e.name));
        entries.push(e);
      }
    }
    merged[kind] = entries;
  }
  return merged;
}

export interface Chapter {
  label: string;
  start: number | null;
}

/**
 * Where a gate opens, as a fraction of this copy of the book. Null when that can't be told, which
 * callers must treat as "not yet reached".
 */
export function gatePosition(gate: XRayGate, file: XRayFile, chapters: Chapter[]): number | null {
  const at = Number(gate.chapter_index) - 1;
  if (!(at >= 0)) return null;
  const within = Math.min(1, Math.max(0, Number(gate.chapter_pct) || 0));
  const toc = list(file.toc);
  const here = chapters[at];
  // The web's own chapter starts are exact, but only if both readers number the chapters alike.
  if (here?.start != null && toc[at] && norm(toc[at].title) === norm(here.label)) {
    const start = here.start;
    const end = chapters.slice(at + 1).find((c) => c.start != null && c.start > start)?.start ?? 1;
    return start + within * (end - start);
  }
  if (!toc[at]) return null;
  const start = toc[at].percent;
  const end = toc.slice(at + 1).find((c) => c.percent > start)?.percent ?? 1;
  return start + within * (end - start);
}

/** What X-Ray may show at this point in the book. */
export function visibleXRay(file: XRayFile, chapters: Chapter[], position: number): XRayEntry[] {
  const at = (gate: XRayGate) => gatePosition(gate, file, chapters);
  const reached = (gate: XRayGate) => {
    const p = at(gate);
    return p != null && p <= position;
  };

  const out: XRayEntry[] = [];
  for (const [kind] of XRAY_KINDS) {
    for (const entity of list(file[kind])) {
      if (!entity?.name) continue;
      if (!entity.prior && entity.visible_from && !reached(entity.visible_from)) continue;
      const states = list(entity.states);
      const open = states.filter(reached).sort((a, b) => at(a)! - at(b)!);
      if (states.length > 0 && open.length === 0 && !entity.prior) continue;
      const latest = (field: 'name' | 'role' | 'status' | 'description') =>
        open.reduce<string | undefined>((value, s) => s[field] || value, undefined);
      // Once something is known to change later, the general text may already give it away.
      const locked = states.length > open.length;
      const pick = (field: 'role' | 'status' | 'description') => latest(field) || (locked ? '' : entity[field]) || '';
      out.push({
        kind,
        name: latest('name') || entity.name,
        aliases: list(entity.aliases).filter((a) => {
          const gate = entity.alias_visible_from?.[a.toLowerCase()];
          return !gate || reached(gate);
        }),
        detail: [pick('role') || entity.category, pick('status')].filter(Boolean).join(' · '),
        description: pick('description'),
      });
    }
  }
  return out;
}

/** Entries for a selected word or name, best match first. */
export function findXRay(entries: XRayEntry[], selected: string): XRayEntry[] {
  const query = norm(selected).replace(/'s$/, '');
  if (query.length < 2) return [];
  const rank = (entry: XRayEntry) => {
    const names = [entry.name, ...entry.aliases].map(norm).filter(Boolean);
    if (names.includes(query)) return 0;
    if (names.some((n) => n.split(' ').includes(query))) return 1;
    // "Mr. Dowson said": a whole name inside a longer selection.
    if (names.some((n) => n.length > 2 && ` ${query} `.includes(` ${n} `))) return 2;
    return -1;
  };
  return entries
    .map((entry) => ({ entry, r: rank(entry) }))
    .filter((x) => x.r >= 0)
    .sort((a, b) => a.r - b.r)
    .map((x) => x.entry);
}
