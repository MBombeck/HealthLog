/**
 * When a re-post may take nutrients out of a stored meal.
 *
 * An entry replaces its meal whole, and a group of loose samples carries the
 * same external id on every device. A device that knows only some of the
 * samples, a new phone or one that may no longer read a nutrient, would write
 * its part over the full meal. So a device says which stored state it lowers:
 * every answer that leaves a meal stored carries that meal's `state`, and an
 * entry's `replaces` names the one, or the few, the device last got. Without
 * the right one a meal keeps its nutrients (`WOULD_LOSE_NUTRIENTS`). An
 * entry that takes nothing out needs no state, and one without the field
 * replaces the meal as before the rule existed.
 */
import { createHash } from "node:crypto";

/** The state a device names, null when it knows none, absent before the field. */
export type NamedState = string | readonly string[] | null | undefined;

type Nutrients = Readonly<Record<string, number>>;

/** A stable string of a nutrient map, whatever its key order. */
export function nutrientKey(map: Nutrients): string {
  return JSON.stringify(
    Object.keys(map)
      .sort()
      .map((k) => [k, map[k]]),
  );
}

/**
 * An opaque name for what a meal holds now, over its id and its stored
 * amounts, so a restored backup answers the same one. It is derived from
 * health data: answer it to the owner's device, never log it.
 */
export function mealState(id: string, nutrients: Nutrients): string {
  return createHash("sha256")
    .update(`${id}\n${nutrientKey(nutrients)}`)
    .digest("base64url")
    .slice(0, 22);
}

/**
 * Whether an entry would take a nutrient, or part of one, out of the stored
 * meal without naming the state it does that to. `id` is null for a meal that
 * is new in the same batch, whose state no device can know yet.
 */
export function wouldLoseNutrients(
  stored: { id: string | null; nutrients: Nutrients },
  sent: { nutrients: Nutrients; replaces: NamedState },
): boolean {
  if (sent.replaces === undefined) return false;
  const loses = Object.entries(stored.nutrients).some(
    ([code, amount]) => (sent.nutrients[code] ?? 0) < amount,
  );
  if (!loses) return false;
  if (stored.id === null || sent.replaces === null) return true;
  return ![sent.replaces]
    .flat()
    .includes(mealState(stored.id, stored.nutrients));
}
