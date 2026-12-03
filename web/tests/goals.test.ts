import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { newestGoals, NO_GOALS } from '../src/sync/goals';

describe('reading goals', () => {
  it('keeps the most recently edited goals, including a cleared one', () => {
    const old = { daily_minutes: 30, yearly_books: 20, updated_at: 100 };
    const cleared = { daily_minutes: null, yearly_books: 25, updated_at: 200 };
    expect(newestGoals([old, cleared])).toEqual(cleared);
    expect(newestGoals([cleared, old])).toEqual(cleared);
    expect(newestGoals([])).toEqual(NO_GOALS);
  });
});
