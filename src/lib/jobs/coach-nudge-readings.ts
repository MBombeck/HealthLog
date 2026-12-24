/** What the Coach nudge's vitals triggers read (`coach-nudge.ts`). */
import {
  getEffectiveRange,
  type ThresholdOverridesJson,
} from "@/lib/analytics/effective-range";
import { readNewestRowsPerType } from "@/lib/measurements/newest-per-type";
import { loadUserSourcePriority } from "@/lib/rollups/measurement-read";
import { DEFAULT_TIMEZONE } from "@/lib/tz/resolver";

export type TriggerUser = {
  id: string;
  heightCm: number | null;
  dateOfBirth: Date | null;
  gender: string | null;
  thresholdsJson: unknown;
  timezone?: string | null;
  managedProfileAt: Date | null;
};

/** The person's own range for the metric, or the default one. */
export function rangeOf(
  user: TriggerUser,
  metric: "BLOOD_PRESSURE_SYS" | "WEIGHT" | "SLEEP_DURATION",
) {
  return getEffectiveRange(
    metric,
    user,
    (user.thresholdsJson ?? null) as ThresholdOverridesJson | null,
  ).range;
}

/** More readings of one type than two weeks hold. */
const TREND_ROW_CAP = 2000;

/**
 * The readings since `since` by the source ladder, as every trend is read: a
 * second scale that shows four kilos more is no drift.
 */
export async function readTrendRows(
  user: TriggerUser,
  type: "BLOOD_PRESSURE_SYS" | "WEIGHT",
  since: Date,
  now: Date,
) {
  const { rows } = await readNewestRowsPerType(user.id, [type], {
    perTypeCap: TREND_ROW_CAP,
    since,
    ladder: {
      priorityJson: await loadUserSourcePriority(user.id),
      timeZone: user.timezone ?? DEFAULT_TIMEZONE,
    },
  });
  return rows.filter((row) => row.measuredAt <= now);
}
