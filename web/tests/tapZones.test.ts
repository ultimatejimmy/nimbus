import { describe, expect, it } from 'vitest';
import { ignoreSmallSwipes, tapAction } from '../src/features/reader/tapZones';

describe('taps on the page', () => {
  const at = (x: number, y: number) => tapAction(x, y, 400, 800);
  it('opens the controls anywhere along the top', () => {
    expect([at(5, 5), at(200, 80), at(395, 150)]).toEqual(['controls', 'controls', 'controls']);
  });
  it('turns the page at the sides and opens the controls in the middle', () => {
    expect([at(60, 400), at(200, 400), at(340, 400), at(340, 790)]).toEqual(['left', 'controls', 'right', 'right']);
  });
  it('never turns the page while the book is read aloud', () => {
    expect([60, 200, 340].map((x) => tapAction(x, 400, 400, 800, true))).toEqual(['controls', 'controls', 'controls']);
  });
  it('lets only real swipes through while the book is read aloud', () => {
    const passedOn = (readingAloud: boolean, xs: number[]) => {
      const target = new EventTarget();
      ignoreSmallSwipes(target, () => readingAloud);
      return xs.filter((x, i) => {
        const e = Object.assign(new Event(i ? 'touchmove' : 'touchstart'), { touches: [{ screenX: x, screenY: 50 }] });
        target.dispatchEvent(e);
        return !e.cancelBubble;
      });
    };
    expect(passedOn(true, [100, 108, 90])).toEqual([100]);
    expect(passedOn(true, [100, 90, 60, 80])).toEqual([100, 60, 80]);
    expect(passedOn(false, [100, 90])).toEqual([100, 90]);
  });
});
