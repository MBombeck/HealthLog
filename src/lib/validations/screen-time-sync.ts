/**
 * The screen-time day of the Android sync's batch (`SCREEN_TIME_DAY` in
 * `aggregates` of `POST /api/health-connect/batch`), beside the rest of the
 * wire in `@/lib/validations/health-connect-sync`.
 */
import { z } from "zod/v4";

import {
  SCREEN_TIME_CATEGORIES,
  SCREEN_TIME_DAY_METRIC,
  SCREEN_TIME_MAX_APPS,
} from "@/lib/screen-time/categories";
import { isoDateTime } from "@/lib/validations/datetime";

const dayKey = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

/**
 * One local day of phone usage, from the phone's usage access (not from
 * Health Connect). Sent only while `state.wantedAggregates` lists
 * `SCREEN_TIME_DAY`. The day's figures land as SCREEN_TIME,
 * SCREEN_TIME_EVENING and PHONE_UNLOCKS; the categories and, with the
 * phone's app switch on, the apps land beside them.
 */
export const hcScreenTimeDaySchema = z
  .object({
    metric: z.literal(SCREEN_TIME_DAY_METRIC),
    day: dayKey.meta({
      description: "The phone's local calendar day, `YYYY-MM-DD`.",
    }),
    partial: z.boolean().meta({
      description:
        "True for the running day. It is sent again on every run and overwrites the stored figures; a later complete send replaces it.",
    }),
    computedAt: isoDateTime().meta({
      description:
        "When the phone computed the day. A day computed earlier than the stored one is answered `skipped`, reason `stale`. A time more than five minutes ahead of the server's clock counts as the moment it arrives. More than a day ahead is refused, reason `out_of_range`.",
    }),
    totalMinutes: z.number().int().min(0).max(1440).meta({
      description:
        "Foreground minutes of every app, launcher and system UI left out.",
    }),
    eveningMinutes: z.number().int().min(0).max(180).meta({
      description: "The same from 21:00 local time to midnight.",
    }),
    unlocks: z.number().int().min(0).max(5000).meta({
      description: "Keyguard dismissals (`KEYGUARD_HIDDEN`) in the day.",
    }),
    categories: z
      .partialRecord(
        z.enum(SCREEN_TIME_CATEGORIES),
        z.number().int().min(0).max(1440),
      )
      .meta({
        description:
          "Minutes per `ApplicationInfo.category`; `other` for an app that declares none. A category left out had no minutes.",
      }),
    appLevel: z.boolean().meta({
      description:
        "The phone's app switch. False: any `apps` is ignored, and the server deletes every per-app figure it holds for the account. A batch with one day saying false stores no app names on any of its days.",
    }),
    apps: z
      .array(
        z
          .object({
            package: z.string().min(1).max(255),
            label: z.string().max(255).optional(),
            category: z.enum(SCREEN_TIME_CATEGORIES),
            minutes: z.number().int().min(1).max(1440),
          })
          .strict(),
      )
      .max(SCREEN_TIME_MAX_APPS)
      .optional()
      .meta({
        description:
          "Per-app minutes, stored sealed at rest and only when `appLevel` is true on every day of the batch.",
      }),
  })
  .strict()
  .meta({ id: "HealthConnectScreenTimeDay" });

export type HcScreenTimeDay = z.infer<typeof hcScreenTimeDaySchema>;
