import { describe, expect, it } from 'vitest';
import { AnnotationRecord } from '../src/cloud/types';
import {
  colorCss,
  findOccurrences,
  reviseAnnotation,
  sectionFromXPointer,
  upsertAnnotation,
  visibleHighlights,
} from '../src/features/reader/highlights';

const ann = (id: string, extra: Partial<AnnotationRecord> = {}): AnnotationRecord => ({
  id,
  book_id: 'b',
  type: 'highlight',
  text: 'some words',
  created_at: 100,
  updated_at: 100,
  deleted: false,
  ...extra,
});

describe('findOccurrences', () => {
  it('matches across text nodes, line breaks and soft hyphens', () => {
    const chunks = ['The quick bro', 'wn\n   fox ju­mps.'];
    expect(findOccurrences(chunks, 'brown fox jumps')).toEqual([
      { startChunk: 0, startOffset: 10, endChunk: 1, endOffset: 16 },
    ]);
  });

  it('returns every match and nothing for missing or empty text', () => {
    expect(findOccurrences(['ha ha ha'], 'ha')).toHaveLength(3);
    expect(findOccurrences(['abc'], 'abd')).toEqual([]);
    expect(findOccurrences(['abc'], '  ')).toEqual([]);
  });
});

describe('highlight records', () => {
  it('reads the spine item from a KOReader position', () => {
    expect(sectionFromXPointer('/body/DocFragment[4]/body/p[5]/text().0')).toBe(3);
    expect(sectionFromXPointer('/body/DocFragment/body/p[1]/text().0')).toBe(0);
    expect(sectionFromXPointer(null)).toBeNull();
  });

  it('lists live highlights in reading order, without bookmarks', () => {
    const list = [
      ann('late', { percent: 0.9 }),
      ann('gone', { deleted: true }),
      ann('mark', { type: 'bookmark' }),
      ann('early', { percent: 0.1 }),
    ];
    expect(visibleHighlights(list).map((a) => a.id)).toEqual(['early', 'late']);
  });

  it('makes revisions win over the original, keeping KOReader fields', () => {
    const original = ann('a', { updated_at: 500, pos0: '/body/DocFragment/body/p/text().0' });
    const noted = reviseAnnotation(original, { note: 'hm' }, 400);
    expect(noted.updated_at).toBe(501);
    expect(noted.type).toBe('note');
    expect(noted.pos0).toBe(original.pos0);
    expect(reviseAnnotation(noted, { deleted: true }, 900)).toMatchObject({ deleted: true, updated_at: 900 });
  });

  it('keeps a deletion in the list so it can be uploaded', () => {
    const list = upsertAnnotation([ann('a'), ann('b')], ann('a', { deleted: true }));
    expect(list).toHaveLength(2);
    expect(list.find((a) => a.id === 'a')?.deleted).toBe(true);
  });

  it('knows KOReader color names', () => {
    expect(colorCss('purple')).not.toBe(colorCss('yellow'));
    expect(colorCss('orange')).not.toBe(colorCss('yellow'));
    expect(colorCss(null)).toBe(colorCss('yellow'));
  });
});
