import { describe, expect, it } from 'vitest';
import {
  cleanTags,
  differences,
  fromAppleBook,
  fromLibraryDoc,
  plainText,
  takeField,
} from '../src/features/metadata/detailSources';
import { EditableDetails } from '../src/sync/bookInfo';

const book: EditableDetails = {
  title: 'Leviathan Wakes', authors: ['James S. A. Corey'], series: '', series_index: null,
  tags: ['Space Opera'], language: 'en', isbn: '', description: '',
};
const doc = {
  key: '/works/OL1W', title: 'Leviathan Wakes', author_name: ['James S. A. Corey'], first_publish_year: 2009,
  series_name: ['The Expanse'], series_position: ['1'],
  subject: ['Space warfare', 'Fiction', 'Fiction, science fiction, general', 'American literature', 'series:The Expanse', 'space Warfare'],
  editions: { docs: [{ title: 'Leviathan Wakes', isbn: ['0316134678', '9780316134675'], language: ['eng'], cover_i: 7 }] },
};

describe('finding details', () => {
  it('reads a book from Open Library', () => {
    expect(fromLibraryDoc(doc, '')).toMatchObject({
      series: 'The Expanse', series_index: 1, isbn: '9780316134675', language: 'en', year: '2009',
      tags: ['Space warfare', 'Fiction'], link: 'https://openlibrary.org/works/OL1W',
    });
    expect(fromLibraryDoc({ key: '/works/OL2W', title: 'X' }, '123')).toMatchObject({ title: 'X', isbn: '123', authors: [] });
  });

  it('reads a book from Apple Books', () => {
    const found = fromAppleBook({
      trackName: 'Good Omens', artistName: 'Neil Gaiman & Terry Pratchett', genres: ['Fantasy', 'Books', 'Sci-Fi & Fantasy'],
      description: '<b>From a&#xa0;<i>great</i></b><br /><br />An &amp;amp; story.', releaseDate: '2011-06-15T07:00:00Z',
    });
    expect(found.authors).toEqual(['Neil Gaiman', 'Terry Pratchett']);
    expect(found.tags).toEqual(['Fantasy', 'Sci-Fi & Fantasy']);
    expect(found.description).toBe('From a great\n\nAn &amp; story.');
    expect(fromAppleBook({ trackName: 'X', artistName: 'Kurt Vonnegut, Jr.' }).authors).toEqual(['Kurt Vonnegut, Jr.']);
  });

  it('keeps text that only looks like a tag', () => {
    expect(plainText('1 < 2 and <p>one</p><p>two</p>')).toBe('1 < 2 and one\n\ntwo');
  });

  it('drops notes for librarians', () => {
    expect(cleanTags(['New York Times bestseller', 'Accessible book', 'nyt:x=2011', 'Large type books', 'Hugo Award Winner', 'Science fiction', 'Science-fiction'])).toEqual(['Science fiction']);
  });

  it('checks only what is missing', () => {
    const found = { ...fromLibraryDoc(doc, ''), title: 'Leviathan Wakes (Expanse)' };
    expect(differences(book, found)).toEqual([
      { key: 'title', missing: false },
      { key: 'series', missing: true },
      { key: 'tags', missing: false },
      { key: 'isbn', missing: true },
    ]);
    expect(takeField(book, found, 'tags').tags).toEqual(['Space Opera', 'Space warfare', 'Fiction']);
    expect(takeField({ ...book, series: 'the expanse', series_index: 4 }, { ...found, series_index: null }, 'series').series_index).toBe(4);
    expect(takeField(book, { ...found, description: '' }, 'description')).toBe(book);
  });
});
