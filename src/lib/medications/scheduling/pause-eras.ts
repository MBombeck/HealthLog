import { userDayKey } from "@/lib/tz/format";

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
  return active || !pausedAt || pauseEras.some((e) => !e.resumedAt)
    ? [...pauseEras]
    : [...pauseEras, { pausedAt, resumedAt: null }];
}

/**
 * Whether a pause took a dose, so nobody asks for it once the medication is
 * back on and the ledger expects nothing there. Two doses outlast a pause,
 * because without them nothing would ever follow: the open dose of a rolling
 * cadence, which hangs on the last take and not on a clock time, and a
 * one-time dose whose medication is on again before its day is over. After
 * that day there is nothing left to take.
 */
export function pauseTookSlot(
  at: Date,
  medication: {
    oneShot: boolean;
    pauseEras: readonly { pausedAt: Date; resumedAt: Date | null }[];
  },
  opts: { rolling: boolean; timeZone: string; now: Date },
): boolean {
  if (opts.rolling) return false;
  const dayOf = (instant: Date) => userDayKey(instant, opts.timeZone);
  const eras = medication.oneShot
    ? medication.pauseEras.filter(
        ({ resumedAt }) => !resumedAt || dayOf(resumedAt) > dayOf(at),
      )
    : medication.pauseEras;
  return isInPauseEra(at, eras, opts.now);
}
