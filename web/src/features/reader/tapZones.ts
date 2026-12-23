export type TapAction = 'controls' | 'left' | 'right';

/** Share of the screen along the top where a tap shows or hides the controls, whatever is below it. */
const TOP = 0.2;
/** Share of the screen on each side that turns the page. */
const SIDE = 0.3;

/** How far a finger has to slide, in pixels, before it counts as a swipe while a book is read aloud. */
const SWIPE = 30;

/**
 * What a tap on the page does: the top and the middle are for the controls, the sides turn the page.
 * While the book is read aloud pages turn by themselves, so every tap is for the controls.
 */
export function tapAction(x: number, y: number, width: number, height: number, readingAloud = false): TapAction {
  if (readingAloud) return 'controls';
  if (y < height * TOP) return 'controls';
  if (x < width * SIDE) return 'left';
  if (x > width * (1 - SIDE)) return 'right';
  return 'controls';
}

/** Keeps a tap with a slightly moving finger from reaching Foliate, which would take it for a swipe. */
export function ignoreSmallSwipes(target: EventTarget, active: () => boolean) {
  let start: { x: number; y: number } | null = null;
  target.addEventListener(
    'touchstart',
    (e) => {
      const { touches } = e as TouchEvent;
      start = active() && touches.length === 1 ? { x: touches[0].screenX, y: touches[0].screenY } : null;
    },
    { capture: true, passive: true },
  );
  target.addEventListener(
    'touchmove',
    (e) => {
      const { touches } = e as TouchEvent;
      if (!start || touches.length !== 1) return;
      if (Math.hypot(touches[0].screenX - start.x, touches[0].screenY - start.y) < SWIPE) e.stopPropagation();
      else start = null;
    },
    { capture: true, passive: true },
  );
}
