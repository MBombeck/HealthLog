"use client";

import { useQuery } from "@tanstack/react-query";

import { apiGet } from "@/lib/api/api-fetch";
import { queryKeys } from "@/lib/query-keys";
import type { HrvMeasure } from "@/lib/measurements/hrv-measure";
import type { ScoreDetailId } from "@/lib/insights/score-detail/types";
import type { AccountAccessEntry } from "@/lib/sharing/account-access-view";

/**
 * What the record on screen has data for (`GET /api/insights/presence`): the
 * reading count per measurement type and a flag per non-measurement surface.
 * The server decides; the tab strip and the overview's Trends row read this
 * one answer, so a surface never shows where the strip shows no pill.
 */
export interface InsightsPresence {
  metrics: Record<string, { count: number }>;
  hasMood: boolean;
  hasMedication: boolean;
  hasWorkouts: boolean;
  hasEcgRecordings: boolean;
  /** A device (WHOOP, Oura, Polar) wrote a recovery score; HealthLog's own readiness does not count. */
  hasDeviceRecovery: boolean;
  /** An enabled checkup reminder or a planned visit within 14 days. */
  hasPreventiveCare: boolean;
  /** Only with `detail`: whether each record section holds an entry (the report picker's floor). */
  records?: Record<
    | "labs"
    | "imaging"
    | "medications"
    | "allergies"
    | "illness"
    | "seizures"
    | "visits"
    | "surgeries"
    | "immunizations"
    | "familyHistory"
    | "cycle"
    | "mood",
    boolean
  >;
  /** Only with `detail`: whether each HealthLog score has ever had a value (its page's floor). */
  scores?: Record<ScoreDetailId, boolean>;
  /** The account's HRV measure, resolved on the server; null without HRV. */
  hrvMeasure: HrvMeasure | null;
}

/**
 * Whether `/api/insights/presence` answers inside the record on screen: one's
 * own record, or a shared one under a MANAGE grant over the whole record. The
 * route declares `requireRecordAuth("manage", "record")`, and any narrower
 * grant gets `sharing.access.denied`, which the shell reads as a lost grant
 * and leaves the record on (`SharedRecordGrantLossBridge`). A surface that a
 * narrower grant can open (the dashboard) asks this before it asks the route.
 */
export function presenceAnswersIn(
  active: Pick<AccountAccessEntry, "level" | "sections"> | null | undefined,
): boolean {
  return (
    active == null || (active.level === "manage" && active.sections === null)
  );
}

/**
 * The one reader of `/api/insights/presence`, so each cache cell has one
 * shape. `detail` adds `records` and `scores`, which only the report picker
 * and the score pages read.
 */
export function useInsightsPresence(
  enabled: boolean,
  { detail = false }: { detail?: boolean } = {},
) {
  return useQuery({
    queryKey: detail
      ? queryKeys.insightsPresenceDetail()
      : queryKeys.insightsPresence(),
    queryFn: () =>
      apiGet<InsightsPresence>(
        detail ? "/api/insights/presence?detail=1" : "/api/insights/presence",
      ),
    enabled,
  });
}
