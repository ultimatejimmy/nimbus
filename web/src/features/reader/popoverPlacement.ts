/** Where the passage sits on screen, in viewport pixels. */
export interface Anchor {
  x: number;
  top: number;
  bottom: number;
}

const GAP = 8;
// What Android and Chrome put around a selection. None of it can be measured or moved from a page.
const TOOLBAR = 64;
const HANDLES = 36;
const SEARCH_BAR = 100;

/** The popover's top edge. With `phoneToolbar`, it keeps clear of the phone's own selection controls. */
export function popoverTop(anchor: Anchor, height: number, screen: number, phoneToolbar: boolean): number {
  if (!phoneToolbar) {
    // Above the passage, or below it when there is no room.
    const above = anchor.top - height - GAP;
    return above > GAP ? above : Math.min(screen - height - GAP, anchor.bottom + 12);
  }
  // The toolbar goes above the selection, or below it near the top of the screen.
  const toolbarBelow = anchor.top < TOOLBAR + 24;
  const below = anchor.bottom + HANDLES + (toolbarBelow ? TOOLBAR : 0);
  const lowest = screen - SEARCH_BAR - height;
  if (below <= lowest) return below;
  const above = anchor.top - TOOLBAR - height - GAP;
  return above >= GAP ? above : Math.max(GAP, lowest);
}
