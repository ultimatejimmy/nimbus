import { describe, expect, it } from 'vitest';
import { statusForPosition, withStatus } from '../src/sync/readingStatus';

describe('statusForPosition', () => {
  it('saves unread for a book that is still at 0%', () => {
    expect(statusForPosition(0, undefined)).toBe('unread');
    expect(statusForPosition(0, 'unread')).toBe('unread');
  });
  it('saves reading once there is progress', () => {
    expect(statusForPosition(0.3, undefined)).toBe('reading');
    expect(statusForPosition(0.3, 'unread')).toBe('reading');
  });
  it('keeps On hold and Finished while reading', () => {
    expect(statusForPosition(0.3, 'abandoned')).toBe('abandoned');
    expect(statusForPosition(0.3, 'finished')).toBe('finished');
  });
  it('finishes at the end of the book', () => {
    expect(statusForPosition(0.99, 'abandoned')).toBe('finished');
    expect(statusForPosition(1, undefined)).toBe('finished');
  });
});

describe('withStatus', () => {
  const book = { id: 'b1', hashes: { partial_md5: 'abc' } };
  it('keeps the position and wins the merge', () => {
    const cur = { book_id: 'b1', percent: 0.4, cfi: 'x', status: 'reading' as const, updated_at: 5000 };
    const next = withStatus(book, cur, 'abandoned', 1000);
    expect(next).toMatchObject({ percent: 0.4, cfi: 'x', status: 'abandoned', partial_md5: 'abc' });
    expect(next.updated_at).toBe(5001);
  });
  it('moves a finished book to 100%', () => {
    expect(withStatus(book, undefined, 'finished', 10).percent).toBe(1);
    expect(withStatus(book, undefined, 'reading', 10).percent).toBe(0);
  });
});
