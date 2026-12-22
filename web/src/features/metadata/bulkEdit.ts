/** Changing several books at once. Anything left blank stays as it is in each book. */
import { EditableDetails } from '../../sync/bookInfo';

export interface BulkChange {
  authors: string[];
  series: string;
  /** Takes the books out of their series. */
  clearSeries: boolean;
  /** Numbers the books in order from here. Null keeps each book's own number. */
  numberFrom: number | null;
  addTags: string[];
  removeTags: string[];
  language: string;
}

export function applyBulk(d: EditableDetails, change: BulkChange, position: number): EditableDetails {
  const next = { ...d };
  if (change.authors.length) next.authors = change.authors;
  if (change.language) next.language = change.language;
  if (change.clearSeries) {
    next.series = '';
    next.series_index = null;
  } else {
    if (change.series) {
      // A number belongs to the series it was given in.
      if (change.series !== d.series) next.series_index = null;
      next.series = change.series;
    }
    if (change.numberFrom !== null && next.series) next.series_index = change.numberFrom + position;
  }
  const drop = new Set(change.removeTags.map((t) => t.toLowerCase()));
  const tags = d.tags.filter((t) => !drop.has(t.toLowerCase()));
  const have = new Set(tags.map((t) => t.toLowerCase()));
  next.tags = [...tags, ...change.addTags.filter((t) => !have.has(t.toLowerCase()))];
  return next;
}

/** Only the books that end up different. */
export function bulkChanges(books: EditableDetails[], change: BulkChange): { index: number; details: EditableDetails }[] {
  return books.flatMap((d, index) => {
    const details = applyBulk(d, change, index);
    return JSON.stringify(details) === JSON.stringify(d) ? [] : [{ index, details }];
  });
}

/** What all the books have in common, or null when they differ. */
export function shared(values: string[]): string | null {
  return values.every((v) => v === values[0]) ? values[0] || '' : null;
}

/** The order books are listed in while editing: by series and number, otherwise by title. */
export function inReadingOrder<T extends { details: EditableDetails }>(books: T[]): T[] {
  return [...books].sort(
    ({ details: a }, { details: b }) =>
      a.series.localeCompare(b.series) ||
      (a.series_index ?? Infinity) - (b.series_index ?? Infinity) ||
      a.title.localeCompare(b.title, undefined, { numeric: true }),
  );
}
