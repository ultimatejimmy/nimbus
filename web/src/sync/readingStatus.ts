import { ProgressRecord } from '../cloud/types';

export type ReadingStatus = NonNullable<ProgressRecord['status']>;

/** The statuses a person can pick by hand. KOReader has no Unread either. */
export const PICKABLE_STATUSES: { id: ReadingStatus; label: string }[] = [
  { id: 'reading', label: 'Reading' },
  { id: 'abandoned', label: 'On hold' },
  { id: 'finished', label: 'Finished' },
];

/**
 * The status to save with a new position, the same rule as the KOReader plugin: the end of the book is
 * Finished, a status picked by hand stays, and a book still at 0% is Unread.
 */
export function statusForPosition(fraction: number, current?: ReadingStatus): ReadingStatus {
  if (fraction >= 0.99) return 'finished';
  if (current === 'finished' || current === 'abandoned' || current === 'reading') return current;
  return fraction > 0 ? 'reading' : 'unread';
}

/** The record to save when a person picks a status. A newer updated_at makes it win the merge on every device. */
export function withStatus(
  book: { id: string; hashes: { partial_md5?: string } },
  current: ProgressRecord | undefined,
  status: ReadingStatus,
  now: number,
): ProgressRecord {
  const percent = current?.percent ?? 0;
  return {
    ...current,
    book_id: book.id,
    partial_md5: current?.partial_md5 ?? book.hashes.partial_md5,
    percent: status === 'finished' && percent < 0.99 ? 1 : percent,
    status,
    updated_at: Math.max(now, (current?.updated_at ?? 0) + 1),
  };
}
