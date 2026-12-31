const GAP = 8;

/**
 * How far a menu or popover stays from each edge of the window: a small gap,
 * and on a phone held sideways the notch and the home indicator as well.
 * Read as the layer opens, so a rotated phone gets its new edges.
 */
export function windowEdgePadding() {
  const root = getComputedStyle(document.documentElement);
  const edge = (side: string) =>
    GAP + (parseFloat(root.getPropertyValue(`--safe-area-${side}`)) || 0);
  return {
    top: edge("top"),
    right: edge("right"),
    bottom: edge("bottom"),
    left: edge("left"),
  };
}
