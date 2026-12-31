"use client";

import { useQuery } from "@tanstack/react-query";

import { useAuth } from "@/hooks/use-auth";
import { apiGet } from "@/lib/api/api-fetch";
import { queryKeys } from "@/lib/query-keys";

export interface DiscoveredCorrelation {
  behaviour: string;
  outcome: string;
  n: number;
  r: number;
  pValue: number;
  qValue: number;
  /** The finding alone; the card says the caution once for all of them. */
  finding: string;
  lagDays: number;
  behaviourLabel?: string;
  outcomeLabel?: string;
  patternId?: string;
  canonicalKey?: string;
  dismissed?: boolean;
}

export interface CorrelationDiscoveryResponse {
  discovered: DiscoveredCorrelation[];
  pairsTested: number;
  fdrQ: number;
  minPairs: number;
}

/**
 * The relations the discovery scan found, one read shared by every surface
 * that shows a part of them. Statistics, never gated on AI: a rejection is a
 * real failure and the caller says so.
 */
export function useCorrelationDiscovery(enabled = true) {
  const { isAuthenticated } = useAuth();
  return useQuery({
    queryKey: queryKeys.insightsCorrelations(),
    queryFn: () =>
      apiGet<CorrelationDiscoveryResponse>("/api/insights/correlations"),
    enabled: enabled && isAuthenticated,
    staleTime: 60_000,
    retry: false,
  });
}

/** The discovered pairs that involve one of `channels`. */
export function pairsOf(
  discovered: DiscoveredCorrelation[],
  channels: readonly string[],
): DiscoveredCorrelation[] {
  return discovered.filter(
    (pair) =>
      channels.includes(pair.behaviour) || channels.includes(pair.outcome),
  );
}
