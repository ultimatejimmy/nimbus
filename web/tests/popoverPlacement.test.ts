import { describe, expect, it } from 'vitest';
import { popoverTop } from '../src/features/reader/popoverPlacement';

const at = (top: number, bottom = top + 28) => ({ x: 200, top, bottom });

describe('popoverTop', () => {
  it('sits above the passage with a mouse, or below without room', () => {
    expect(popoverTop(at(400), 52, 800, false)).toBe(340);
    expect(popoverTop(at(20), 52, 800, false)).toBe(60);
  });

  it('keeps clear of the phone toolbar, handles and search bar', () => {
    for (let top = 0; top <= 770; top += 5) {
      const y = popoverTop(at(top), 52, 800, true);
      const belowSelection = y >= top + 28 + 24;
      const aboveToolbar = y + 52 <= top - 56;
      expect(belowSelection || aboveToolbar, `selection at ${top}`).toBe(true);
      expect(y).toBeGreaterThanOrEqual(8);
      expect(y + 52).toBeLessThanOrEqual(700);
    }
  });

  it('stays on screen when the selection fills the page', () => {
    expect(popoverTop(at(10, 790), 52, 800, true)).toBe(648);
  });
});
