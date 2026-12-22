import { describe, expect, it } from 'vitest';
import { tapAction } from '../src/features/reader/tapZones';

describe('taps on the page', () => {
  const at = (x: number, y: number) => tapAction(x, y, 400, 800);
  it('opens the controls anywhere along the top', () => {
    expect([at(5, 5), at(200, 80), at(395, 150)]).toEqual(['controls', 'controls', 'controls']);
  });
  it('turns the page at the sides and opens the controls in the middle', () => {
    expect([at(60, 400), at(200, 400), at(340, 400), at(340, 790)]).toEqual(['left', 'controls', 'right', 'right']);
  });
});
