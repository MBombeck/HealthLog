/**
 * When a client computed a day total (`computedAt`), and what the order of two
 * such times decides. One reading of it for every route that takes the field:
 * the nutrient and Health Connect day totals, screen time, the `stats:` rows
 * and their deletion.
 *
 * The time comes from the phone's clock, and a clock that runs ahead would
 * keep every later total out until its date is reached. So a time further
 * ahead than {@link CLOCK_AHEAD_MS} becomes the server's own when it arrives,
 * and one stored before that rule says nothing.
 */

/** How far a phone's clock may run ahead of the server's. */
export const CLOCK_AHEAD_MS = 5 * 60 * 1000;

/** The first instant no clock is believed to have reached. */
export function clockHorizon(now: Date = new Date()): Date {
  return new Date(now.getTime() + CLOCK_AHEAD_MS);
}

/** `computedAt` as a client sent it, never later than the server can know. */
export function sentComputedAt(iso: string, now: Date = new Date()): Date {
  const sent = new Date(iso);
  return sent > clockHorizon(now) ? now : sent;
}

/**
 * Whether the stored total was computed after the sent one, which is then an
 * older one delivered late. Without both times there is no order.
 */
export function computedLater(
  stored: Date | null | undefined,
  sent: Date | null | undefined,
  now: Date = new Date(),
): boolean {
  if (!stored || !sent || stored > clockHorizon(now)) return false;
  return stored > sent;
}
