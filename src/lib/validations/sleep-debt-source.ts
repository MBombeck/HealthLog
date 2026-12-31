import type { MeasurementSource } from "@/generated/prisma/client";
import type { ResolvedSourcePriority } from "@/lib/validations/source-priority";

/**
 * The sources a sleep-debt figure can come from: the COMPUTED engine, which
 * always has one, and the devices whose own debt is stored as `SLEEP_DEBT`.
 * A device added here needs its mapper to write that type.
 */
const SLEEP_DEBT_SUPPLIERS: ReadonlySet<MeasurementSource> = new Set([
  "WHOOP",
  "COMPUTED",
]);

/**
 * The source of a user's sleep-debt figure: the first source on their
 * `sleepDebt` ladder that supplies one right now. `available` names the
 * devices with a current reading; COMPUTED is always available, so a user
 * whose ladder puts it first keeps HealthLog's own balance, and one without a
 * current device reading falls back to it.
 */
export function resolveSleepDebtSource(
  resolved: ResolvedSourcePriority,
  available: ReadonlySet<MeasurementSource> = new Set(),
): MeasurementSource {
  for (const source of resolved.metricPriority.sleepDebt) {
    if (!SLEEP_DEBT_SUPPLIERS.has(source)) continue;
    if (source === "COMPUTED" || available.has(source)) return source;
  }
  return "COMPUTED";
}
