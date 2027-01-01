/**
 * `GET /api/timeline/usual-range?value=&date=`: the person's own usual range
 * behind one value line, read when that line is tapped or focused. The shape
 * is `TimelineUsualRangeResponse` in `src/lib/day/contract.ts`;
 * `loadUsualRange` builds it. Gated, admitted and narrowed like the timeline.
 */
import { apiHandler, requireRecordAuth } from "@/lib/api-handler";
import { apiError, apiSuccess, returnAllZodIssues } from "@/lib/api-response";
import { timelineUsualRangeQuerySchema } from "@/lib/day/timeline-usual-range-schemas";
import { prisma } from "@/lib/db";
import { annotate } from "@/lib/logging/context";
import { requireModuleEnabled, resolveModuleMap } from "@/lib/modules/gate";
import {
  actingDomainVisibility,
  actingManagesRecord,
} from "@/lib/sharing/acting-domains";
import { parseSeriesKeys } from "@/lib/timeline/load-timeline";
import { loadUsualRange } from "@/lib/timeline/usual-range";
import { userDayKey } from "@/lib/tz/format";
import { resolveUserTimezone } from "@/lib/tz/resolver";

const invalid = { errorCode: "timeline.invalid" };

export const GET = apiHandler(async (request: Request) => {
  const { user, grantId } = await requireRecordAuth("read", "record");
  const gate = await requireModuleEnabled(user.id, "timeline");
  if (!gate.enabled) return gate.response;

  const params = new URL(request.url).searchParams;
  const parsed = timelineUsualRangeQuerySchema.safeParse({
    date: params.get("date") ?? undefined,
    value: params.get("value") ?? undefined,
  });
  if (!parsed.success) return returnAllZodIssues(parsed.error, 422, invalid);
  const { date, value } = parsed.data;
  const keys = parseSeriesKeys(value);
  if (keys?.length !== 1)
    return apiError("Not one known value series", 422, invalid);

  const [modules, domainVisible, manages, tz] = await Promise.all([
    resolveModuleMap(user.id),
    actingDomainVisibility(prisma, grantId),
    actingManagesRecord(prisma, grantId),
    resolveUserTimezone(user.id),
  ]);
  if (date > userDayKey(new Date(), tz)) {
    return apiError("`date` must not be after today", 422, invalid);
  }
  const range = await loadUsualRange({
    recordId: user.id,
    key: keys[0],
    date,
    access: { modules, domainVisible, owner: grantId === null, manages },
    tz,
  });
  annotate({
    action: { name: "timeline.usual-range.read" },
    meta: { found: range.band !== null },
  });
  return apiSuccess(range);
});
