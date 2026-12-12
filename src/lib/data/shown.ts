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

/**
 * Whether a value is something to show: a finite number, a non-empty array
 * or string, a counted cell with `count > 0`, or `true`.
 */
export function hasValue(value: unknown): boolean {
  if (value == null || value === false) return false;
  if (value === true) return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (typeof value === "string") return value.trim().length > 0;
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === "object" && "count" in value) {
    const count = (value as Counted).count;
    return typeof count === "number" && count > 0;
  }
  return true;
}

/** Whether a counted cell (a summary, a presence metric) has readings. */
export function hasCount(cell: Counted | null | undefined): boolean {
  return typeof cell?.count === "number" && cell.count > 0;
}

/** The items whose `key` has a value, in their order. */
export function withData<T>(
  items: readonly T[],
  pick: (item: T) => unknown,
): T[] {
  return items.filter((item) => hasValue(pick(item)));
}
