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
