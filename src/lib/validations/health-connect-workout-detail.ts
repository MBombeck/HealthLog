/**
 * What an exercise session carries beyond its type and window
 * (`workout-detail`): Health Connect's totals over the session, its
 * heart-rate curve and its route. Sent only when `state.capabilities` lists
 * `workout-detail`; an app before it sends none of the three.
 */
import { z } from "zod/v4";

import { isoDateTime } from "@/lib/validations/datetime";
import type { WorkoutPart } from "@/lib/workouts/omit-invalid-parts";

/** Heart-rate samples and route points per session, each. */
export const HC_WORKOUT_DETAIL_MAX_POINTS = 2500;

const sendOnly = "Sent only when `state` lists `workout-detail`.";

const bpm = z.number().min(0).max(300);

export const hcWorkoutTotalsSchema = z
  .object({
    energyKcal: z.number().min(0).max(100_000).optional().meta({
      description: "Energy burned over the session, kcal.",
    }),
    distanceM: z.number().min(0).max(1_000_000).optional().meta({
      description: "Distance over the session, metres.",
    }),
    steps: z.number().int().min(0).max(1_000_000).optional().meta({
      description: "Steps over the session.",
    }),
    elevationM: z.number().min(0).max(20_000).optional().meta({
      description: "Elevation gained over the session, metres.",
    }),
    heartRateMin: bpm.optional().meta({
      description: "Lowest heart rate, beats per minute.",
    }),
    heartRateAvg: bpm.optional().meta({
      description: "Mean heart rate, beats per minute.",
    }),
    heartRateMax: bpm.optional().meta({
      description: "Highest heart rate, beats per minute.",
    }),
    pauseSec: z
      .number()
      .int()
      .min(0)
      .max(7 * 86_400)
      .optional()
      .meta({ description: "The session's pause segments summed, seconds." }),
  })
  .strict();

export const hcWorkoutDetailFields = {
  totals: hcWorkoutTotalsSchema.optional().meta({
    description: `Health Connect's \`aggregate()\` over the session window, each key only when Health Connect has it. ${sendOnly} A session sent again updates the keys it carries.`,
  }),
  samples: z
    .array(z.object({ time: isoDateTime(), bpm }).strict())
    .max(HC_WORKOUT_DETAIL_MAX_POINTS)
    .optional()
    .meta({
      description: `The session's heart-rate curve, downsampled on the phone. ${sendOnly} Replaces the stored curve; counts toward the batch's sample cap.`,
    }),
  route: z
    .array(
      z
        .object({
          time: isoDateTime(),
          lat: z.number().min(-90).max(90),
          lon: z.number().min(-180).max(180),
          alt: z.number().min(-1000).max(10_000).optional(),
        })
        .strict(),
    )
    .max(HC_WORKOUT_DETAIL_MAX_POINTS)
    .optional()
    .meta({
      description: `The session's route, downsampled on the phone. ${sendOnly} Stored encrypted, and only while the account keeps routes (\`storeWorkoutRoutes\`); otherwise dropped and the session still lands. Replaces the stored route; counts toward the batch's sample cap.`,
    }),
};

/**
 * The parts of a session that are left out when they fail validation, while
 * the session is stored (`@/lib/health-connect/parse-record`).
 */
export const HC_SESSION_PARTS = [
  "samples",
  "route",
  "totals",
] as const satisfies readonly WorkoutPart[];
