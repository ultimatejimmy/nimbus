import { describe, expect, it } from 'vitest';
import { BulkChange, bulkChanges, inReadingOrder, shared } from '../src/features/metadata/bulkEdit';
import { EditableDetails } from '../src/sync/bookInfo';

const book = (title: string, more: Partial<EditableDetails> = {}): EditableDetails => ({
  title, authors: ['A'], series: '', series_index: null, tags: [], language: 'en', isbn: '1', description: 'D', ...more,
});
const none: BulkChange = {
  authors: [], series: '', clearSeries: false, numberFrom: null, addTags: [], removeTags: [], language: '',
};

describe('editing several books', () => {
  it('leaves everything alone when the form is blank', () => {
    expect(bulkChanges([book('One'), book('Two', { series: 'S', series_index: 2 })], none)).toEqual([]);
  });

  it('changes only the books that differ, and only what was filled in', () => {
    const books = [book('One', { series: 'S', series_index: 3 }), book('Two')];
    expect(bulkChanges(books, { ...none, series: 'S' })).toEqual([{ index: 1, details: { ...books[1], series: 'S' } }]);
  });

  it('numbers books, and drops the number of another series', () => {
    const books = [book('One', { series: 'Old', series_index: 9 }), book('Two')];
    expect(bulkChanges(books, { ...none, series: 'New' })[0].details.series_index).toBeNull();
    expect(bulkChanges(books, { ...none, series: 'New', numberFrom: 4 }).map((c) => c.details.series_index)).toEqual([4, 5]);
    expect(bulkChanges(books, { ...none, numberFrom: 1 }).map((c) => c.index)).toEqual([0]);
    expect(bulkChanges(books, { ...none, clearSeries: true })).toEqual([{ index: 0, details: { ...books[0], series: '', series_index: null } }]);
  });

  it('adds and removes tags whatever their capitals', () => {
    const books = [book('One', { tags: ['Fantasy', 'Magic'] })];
    expect(bulkChanges(books, { ...none, addTags: ['fantasy', 'New'], removeTags: ['magic'] })[0].details.tags).toEqual(['Fantasy', 'New']);
  });

  it('lists books in reading order and spots what they share', () => {
    const list = ['Book 10', 'Book 2'].map((t) => ({ details: book(t) }));
    expect(inReadingOrder(list).map((b) => b.details.title)).toEqual(['Book 2', 'Book 10']);
    expect([shared(['a', 'a']), shared(['a', 'b'])]).toEqual(['a', null]);
  });
});
