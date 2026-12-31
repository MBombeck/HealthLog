const GAP = 8;
/** Below this the calendar, seven 44 px days, needs the window's whole width. */
const NARROW = 352;

/**
 * How far a menu or popover stays from each edge of the window: a small gap,
 * and on a phone held sideways the notch and the home indicator as well.
 * Read as the layer opens, so a rotated phone gets its new edges.
 */
export function windowEdgePadding() {
  const root = getComputedStyle(document.documentElement);
  const beside = window.innerWidth < NARROW ? 0 : GAP;
  const edge = (side: string, gap: number) =>
    gap + (parseFloat(root.getPropertyValue(`--safe-area-${side}`)) || 0);
  return {
    top: edge("top", GAP),
    right: edge("right", beside),
    bottom: edge("bottom", GAP),
    left: edge("left", beside),
  };
}
