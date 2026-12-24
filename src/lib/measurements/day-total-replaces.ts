/**
 * When a device's day total may stand in place of the stored one: the one
 * rule of `POST /api/nutrients/batch`, the `stats:` totals and the Health
 * Connect day totals.
 *
 * A total only says what its device knows. A new phone whose health store is
 * half filled sends a small figure for a day the old phone counted whole, and
 * a day it cannot read may look like 0. So a total that lowers the stored one
 * has to name it: `replaces` is the total this device last sent for the day,
 * null when it never sent one. A total at least as high needs no proof.
 *
 * An app that does not know the field leaves it out and keeps the last word,
 * as before. It must never get the refusal, which it would answer by sending
 * the same total again forever.
 *
 * `replaces` is compared as the row stores a total, so a caller converts and
 * rounds it exactly like the total itself.
 */
import { valuesMatch } from "@/lib/measurements/cross-source-merge";

/** `undefined`: the client did not send the field. */
export type ReplacedTotal = number | null | undefined;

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
  return replaces === null || !valuesMatch(stored, replaces);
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
  if (
    stored.computedAt &&
    sent.computedAt &&
    stored.computedAt > sent.computedAt
  ) {
    return "stale";
  }
  return isLowerThanStored(stored.total, sent.total, sent.replaces)
    ? LOWER_THAN_STORED_REASON
    : null;
}
