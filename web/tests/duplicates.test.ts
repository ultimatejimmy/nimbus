import { describe, expect, it } from 'vitest';
import { BookCatalogEntry } from '../src/cloud/types';
import { EditableDetails } from '../src/sync/bookInfo';
import { newDuplicates } from '../src/sync/duplicates';

const entry = (id: string, title: string, more: object = {}) =>
  ({ id, title, authors: ['Ann Lee'], isbn: null, size_bytes: Number(id) * 10, deleted: false, ...more }) as unknown as BookCatalogEntry;
const edit = (id: string, title: string, more: Partial<EditableDetails> = {}) => ({
  id,
  details: { title, authors: ['Ann Lee'], isbn: '', series: '', series_index: null, tags: [], language: '', description: '', ...more },
});
const books = [entry('1', 'Saga One'), entry('2', 'Saga Two'), entry('3', 'Other', { authors: ['Bo Ek'], isbn: '978-1' })];

describe('edits that make two books look like one', () => {
  it('spots titles that only differ after a colon or in brackets', () => {
    const changes = [edit('1', 'Saga: Volume One'), edit('2', 'Saga (Volume Two)')];
    expect(newDuplicates(books, changes)).toEqual([['Saga: Volume One', 'Saga (Volume Two)']]);
    expect(newDuplicates(books, changes.slice(0, 1))).toEqual([]);
  });

  it('spots a repeated ISBN, and the same name written the other way round', () => {
    expect(newDuplicates(books, [edit('1', 'Saga One', { isbn: '9781' })])).toEqual([['Saga One', 'Other']]);
    expect(newDuplicates(books, [edit('1', 'Other', { authors: ['Ek, Bo'] })])).toEqual([['Other', 'Other']]);
  });

  it('says nothing about other edits, deleted books or books that already matched', () => {
    expect(newDuplicates(books, [edit('1', 'Saga Uno'), edit('2', 'Saga Dos')])).toEqual([]);
    expect(newDuplicates([books[0], entry('2', 'Same', { deleted: true })], [edit('1', 'Same')])).toEqual([]);
    expect(newDuplicates([entry('1', 'Same'), entry('2', 'Same')], [edit('1', 'Same', { tags: ['x'] })])).toEqual([]);
  });
});
