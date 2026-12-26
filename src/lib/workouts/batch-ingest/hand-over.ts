/**
 * What an entry that is not written gives to the one that is.
 *
 * A phone takes `duplicate` as settled and never sends the entry again. That
 * is right while the stored twin is whole. When one of the two arrived with a
 * part nobody could read (`omit-invalid-parts.ts`), the other's valid part
 * would be lost with it, so the entry that is written takes every part it
 * lacks from the one that is not.
 */
import { routeClimbM } from "@/lib/workouts/route-climb";

import type { PreparedWorkout } from "./entries";

function handOver(from: PreparedWorkout, to: PreparedWorkout): void {
  if (from.omitted.length === 0 && to.omitted.length === 0) return;
  to.samples ??= from.samples;
  if (!to.route && from.route) {
    to.route = from.route;
    // As for a track of its own (`preparedFor`).
    to.row.elevationM ??= routeClimbM(from.route.geometry);
  }
}

/**
 * Settle the parts among the entries of a batch before the write.
 * `twinOf` names, for every entry the duplicate pick dropped, the index of
 * the entry kept in its place. Entries under one external id follow: the
 * unique key lets only the first of them in.
 */
export function handOverParts(
  prepared: readonly PreparedWorkout[],
  twinOf: ReadonlyMap<number, number>,
): void {
  const byIndex = new Map(prepared.map((p) => [p.index, p]));
  for (const [dropped, kept] of twinOf) {
    handOver(byIndex.get(dropped)!, byIndex.get(kept)!);
  }
  const firstOfKey = new Map<string, PreparedWorkout>();
  for (const p of prepared) {
    if (!p.dedupKey || twinOf.has(p.index)) continue;
    const key = `${p.dedupKey.source}::${p.dedupKey.externalId}`;
    const first = firstOfKey.get(key);
    if (first) handOver(p, first);
    else firstOfKey.set(key, p);
  }
}
