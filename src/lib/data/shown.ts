/**
 * The one rule for whether a data surface appears: only with something to
 * show. A card, chart, list header, picker option or settings row without a
 * value is not rendered at all: no empty card, no "0", no "—", no "no data
 * yet" block. When a whole page has nothing, the page shows its one empty
 * state (a title and the capture action) and nothing else.
 *
 * Whether a surface has data is the server's answer (`/api/insights/presence`,
 * the summaries' `count`, a list's length); these helpers only read it, they
 * never recompute it. Client-safe.
 */

/** Something that carries a server count. */
export interface Counted {
  count?: number | null;
}

/** Whether a counted cell (a summary, a presence metric) has readings. */
export function hasCount(cell: Counted | null | undefined): boolean {
  return typeof cell?.count === "number" && cell.count > 0;
}
