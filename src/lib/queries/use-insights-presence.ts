"use client";

import { useQuery } from "@tanstack/react-query";

import { useRecordViewer } from "@/hooks/use-record-surface";
import { apiGet } from "@/lib/api/api-fetch";
import { queryKeys } from "@/lib/query-keys";
import type { HrvMeasure } from "@/lib/measurements/hrv-measure";
import type { ScoreDetailId } from "@/lib/insights/score-detail/types";
import {
  recordRuleAdmits,
  type RecordRouteRule,
  type RecordViewer,
} from "@/lib/sharing/record-page-surfaces";
import { ENTIRE_RECORD } from "@/lib/sharing/scope";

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
    | "symptoms"
    | "customMetrics"
    | "seizures"
    | "visits"
    | "visitQuestions"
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
 * The guard `GET /api/insights/presence` resolves the caller with: a read
 * over the whole record. `sharing-surface-guard.test.ts` reads the route and
 * fails when its call stops matching this rule.
 */
export const PRESENCE_RULE: RecordRouteRule = {
  guard: "record",
  level: "read",
  scope: ENTIRE_RECORD,
};

/**
 * Whether the record on screen may read `GET /api/insights/presence`.
 *
 * Asked only where the route admits the viewer: a refusal inside a shared
 * record is `sharing.access.denied`, which the shell takes as the grant-loss
 * signal and answers by leaving the record. Every grant that opens the
 * dashboard (a whole-record grant at any level) is admitted.
 */
export function canReadPresence(viewer: RecordViewer): boolean {
  return recordRuleAdmits(PRESENCE_RULE, viewer);
}

/**
 * The one reader of `/api/insights/presence`, so each cache cell has one
 * shape. `detail` adds `records` and `scores`, which only the report picker
 * and the score pages read. `fresh` asks again on every mount, whatever the
 * cache holds: no record write evicts this read, and a picker that hides a row
 * by a five-minute-old answer leaves no way to untick it. Asked only where the route admits the record on
 * screen: a refusal inside a shared record is the grant-loss signal, and the
 * shell answers it by leaving the record.
 */
export function useInsightsPresence(
  enabled: boolean,
  { detail = false, fresh = false }: { detail?: boolean; fresh?: boolean } = {},
) {
  const admitted = canReadPresence(useRecordViewer());
  return useQuery({
    queryKey: detail
      ? queryKeys.insightsPresenceDetail()
      : queryKeys.insightsPresence(),
    queryFn: () =>
      apiGet<InsightsPresence>(
        detail ? "/api/insights/presence?detail=1" : "/api/insights/presence",
      ),
    enabled: enabled && admitted,
    ...(fresh ? { refetchOnMount: "always" as const } : {}),
  });
}
