/**
 * The one reorder rule of every arrangement editor (`ArrangeList`): move a
 * row to the place of another, among the rows the person can see.
 */
export interface OrderableRow {
  id: string;
  order: number;
}

/**
 * Move `from` to the place of `to` among the VISIBLE entries of `list`.
 *
 * An editor may list only some entries (sources the account does not use,
 * tiles the web does not draw). The visible entries are reordered among
 * themselves and written back into the slots visible entries held, so a
 * hidden entry keeps its slot and a move never trades places with an entry
 * the person cannot see. Returns `null` when nothing moves.
 */
export function reorderAmongVisible<T>(
  list: readonly T[],
  from: T,
  to: T,
  isVisible: (entry: T) => boolean = () => true,
): T[] | null {
  const shown = list.filter(isVisible);
  const fromIdx = shown.indexOf(from);
  const toIdx = shown.indexOf(to);
  if (fromIdx < 0 || toIdx < 0 || fromIdx === toIdx) return null;
  shown.splice(toIdx, 0, ...shown.splice(fromIdx, 1));
  let next = 0;
  return list.map((entry) => (isVisible(entry) ? shown[next++] : entry));
}

/**
 * Move the row identified by `fromId` to the position of `toId` (among the
 * rows `isVisible` admits, every row by default), then renumber every row to
 * a dense 0-based `order`. Returns a NEW array of NEW row objects; the input
 * is never mutated. A no-op move (same id, an id missing or hidden) still
 * returns a densely renumbered copy so the caller can treat the output as
 * canonical.
 */
export function reorderById<T extends OrderableRow>(
  rows: readonly T[],
  fromId: string,
  toId: string,
  isVisible?: (row: T) => boolean,
): T[] {
  const sorted = [...rows].sort((a, b) => a.order - b.order);
  const from = sorted.find((r) => r.id === fromId);
  const to = sorted.find((r) => r.id === toId);
  const moved =
    from && to ? reorderAmongVisible(sorted, from, to, isVisible) : null;
  return (moved ?? sorted).map((r, i) => ({ ...r, order: i }));
}

/** The id order after moving `fromId` to the place of `toId`. */
export function moveId<T extends string>(
  ids: readonly T[],
  fromId: string,
  toId: string,
): T[] {
  return (
    (reorderAmongVisible<string>(ids, fromId, toId) as T[] | null) ?? [...ids]
  );
}

/** Whether two id orders are the same: a draft moved back is no draft. */
export function sameOrder(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id, i) => id === b[i]);
}
