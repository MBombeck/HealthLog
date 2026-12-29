/**
 * What an entry that is not written gives to the one that is.
 *
 * A phone takes `duplicate` as settled and never sends the entry again, so a
 * part only that entry carried would be lost. The entry that is written takes
 * every part it lacks from the one that is not, whether it came without the
 * part or with one nobody could read (`omit-invalid-parts.ts`).
 */
import { routeClimbM } from "@/lib/workouts/route-climb";

import type { PreparedWorkout } from "./entries";

function handOver(from: PreparedWorkout, to: PreparedWorkout): void {
  to.samples ??= from.samples;
  if (!to.route && from.route) {
    to.route = from.route;
    // As for a track of its own (`preparedFor`).
    to.row.elevationM ??= routeClimbM(from.route.geometry);
  }
  // Apple's zones belong to an Apple Health workout only (`preparedFor`).
  if (to.row.source === "APPLE_HEALTH") {
    to.row.heartRateZones ??= from.row.heartRateZones;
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
