/**
 * PUT /api/dashboard/chart-overlay-prefs — v1.4.18
 *
 * Persist a single chart's overlay-prefs (3 toggles) onto the existing
 * `User.dashboardWidgetsJson` blob. the maintainer rejected v1.4.16's always-on
 * chart overlays (gradient fill, personal-baseline reference line,
 * target-zone shading); the new pattern is per-chart switches that the
 * user opts into independently and that persist per user.
 *
 * Why a partial-update route instead of round-tripping the full layout:
 * the client only knows which chart it's flipping; making it re-send the
 * entire widget array would force every chart wrapper to read+write the
 * full layout state, which is wasteful and racy when multiple charts
 * are mutated simultaneously. The handler reads the current layout, merges
 * the new prefs for the supplied `chartKey`, and writes it back inside the
 * same request.
 */
import { apiHandler, requireAuth } from "@/lib/api-handler";
import { apiSuccess, sanitiseZodIssues } from "@/lib/api-response";
import { parseJsonBody } from "@/lib/api/body";
import { shouldEmitAuditRow } from "@/lib/audit-dedup";
import { annotate } from "@/lib/logging/context";
import { prisma, toJson } from "@/lib/db";
import {
  resolveDashboardLayout,
  serializeDashboardLayout,
  type DashboardLayout,
} from "@/lib/dashboard-layout";
import { CHART_OVERLAY_KEYS } from "@/lib/dashboard/chart-overlay-prefs";
import { invalidateUserDashboardWidgets } from "@/lib/cache/invalidate";
import { z } from "zod/v4";
import {
  MAX_NIGHT_OVERLAY_LINES,
  NIGHT_OVERLAY_KINDS,
} from "@/lib/sleep/night-overlay-kinds";
import type { NextRequest } from "next/server";
import { auditLog } from "@/lib/auth/audit";
import { fireAndForget } from "@/lib/logging/fire-and-forget";

const prefsSchema = z
  .object({
    chartKey: z.enum(CHART_OVERLAY_KEYS),
    prefs: z
      .object({
        showTrendIndicator: z.boolean(),
        showTrendArrow: z.boolean(),
        showTargetRange: z.boolean(),
        comparisonBaseline: z
          .enum(["none", "lastMonth", "lastYear"])
          .default("none"),
        // v1.30.1 — persisted range-tab selection (M2 QoL fix). Optional so
        // a client on an older cached bundle that never sends it doesn't
        // 422. Literal set mirrors `CHART_RANGE_POINTS` in dashboard-layout.
        rangePoints: z
          .union([z.literal(0), z.literal(7), z.literal(30), z.literal(90)])
          .optional(),
        // #1419 — the night metrics the sleep timeline draws over its
        // stages. Optional for the same older-bundle reason as rangePoints.
        overlayLines: z
          .array(z.enum(NIGHT_OVERLAY_KINDS))
          .max(MAX_NIGHT_OVERLAY_LINES)
          .optional(),
        // #1943: the resting line on the pulse page. A client that predates
        // it sends the slot without it, and the stored choice stays.
        showRestingHeartRate: z.boolean().optional(),
      })
      .strict(),
  })
  .strict();

export const PUT = apiHandler(async (request: NextRequest) => {
  const { user } = await requireAuth();

  // v1.4.43 — sibling of `/api/dashboard/widgets`; the per-chart
  // overlay popover hits this on every toggle so the multi-issue
  // envelope matches widgets exactly. Audit breadcrumb keyed
  // `dashboard.chart-overlay.validation-failed`, deduped via the
  // shared `shouldEmitAuditRow` 60 s `(userId, action)` window so a
  // misbehaving iOS client looping the popover cannot flood the
  // audit ledger.
  const parsed = await parseJsonBody(request, prefsSchema, {
    maxBytes: 64 * 1024,
    action: "dashboard.chart-overlay.validation-failed",
    countIssues: true,
    onInvalid: (error) => {
      if (
        shouldEmitAuditRow(user.id, "dashboard.chart-overlay.validation-failed")
      ) {
        const issues = sanitiseZodIssues(error.issues);
        fireAndForget(
          () =>
            auditLog("dashboard.chart-overlay.validation-failed", {
              userId: user.id,
              details: { issues },
            }),
          { action: "audit.log.write" },
        );
      }
    },
  });
  if (!parsed.ok) return parsed.error;

  // Read-modify-write under a row lock, so two concurrent toggles (two
  // tabs, two charts flipped in quick succession) can neither drop one
  // another's update nor fail. `FOR UPDATE` queues every writer for this
  // account behind the one holding the row, and the read happens through
  // the same `tx`, after the lock, so it sees the previous writer's commit.
  // A Serializable transaction used to guard this instead: it kept the
  // updates from clobbering each other by aborting all but one of them
  // with a serialization failure, which surfaced as a 500.
  // Resolver normalises legacy / missing fields, so layouts saved
  // before v1.4.18 pick up the new field with default-empty prefs
  // without a one-off migration.
  await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM users WHERE id = ${user.id} FOR UPDATE`;
    const row = await tx.user.findUnique({
      where: { id: user.id },
      select: { dashboardWidgetsJson: true },
    });

    const current = resolveDashboardLayout(row?.dashboardWidgetsJson);
    const { chartKey, prefs } = parsed.data;
    const next: DashboardLayout = {
      ...current,
      chartOverlayPrefs: {
        ...(current.chartOverlayPrefs ?? {}),
        [chartKey]: {
          ...prefs,
          showRestingHeartRate:
            prefs.showRestingHeartRate ??
            current.chartOverlayPrefs?.[chartKey]?.showRestingHeartRate,
        },
      },
    };
    const normalized = serializeDashboardLayout(next);

    await tx.user.update({
      where: { id: user.id },
      data: {
        dashboardWidgetsJson: toJson(normalized),
      },
    });
  });

  // The partial-update path mutates the same `User.dashboardWidgetsJson`
  // blob the `/api/dashboard/widgets` GET reads from. Bust the cache so
  // the next dashboard mount surfaces the new chartOverlayPrefs slot.
  invalidateUserDashboardWidgets(user.id);

  annotate({
    action: { name: "dashboard.chartOverlayPrefs.update" },
    meta: {
      chart_key: parsed.data.chartKey,
      // Track which toggles ended up on so we can audit drift later.
      flags_on: Object.entries(parsed.data.prefs)
        .filter(([, v]) => v)
        .map(([k]) => k)
        .join(","),
    },
  });

  return apiSuccess({ saved: true });
});
