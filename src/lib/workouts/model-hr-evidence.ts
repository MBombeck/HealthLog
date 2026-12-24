/**
 * A session's heart rate for a model, the one read behind the workout
 * analysis and the Coach's workout evidence.
 *
 * With pulse kept from models (`model-exclusions.ts`) there is no curve
 * rebuilt from the person's pulse readings and no HRmax; the session's own
 * stored series stays, it is part of the workout. The age behind a predicted
 * HRmax follows `anthropometrics`. The exclusions come back too, for the rest
 * of what the caller says about the session (its steps).
 */
import { readModelExclusions } from "@/lib/ai/coach/history-reach-read";
import { isExcludedFromModels } from "@/lib/ai/model-exclusions";
import { buildWorkoutHrSeries } from "@/lib/workouts/hr-series";
import { userHrMax } from "@/lib/workouts/measured-hr-max";

export async function workoutHrEvidence(
  userId: string,
  row: {
    startedAt: Date;
    endedAt: Date;
    durationSec: number;
    samples: { samples: unknown } | null;
  },
  now: Date,
  age: () => number | null,
) {
  const exclusions = await readModelExclusions(userId);
  const pulseKept = !isExcludedFromModels("pulse", exclusions);
  const hrSeries = await buildWorkoutHrSeries({
    userId,
    startedAt: row.startedAt,
    endedAt: row.endedAt,
    durationSec: row.durationSec,
    storedSamples: row.samples?.samples ?? null,
    now,
    pulseWindow: pulseKept,
  });
  const hrMax = pulseKept
    ? await userHrMax(
        userId,
        exclusions.tokens.has("anthropometrics") ? null : age(),
      )
    : null;
  return { hrSeries, hrMax, exclusions };
}
