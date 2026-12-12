"use client";

import { useQuery } from "@tanstack/react-query";

import { apiGet } from "@/lib/api/api-fetch";
import { queryKeys } from "@/lib/query-keys";
import type { HrvMeasure } from "@/lib/measurements/hrv-measure";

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
  /** An enabled checkup reminder or a planned visit within 14 days. */
  hasPreventiveCare: boolean;
  /** Whether each record section holds an entry (the report picker's floor). */
  records: Record<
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
    | "cycle",
    boolean
  >;
  /** The account's HRV measure, resolved on the server; null without HRV. */
  hrvMeasure: HrvMeasure | null;
}

/** The one reader of `/api/insights/presence`, so the cache cell has one shape. */
export function useInsightsPresence(enabled: boolean) {
  return useQuery({
    queryKey: queryKeys.insightsPresence(),
    queryFn: () => apiGet<InsightsPresence>("/api/insights/presence"),
    enabled,
  });
}
