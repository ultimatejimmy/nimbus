import { describe, expect, it } from 'vitest';
import { chapterEnd, flattenContents, formatTimeLeft, secondsPerBook } from '../src/features/reader/contents';
import { readDefinitions } from '../src/features/reader/dictionary';
import { absoluteUrls } from '../src/features/reader/fonts';
import { DEFAULT_PREFS, buildReaderCss, parsePrefs, resolveTheme } from '../src/features/reader/readerPrefs';
import { sentenceOffsets } from '../src/features/reader/speech';
import { XRayFile, findXRay, gatePosition, mergeXRay, visibleXRay } from '../src/features/reader/xray';

describe('reader preferences', () => {
  it('keeps old settings and renames the old fonts', () => {
    expect(parsePrefs('{"fontFamily":"serif","fontSize":22}')).toMatchObject({ fontFamily: 'literata', fontSize: 22 });
    expect(parsePrefs('{"fontFamily":"sans"}').fontFamily).toBe('inter');
    expect(parsePrefs('{"fontFamily":"publisher"}').fontFamily).toBe('publisher');
    expect(parsePrefs('not json')).toEqual(DEFAULT_PREFS);
  });

  it('follows the system theme only when asked', () => {
    expect(resolveTheme('auto', true)).toBe('dark');
    expect(resolveTheme('auto', false)).toBe('light');
    expect(resolveTheme('sepia', true)).toBe('sepia');
  });

  it('leaves alignment to the book by default', () => {
    expect(buildReaderCss(DEFAULT_PREFS, 'dark', '')).not.toContain('text-align');
    expect(buildReaderCss({ ...DEFAULT_PREFS, align: 'left' }, 'dark', '')).toContain('text-align: start');
  });

  it('gives font files a full address', () => {
    expect(absoluteUrls('src: url(/a/b.woff2), url("/c.woff2"), url(data:x)', 'https://n.app')).toBe(
      'src: url(https://n.app/a/b.woff2), url("https://n.app/c.woff2"), url(data:x)',
    );
  });
});

describe('contents and time left', () => {
  const items = flattenContents([
    { id: 0, label: 'Part One', href: 'a', subitems: [{ id: 1, label: ' One ', href: 'b' }, { id: 2, label: 'Two', href: 'c' }] },
    { id: 3, label: 'Part Two', href: 'd' },
  ]).map((item, i) => ({ ...item, start: [0.1, 0.1, 0.3, 0.6][i] }));

  it('includes nested chapters', () => {
    expect(items.map((i) => [i.label, i.depth])).toEqual([['Part One', 0], ['One', 1], ['Two', 1], ['Part Two', 0]]);
  });

  it('finds where a chapter ends', () => {
    expect(chapterEnd(items, 1)).toBe(0.3);
    expect(chapterEnd(items, 3)).toBe(1);
    expect(chapterEnd(items, 99)).toBeNull();
  });

  it('works out reading speed, ignoring jumps and too little reading', () => {
    const s = (duration_sec: number, start_percent: number, end_percent: number) => ({
      book_id: 'b', start_time: 1, duration_sec, start_percent, end_percent,
    });
    expect(secondsPerBook([s(1200, 0, 0.05), s(30, 0.05, 0.9)])).toBeCloseTo(24000);
    expect(secondsPerBook([s(60, 0, 0.002)])).toBeNull();
    expect(secondsPerBook([s(1200, 0.5, 0.4)])).toBeNull();
  });

  it('writes durations for people', () => {
    expect(formatTimeLeft(20)).toBe('under a minute');
    expect(formatTimeLeft(12 * 60)).toBe('12 min');
    expect(formatTimeLeft(3 * 3600 + 5 * 60)).toBe('3 h 5 min');
    expect(formatTimeLeft(12 * 3600 + 5 * 60)).toBe('12 h');
  });
});

describe('sentences for reading aloud', () => {
  it('splits sentences and cuts very long ones without losing text', () => {
    const text = 'It rained. “Go!” he said.';
    expect(sentenceOffsets(text, 'en').map(([a, b]) => text.slice(a, b)).join('')).toBe(text);
    expect(sentenceOffsets(text, 'en').length).toBeGreaterThan(1);
    const long = 'word '.repeat(200);
    const parts = sentenceOffsets(long);
    expect(Math.max(...parts.map(([a, b]) => b - a))).toBeLessThanOrEqual(300);
    expect(parts.map(([a, b]) => long.slice(a, b)).join('').trim()).toBe(long.trim());
  });

  it('accepts a language tag that is not valid', () => {
    expect(sentenceOffsets('One. Two.', 'not a tag').length).toBe(2);
  });
});

