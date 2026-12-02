"use client";

import { apiGet } from "@/lib/api/api-fetch";
import { queryKeys } from "@/lib/query-keys";
import type { InjectionSiteKey } from "@/lib/medications/injection-sites";

/**
 * The stored deny-list, read fresh. A failed read throws: the Settings editor
 * writes the whole list back on every toggle, so a read that answered `[]`
 * for an error let one click replace every exclusion the account had.
 */
export async function fetchGlobalExcludedInjectionSites(): Promise<
  InjectionSiteKey[]
> {
  const data = await apiGet<{
    globalExcludedInjectionSites?: InjectionSiteKey[];
  }>("/api/auth/me/injection-site-prefs");
  return data?.globalExcludedInjectionSites ?? [];
}

/** The Settings editor's query of the list. */
export const injectionSitePrefsQuery = {
  queryKey: queryKeys.injectionSitePrefs(),
  queryFn: fetchGlobalExcludedInjectionSites,
  staleTime: 5 * 60 * 1000,
};
