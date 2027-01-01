/**
 * How wide a label on the timeline comes out, before it is drawn, and where
 * it is drawn from so the plot's edge never cuts its letters.
 */

/** Label font size in the lanes, px. */
export const LABEL_FONT_PX = 11;
/** Estimated advance of one label character at 11 px, on the wide side. */
const LABEL_CHAR_PX = 6.1;

/** How much wider than estimated a name can come out: "Common" is all m's. */
const WIDE_LETTERS = 1.25;

/** Estimated width of a label at `fontPx`. */
export function estimateTextWidth(text: string, fontPx = LABEL_FONT_PX) {
  return text.length * LABEL_CHAR_PX * (fontPx / LABEL_FONT_PX);
}

/**
 * `text` cut to fit `maxWidth` at `fontPx`, with an ellipsis when it had to
 * be cut. Lane and value names sit in a fixed column; a long translation
 * must not run into the plot.
 */
export function fitText(
  text: string,
  maxWidth: number,
  fontPx = LABEL_FONT_PX,
) {
  if (estimateTextWidth(text, fontPx) <= maxWidth) return text;
  const perChar = LABEL_CHAR_PX * (fontPx / LABEL_FONT_PX);
  const keep = Math.max(1, Math.floor(maxWidth / perChar) - 1);
  return `${text.slice(0, keep).trimEnd()}…`;
}

/** The estimated end a name from `a` may reach and still stay before `right`. */
export function estimatedEnd(a: number, right: number): number {
  return a + (right - a) / WIDE_LETTERS;
}

/**
 * Where a name is drawn from. One left of its mark ends there, and one above
 * its bar that might reach past the plot's edge `right` ends on the edge.
 */
export function labelAnchor(
  { x, end, text }: { x: number; end?: number; text: string },
  right: number,
): { x: number; textAnchor?: "end" } {
  if (end !== undefined) return { x: end, textAnchor: "end" };
  return x + estimateTextWidth(text) > estimatedEnd(x, right)
    ? { x: right, textAnchor: "end" }
    : { x };
}
