/**
 * When a device's day total may stand in place of the stored one: the one
 * rule of `POST /api/nutrients/batch`, the `stats:` totals and the Health
 * Connect day totals.
 *
 * A total only says what its device knows. A new phone whose health store is
 * half filled sends a small figure for a day the old phone counted whole, and
 * a day it cannot read may look like 0. So a total that lowers the stored one
 * has to name it: `replaces` is the total this device last sent for the day,
 * null when it never sent one. A device that sent a total whose answer never
 * came cannot know which of the two is stored, so it may name a few
 * ({@link MAX_REPLACED_TOTALS}). A total at least as high needs no proof.
 *
 * An app that does not know the field leaves it out and keeps the last word,
 * as before. It must never get the refusal, which it would answer by sending
 * the same total again forever.
 *
 * `replaces` is compared as the row stores a total, so a caller converts and
 * rounds it exactly like the total itself ({@link storedReplaces}).
 */
import { computedLater } from "@/lib/measurements/computed-at";
import { valuesMatch } from "@/lib/measurements/cross-source-merge";

/** `undefined`: the client did not send the field. */
export type ReplacedTotal = number | readonly number[] | null | undefined;

/** Totals one entry may name. */
export const MAX_REPLACED_TOTALS = 4;

export const LOWER_THAN_STORED_REASON = "lower_than_stored" as const;

/** Why the stored total stays. */
export type DayTotalRefusal = "stale" | typeof LOWER_THAN_STORED_REASON;

/** Whether `total` would lower the stored one without naming it. */
export function isLowerThanStored(
  stored: number,
  total: number,
  replaces: ReplacedTotal,
): boolean {
  if (replaces === undefined) return false;
  if (total >= stored || valuesMatch(total, stored)) return false;
  return !namedTotals(replaces).some((named) => valuesMatch(stored, named));
}

function namedTotals(replaces: ReplacedTotal): readonly number[] {
  if (replaces == null) return [];
  return typeof replaces === "number" ? [replaces] : replaces;
}

/** `replaces` as sent, with every total turned into what a row stores. */
export function storedReplaces(
  replaces: ReplacedTotal,
  stored: (total: number) => number,
): ReplacedTotal {
  return replaces == null ? replaces : namedTotals(replaces).map(stored);
}

/**
 * Why a sent total does not take the place of the stored one, or null when it
 * does: it was computed earlier, or it lowers a total it does not name. The
 * caller holds the row's lock until its write.
 */
export function dayTotalRefusal(
  stored: { total: number; computedAt: Date | null },
  sent: { total: number; computedAt?: Date | null; replaces?: ReplacedTotal },
): DayTotalRefusal | null {
  if (computedLater(stored.computedAt, sent.computedAt)) return "stale";
  return isLowerThanStored(stored.total, sent.total, sent.replaces)
    ? LOWER_THAN_STORED_REASON
    : null;
}
