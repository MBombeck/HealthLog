"use client";

import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";

import { apiGet } from "@/lib/api/api-fetch";
import type { MarkerIndex } from "@/lib/labs/marker-name-match";
import { queryKeys } from "@/lib/query-keys";

import { markerIndexFromList } from "./marker-index";
import type { BiomarkerListResponse } from "./types";

/**
 * The account's markers for a review of lab values, so a matched value names
 * its marker and any marker can be picked. Null while they load, and when the
 * read failed: the review then works with the names it was given.
 */
export function useMarkerIndex(enabled: boolean): MarkerIndex | null {
  const { data } = useQuery({
    queryKey: queryKeys.biomarkers(),
    queryFn: () => apiGet<BiomarkerListResponse>("/api/biomarkers"),
    enabled,
  });
  return useMemo(
    () => (data ? markerIndexFromList(data.biomarkers) : null),
    [data],
  );
}