describe('dictionary replies', () => {
  it('puts the language of the book first and drops empty groups', () => {
    const reply = {
      en: [{ partOfSpeech: 'Noun', language: 'English', definitions: [{ definition: 'a barn' }, { definition: '' }] }],
      de: [{ partOfSpeech: 'Verb', language: 'German', definitions: [{ definition: 'x' }] }],
      fr: [{ partOfSpeech: 'Noun', language: 'French', definitions: [] }],
    };
    expect(readDefinitions(reply, 'de', (s) => s).map((d) => d.language)).toEqual(['German', 'English']);
  });
});

describe('X-Ray', () => {
  const toc = ['Prologue', 'One', 'Two', 'Three'].map((title, i) => ({ title, percent: i / 4 }));
  const chapters = [0, 0.2, 0.5, 0.8].map((start, i) => ({ label: toc[i].title, start }));
  const file: XRayFile = {
    version: 1,
    updated_at: '2026-12-01',
    toc,
    characters: [
      {
        name: 'Mr. Dowson',
        aliases: ['The Farmer', 'The Killer'],
        alias_visible_from: { 'the killer': { chapter_index: 4 } },
        description: 'Farmer who is later revealed as the killer.',
        role: 'Antagonist',
        visible_from: { chapter_index: 2, chapter_pct: 0.5 },
        states: [
          { chapter_index: 2, chapter_pct: 0.5, description: 'A quiet farmer.', role: 'Farmer' },
          { chapter_index: 4, description: 'The killer.', role: 'Antagonist' },
        ],
      },
      { name: 'Tristan', description: 'Student.' },
      { name: 'Unplaceable', description: 'x', visible_from: { chapter_index: 40 } },
    ],
    terms: {} as any,
  };

  it('uses exact chapter starts when both readers agree, and percentages when not', () => {
    expect(gatePosition({ chapter_index: 2, chapter_pct: 0.5 }, file, chapters)).toBeCloseTo(0.35);
    expect(gatePosition({ chapter_index: 2, chapter_pct: 0.5 }, file, [])).toBeCloseTo(0.375);
    expect(gatePosition({ chapter_index: 40 }, file, chapters)).toBeNull();
    expect(gatePosition({}, file, chapters)).toBeNull();
  });

  it('hides what has not been reached yet', () => {
    expect(visibleXRay(file, chapters, 0.3).map((e) => e.name)).toEqual(['Tristan']);
    const mid = visibleXRay(file, chapters, 0.6)[0];
    expect(mid).toMatchObject({ name: 'Mr. Dowson', description: 'A quiet farmer.', detail: 'Farmer', aliases: ['The Farmer'] });
    const late = visibleXRay(file, chapters, 0.9)[0];
    expect(late).toMatchObject({ description: 'The killer.', aliases: ['The Farmer', 'The Killer'] });
  });

  it('never falls back to the general text while a later state is still hidden', () => {
    const partial: XRayFile = {
      ...file,
      characters: [{ name: 'A', description: 'Dies.', status: 'deceased', states: [{ chapter_index: 1 }, { chapter_index: 4, description: 'Dies.' }] }],
    };
    expect(visibleXRay(partial, chapters, 0.1)[0]).toMatchObject({ description: '', detail: '' });
  });

  it('finds entries by name, surname, possessive and alias', () => {
    const entries = visibleXRay(file, chapters, 0.6);
    expect(findXRay(entries, 'Dowson’s')[0].name).toBe('Mr. Dowson');
    expect(findXRay(entries, 'the farmer')[0].name).toBe('Mr. Dowson');
    expect(findXRay(entries, 'The Killer')).toEqual([]);
    expect(findXRay(entries, 'said Tristan loudly')[0].name).toBe('Tristan');
    expect(findXRay(entries, 'cow')).toEqual([]);
  });

  it('combines devices, newest first', () => {
    const older: XRayFile = { version: 1, updated_at: '2026-01-01', toc, characters: [{ name: 'tristan', description: 'old' }, { name: 'Siegfried' }] };
    const merged = mergeXRay([older, file])!;
    expect(merged.characters!.map((c) => c.name)).toEqual(['Mr. Dowson', 'Tristan', 'Unplaceable', 'Siegfried']);
    expect(mergeXRay([{ ...older, toc: [] }, file])!.characters).toHaveLength(3);
    expect(mergeXRay([])).toBeNull();
  });
});
