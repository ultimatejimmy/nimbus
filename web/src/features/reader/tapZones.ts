export type TapAction = 'controls' | 'left' | 'right';

/** Share of the screen along the top where a tap shows or hides the controls, whatever is below it. */
const TOP = 0.2;
/** Share of the screen on each side that turns the page. */
const SIDE = 0.3;

/** What a tap on the page does: the top and the middle are for the controls, the sides turn the page. */
export function tapAction(x: number, y: number, width: number, height: number): TapAction {
  if (y < height * TOP) return 'controls';
  if (x < width * SIDE) return 'left';
  if (x > width * (1 - SIDE)) return 'right';
  return 'controls';
}
