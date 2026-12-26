"use client";

import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";

import { apiGet } from "@/lib/api/api-fetch";
import { queryKeys } from "@/lib/query-keys";

import { markerIndexFromList, type MarkerIndexRead } from "./marker-index";
import type { BiomarkerListResponse } from "./types";

/**
 * The account's markers for a review of lab values, so a matched value names
 * its marker and any marker can be picked. `index` is null while they load,
 * and when the read `failed`: the review then works with the names it was
 * given.
 */
export function useMarkerIndex(enabled: boolean): MarkerIndexRead {
  const { data, isError } = useQuery({
    queryKey: queryKeys.biomarkers(),
    queryFn: () => apiGet<BiomarkerListResponse>("/api/biomarkers"),
    enabled,
  });
  const index = useMemo(
    () => (data ? markerIndexFromList(data.biomarkers) : null),
    [data],
  );
  return { index, failed: isError && index === null };
}
