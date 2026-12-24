/**
 * GET /api/insights/intraday?kind=spo2|hrv&date=YYYY-MM-DD
 *
 * One local day of SpO2 or HRV readings in ten-minute buckets, for the
 * intraday chart on the SpO2 and HRV pages: the pulse chart's read
 * (`/api/insights/pulse/intraday`) without its resting baseline and tension
 * window. A day outside the dense raw window reads back at the hourly grain;
 * `resolution` says which. HRV charts the measure with more samples that
 * day (the account's measure on a tie, `dayChartHrvMeasure`) and names the
 * type it read; the day's readings come from one source, the one the source
 * order ranks first
 * (`loadIntradayVital`).
 *
 * MANAGE-level read over the whole record, cookie or Bearer, like the pulse
 * read. No AI anywhere on the path. RMSSD belongs to the recovery module and
 * is not read while that module is off (`visibleOverlayTypes`); the answer is
 * then an empty day, not a refusal. `date` defaults to the local today;
 * anything but a `YYYY-MM-DD` literal, or an unknown `kind`, is a 422.
 */
import { z } from "zod";

import { apiHandler, requireRecordAuth } from "@/lib/api-handler";
import { apiSuccess, returnAllZodIssues } from "@/lib/api-response";
import { resolveUserTimezone } from "@/lib/tz/resolver";
import { userDayKey } from "@/lib/tz/format";
import { annotate } from "@/lib/logging/context";
import {
  INTRADAY_VITAL_KINDS,
  loadIntradayVital,
} from "@/lib/analytics/intraday-vital-io";
import { visibleOverlayTypes } from "@/lib/sleep/night-overlays";
import { loadUserSourcePriority } from "@/lib/rollups/measurement-read";

export const dynamic = "force-dynamic";

const querySchema = z.object({
  kind: z.enum(INTRADAY_VITAL_KINDS),
  date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
});

export const GET = apiHandler(async (req: Request) => {
  const { user } = await requireRecordAuth("manage", "record");

  const url = new URL(req.url);
  const parsed = querySchema.safeParse({
    kind: url.searchParams.get("kind") ?? undefined,
    date: url.searchParams.get("date") ?? undefined,
  });
  if (!parsed.success) return returnAllZodIssues(parsed.error);

  const timezone = await resolveUserTimezone(user.id);
  const dateKey = parsed.data.date ?? userDayKey(new Date(), timezone);
  const result = await loadIntradayVital(
    user.id,
    timezone,
    dateKey,
    parsed.data.kind,
    await visibleOverlayTypes(user.id),
    await loadUserSourcePriority(user.id),
  );

  annotate({
    action: { name: "insights.vital.intraday" },
    meta: {
      kind: result.kind,
      type: result.type,
      source: result.source,
      buckets: result.series.length,
      resolution: result.resolution,
    },
  });

  return apiSuccess(result);
});
