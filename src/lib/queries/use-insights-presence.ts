"use client";

import { useQuery } from "@tanstack/react-query";

import { useRecordViewer } from "@/hooks/use-record-surface";
import { apiGet } from "@/lib/api/api-fetch";
import { queryKeys } from "@/lib/query-keys";
import {
  recordRuleAdmits,
  type RecordRouteRule,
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
 * The one reader of `/api/insights/presence`, so the cache cell has one shape.
 * Asked only where the route admits the record on screen: a refusal inside a
 * shared record is the grant-loss signal, and the shell answers it by leaving
 * the record.
 */
export function useInsightsPresence(enabled: boolean) {
  const admitted = recordRuleAdmits(PRESENCE_RULE, useRecordViewer());
  return useQuery({
    queryKey: queryKeys.insightsPresence(),
    queryFn: () => apiGet<InsightsPresence>("/api/insights/presence"),
    enabled: enabled && admitted,
  });
}
