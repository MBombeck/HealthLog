/**
 * `GET /api/timeline/compare?date=&values=`: the values in the four weeks
 * before and after one day of the timeline, and what else began or ended in
 * those weeks. The shape is `TimelineCompareResponse` in
 * `src/lib/day/contract.ts`; `loadTimelineCompare` builds it.
 *
 * Gated on the opt-in `timeline` module, admitted like the timeline and
 * narrowed the same way: a series or a lane the grant does not cover is not
 * read.
 */
import { apiHandler, requireRecordAuth } from "@/lib/api-handler";
import { apiError, apiSuccess, returnAllZodIssues } from "@/lib/api-response";
import { timelineCompareQuerySchema } from "@/lib/day/timeline-compare-schemas";
import { prisma } from "@/lib/db";
import { annotate } from "@/lib/logging/context";
import { requireModuleEnabled, resolveModuleMap } from "@/lib/modules/gate";
import {
  actingDomainVisibility,
  actingManagesRecord,
} from "@/lib/sharing/acting-domains";
import { loadTimelineCompare } from "@/lib/timeline/compare";
import { parseSeriesKeys } from "@/lib/timeline/load-timeline";
import { userDayKey } from "@/lib/tz/format";
import { resolveUserTimezone } from "@/lib/tz/resolver";

const invalid = { errorCode: "timeline.invalid" };

export const GET = apiHandler(async (request: Request) => {
  const { user, grantId } = await requireRecordAuth("read", "record");
  const gate = await requireModuleEnabled(user.id, "timeline");
  if (!gate.enabled) return gate.response;

  const params = new URL(request.url).searchParams;
  const parsed = timelineCompareQuerySchema.safeParse({
    date: params.get("date") ?? undefined,
    values: params.get("values") ?? undefined,
  });
  if (!parsed.success) return returnAllZodIssues(parsed.error, 422, invalid);
  const { date, values } = parsed.data;
  const seriesKeys = parseSeriesKeys(values);
  if (seriesKeys === null)
    return apiError("Unknown value series", 422, invalid);

  const [modules, domainVisible, manages, tz] = await Promise.all([
    resolveModuleMap(user.id),
    actingDomainVisibility(prisma, grantId),
    actingManagesRecord(prisma, grantId),
    resolveUserTimezone(user.id),
  ]);
  if (date > userDayKey(new Date(), tz)) {
    return apiError("`date` must not be after today", 422, invalid);
  }
  const compare = await loadTimelineCompare({
    recordId: user.id,
    date,
    seriesKeys,
    access: { modules, domainVisible, owner: grantId === null, manages },
    tz,
  });
  annotate({
    action: { name: "timeline.compare.read" },
    meta: {
      values: compare.values.length,
      told: compare.values.filter((v) => v.change !== null).length,
      items: compare.lanes.reduce((n, l) => n + l.items.length, 0),
      complete: compare.after.complete,
    },
  });
  return apiSuccess(compare);
});
