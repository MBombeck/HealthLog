/**
 * `GET /api/insights/targets` — per-metric target tiles + consistency strips.
 *
 * Thin handler: auth → `cachedSwr(buildTargetsResponse)` → `apiSuccess`. The
 * domain function lives in `@/lib/targets/build-response` so the ~1.4k-line
 * walk can be unit-tested without the route shell.
 */
import { apiSuccess } from "@/lib/api-response";
import { apiHandler, requireRecordAuth } from "@/lib/api-handler";
import { annotate } from "@/lib/logging/context";
import {
  cachedSwr,
  dayCellKey,
  caches,
  type ServerCache,
} from "@/lib/cache/server-cache";
import { buildTargetsResponse } from "@/lib/targets/build-response";
import { localiseTargetLabels } from "@/lib/targets/localise-labels";
import { resolveModuleMap } from "@/lib/modules/gate";
import { targetsForModules } from "@/lib/targets/module-mask";
import { resolveServerLocale } from "@/lib/i18n/server-locale";

export const dynamic = "force-dynamic";

export const GET = apiHandler(async () => {
  // A read of the whole record, with no provider anywhere on the path, at the
  // level the dashboard snapshot answers: the weight band and the BMI chart
  // read it inside a shared record, and a read or write grant got a 403.
  const { user, actor } = await requireRecordAuth("read", "record");
  // v1.16.8 — stale-while-revalidate read. The cold build is the multi-query
  // walk in `buildTargetsResponse`; past the 60 s fresh TTL the prior body
  // serves immediately while ONE background rebuild warms the cell. Writes
  // hard-evict the bucket (`invalidateUser*` → `deleteByPrefix`), so user
  // actions always reflect on the next read.
  const body = await cachedSwr(
    caches.insightsTargets as ServerCache<
      Awaited<ReturnType<typeof buildTargetsResponse>>
    >,
    dayCellKey(user.id, user.timezone),
    () => buildTargetsResponse(user),
    annotate,
  );
  // The cached body carries label keys; the reader's language words them.
  const locale = await resolveServerLocale({
    userLocale: actor.locale ?? null,
  });
  const shown = targetsForModules(body, await resolveModuleMap(user.id));
  return apiSuccess(localiseTargetLabels(shown, locale));
});
