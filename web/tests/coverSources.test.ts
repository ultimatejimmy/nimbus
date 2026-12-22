import { describe, expect, it } from 'vitest';
import { amazonCovers, fromApple, fromEditions, isbn10, matchesBook } from '../src/features/metadata/coverSources';

const query = { title: 'Leviathan Wakes', author: 'James S. A. Corey', isbn: '' };

describe('finding covers', () => {
  it('leaves out study guides and other books in the series', () => {
    expect(matchesBook(query, 'Leviathan Wakes', ['James S. A. Corey'])).toBe(true);
    expect(matchesBook(query, 'Leviathan Wakes (The Expanse Book 1)', ['James S.A. Corey'])).toBe(true);
    expect(matchesBook(query, 'Study Guide: Leviathan Wakes by James S. A. Corey', ['SuperSummary'])).toBe(false);
    expect(matchesBook(query, 'Leviathan Falls', ['James S. A. Corey'])).toBe(false);
    expect(matchesBook({ title: 'Dune', author: 'Frank Herbert' }, 'Dune Messiah', ['Frank Herbert'])).toBe(false);
  });

  it('tells relatives apart', () => {
    const dune = { title: 'Dune', author: 'Frank Herbert' };
    expect(matchesBook(dune, 'Dune: House Atreides', ['Brian Herbert & Kevin J. Anderson'])).toBe(false);
    expect(matchesBook(dune, 'Dune', ['Herbert, Frank'])).toBe(true);
  });

  it('ignores accents, articles and punctuation', () => {
    expect(matchesBook({ title: 'The Café', author: 'José Pérez' }, 'cafe', ['Jose Perez'])).toBe(true);
    expect(matchesBook({ title: 'Война и мир', author: '' }, 'Война и мир', ['Лев Толстой'])).toBe(true);
  });

  it('turns ISBNs into the form Amazon uses', () => {
    expect(isbn10('978-0-441-01359-3')).toBe('0441013597');
    expect(isbn10('9780804429573')).toBe('080442957X');
    expect(isbn10('9791032305690')).toBeNull();
    expect(amazonCovers(['9780441013593', '0441013597', 'junk'])).toHaveLength(1);
  });

  it('puts covers in the book\'s language first and skips missing ones', () => {
    const editions = [
      { covers: [1], isbn_10: ['111'], languages: [{ key: '/languages/ger' }] },
      { covers: [2, -1], isbn_10: ['222'], languages: [{ key: '/languages/eng' }] },
      { covers: [2] },
    ];
    const found = fromEditions(editions, 'x', 'en-US');
    expect(found.covers.map((c) => c.url)).toEqual([
      'https://covers.openlibrary.org/b/id/2.jpg',
      'https://covers.openlibrary.org/b/id/1.jpg',
    ]);
    expect(found.isbns).toEqual(['222']);
  });

  it('asks Apple for large covers of matching books', () => {
    const art = 'https://is1-ssl.mzstatic.com/image/thumb/a/9781.jpg/100x100bb.jpg';
    const found = fromApple(
      [
        { trackName: 'Leviathan Wakes', artistName: 'James S. A. Corey', artworkUrl100: art, trackViewUrl: 'https://books.apple.com/1' },
        { trackName: 'Livesuit', artistName: 'James S. A. Corey', artworkUrl100: art },
      ],
      query,
      false,
    );
    expect(found).toHaveLength(1);
    expect(found[0].url).toBe('https://is1-ssl.mzstatic.com/image/thumb/a/9781.jpg/1800x1800bb.jpg');
  });
});
