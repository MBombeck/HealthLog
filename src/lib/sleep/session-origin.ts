/**
 * The origin of a reconstructed sleep session: the app and device behind the
 * winning writer's rows (`Measurement.externalSourceVersion`,
 * `@/lib/measurements/reading-origin`). After the writer collapse a session
 * is one writer's, so it has one origin; when its rows name different ones,
 * the one most of them name stands. Null when none names one.
 */
export function sessionOrigin(
  rows: ReadonlyArray<{ externalSourceVersion?: string | null }>,
): string | null {
  const counts = new Map<string, number>();
  let best: string | null = null;
  let bestCount = 0;
  for (const { externalSourceVersion: origin } of rows) {
    if (!origin) continue;
    const count = (counts.get(origin) ?? 0) + 1;
    counts.set(origin, count);
    if (count > bestCount) {
      best = origin;
      bestCount = count;
    }
  }
  return best;
}
