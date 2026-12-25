/** True when `at` falls inside a `[pausedAt, resumedAt ?? now)` pause era. */
export function isInPauseEra(
  at: Date,
  eras: readonly { pausedAt: Date; resumedAt: Date | null }[],
  now: Date,
): boolean {
  const t = at.getTime();
  return eras.some(
    (era) =>
      t >= era.pausedAt.getTime() && t < (era.resumedAt ?? now).getTime(),
  );
}

/**
 * The pauses of a medication, with the one its row alone knows of. Pauses are
 * recorded since version 1.25; a medication switched off before that, or
 * restored from a backup without them, has only `pausedAt`, and every day
 * since read as missed.
 */
export function pauseErasOf<
  E extends { pausedAt: Date; resumedAt: Date | null },
>(medication: {
  active: boolean;
  pausedAt: Date | null;
  pauseEras: readonly E[];
}): Array<E | { pausedAt: Date; resumedAt: null }> {
  const { active, pausedAt, pauseEras } = medication;
  return active || pausedAt === null || pauseEras.some((e) => !e.resumedAt)
    ? [...pauseEras]
    : [...pauseEras, { pausedAt, resumedAt: null }];
}

/**
 * Whether a dose of the live plan fell into a pause, so nobody asks for it
 * once the medication is back on: the ledger expects nothing there. The open
 * dose of a rolling cadence is still asked for, as the card does. It hangs on
 * the last take and not on a clock time, and without it nothing would ever
 * follow.
 */
export function pauseTookSlot(
  at: Date,
  medication: {
    pauseEras: readonly { pausedAt: Date; resumedAt: Date | null }[];
  },
  rolling: boolean,
  now: Date,
): boolean {
  return !rolling && isInPauseEra(at, medication.pauseEras, now);
}
