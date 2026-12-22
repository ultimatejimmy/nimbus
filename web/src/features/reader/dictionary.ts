export interface Definition {
  partOfSpeech: string;
  language: string;
  meanings: string[];
}

const MAX_MEANINGS = 4;

const plain = (html: string) =>
  (new DOMParser().parseFromString(html, 'text/html').body.textContent || '').replace(/\s+/g, ' ').trim();

/** Turns Wiktionary's reply into plain text, with the book's language first. */
export function readDefinitions(reply: any, language: string, toText = plain): Definition[] {
  const groups = Object.entries(reply || {}) as [string, any][];
  groups.sort(([a], [b]) => Number(b === language) - Number(a === language));
  return groups
    .flatMap(([, list]) => (Array.isArray(list) ? list : []))
    .map((g: any) => ({
      partOfSpeech: g.partOfSpeech || '',
      language: g.language || '',
      meanings: (g.definitions || [])
        .map((d: any) => toText(d.definition || ''))
        .filter(Boolean)
        .slice(0, MAX_MEANINGS),
    }))
    .filter((g) => g.meanings.length > 0)
    .slice(0, 4);
}

/** Looks a word up in Wiktionary. Returns nothing when there is no entry; throws when offline. */
export async function define(word: string, language: string, signal?: AbortSignal): Promise<Definition[]> {
  const term = word.trim().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
  for (const attempt of new Set([term, term.toLowerCase()])) {
    if (!attempt) continue;
    const resp = await fetch(
      `https://en.wiktionary.org/api/rest_v1/page/definition/${encodeURIComponent(attempt.replace(/\s+/g, '_'))}`,
      { signal, referrerPolicy: 'no-referrer', credentials: 'omit' },
    );
    if (resp.status === 404) continue;
    if (!resp.ok) throw new Error(`Wiktionary answered ${resp.status}`);
    const found = readDefinitions(await resp.json(), language);
    if (found.length > 0) return found;
  }
  return [];
}
