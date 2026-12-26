/**
 * Which dose a take means, written from the rule and not from the code: the
 * reference the intake form's pick is compared with, over random schedules
 * and times, in the unit suite and down to the stored row.
 *
 * The most recent open dose behind the time comes first, of its own day or up
 * to six hours back. One ahead counts up to six hours, and goes before one
 * behind only when it is at most an hour ahead and nearer. A dose from before
 * the medication was added, for a time after that, and a dose of the evening
 * before that was missed by then count only when no other is in reach.
 */
export interface ModelSlot {
  at: number;
  /** The last instant the dose could be taken. */
  missedAfter: number;
}

const HOUR = 3_600_000;

export function modelSlot<T extends ModelSlot>(
  open: readonly T[],
  taken: number,
  dayStart: number,
  addedAt: number,
): T | null {
  const pick = (slots: readonly T[]): T | null => {
    const past = slots
      .filter(
        (s) => s.at <= taken && (s.at >= dayStart || taken - s.at <= 6 * HOUR),
      )
      .sort((a, b) => b.at - a.at)[0];
    const next = slots
      .filter((s) => s.at > taken && s.at - taken <= 6 * HOUR)
      .sort((a, b) => a.at - b.at)[0];
    if (past && next) {
      const ahead = next.at - taken;
      return ahead <= HOUR && ahead < taken - past.at ? next : past;
    }
    return past ?? next ?? null;
  };
  const behind = (s: T) =>
    (s.at < addedAt && taken >= addedAt) ||
    (s.at < dayStart && taken > s.missedAfter);
  return pick(open.filter((s) => !behind(s))) ?? pick(open.filter(behind));
}

/** A seeded generator (mulberry32), so a failing case comes back. */
export function seededRandom(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let x = Math.imul(a ^ (a >>> 15), 1 | a);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

/** Minutes of a day as `HH:mm`. */
export function minutesToHm(minutes: number): string {
  const two = (n: number) => String(n).padStart(2, "0");
  return `${two(Math.floor(minutes / 60))}:${two(minutes % 60)}`;
}
