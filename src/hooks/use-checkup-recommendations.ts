"use client";

/**
 * The recommended check-ups of the record on screen, and the two choices about
 * them: whose recommendations to list, and which ones are put away. Both are
 * stored with the check-ups list (`module-list-layout`), and the server
 * resolves the list from them.
 */
import { useCallback } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { apiGet } from "@/lib/api/api-fetch";
import type {
  CheckupRecommendation,
  CheckupRecommendations,
} from "@/lib/checkups/recommendations";
import { useTranslations } from "@/lib/i18n/context";
import { runSetModuleListPrefs } from "@/lib/module-list-prefs";
import { queryKeys } from "@/lib/query-keys";
import type {
  ModuleListLayout,
  RecommendationCountryChoice,
} from "@/lib/settings/module-list-layout";

export function useCheckupRecommendations(enabled = true) {
  return useQuery({
    queryKey: queryKeys.checkupRecommendations(),
    queryFn: () =>
      apiGet<CheckupRecommendations>(
        "/api/measurement-reminders/recommendations",
      ),
    enabled,
    // It follows from the profile, the smoking answers and the vaccination
    // log, which are all edited on other pages.
    staleTime: 0,
  });
}

/** The answer with one recommendation moved between the two lists. */
export function moveRecommendation(
  data: CheckupRecommendations,
  id: string,
  hide: boolean,
): CheckupRecommendations {
  const is = (item: CheckupRecommendation) => item.id === id;
  const moved = [...data.items, ...data.hidden].filter(is);
  const items = data.items.filter((item) => !is(item));
  const hidden = data.hidden.filter((item) => !is(item));
  return hide
    ? { ...data, items, hidden: [...hidden, ...moved] }
    : { ...data, items: [...items, ...moved], hidden };
}

export function useRecommendationChoices(): {
  setCountry: (country: RecommendationCountryChoice) => Promise<void>;
  setHidden: (id: string, hide: boolean) => Promise<void>;
} {
  const queryClient = useQueryClient();
  const { t } = useTranslations();

  const write = useCallback(
    async (patch: Parameters<typeof runSetModuleListPrefs>[0]["patch"]) => {
      await runSetModuleListPrefs({ list: "vorsorge", patch, queryClient, t });
      await queryClient.invalidateQueries({
        queryKey: queryKeys.checkupRecommendations(),
      });
    },
    [queryClient, t],
  );

  const setCountry = useCallback(
    (recommendationCountry: RecommendationCountryChoice) =>
      write({ recommendationCountry }),
    [write],
  );

  const setHidden = useCallback(
    async (id: string, hide: boolean) => {
      const key = queryKeys.checkupRecommendations();
      await queryClient.cancelQueries({ queryKey: key });
      queryClient.setQueryData<CheckupRecommendations>(
        key,
        (data) => data && moveRecommendation(data, id, hide),
      );
      // The stored ids, not only the ones that apply today, or a write would
      // drop the rest.
      const layout = await queryClient.ensureQueryData({
        queryKey: queryKeys.moduleListLayout(),
        queryFn: () =>
          apiGet<ModuleListLayout>("/api/settings/module-list-layout"),
      });
      const others = layout.lists.vorsorge.hiddenRecommendations.filter(
        (stored) => stored !== id,
      );
      await write({ hiddenRecommendations: hide ? [...others, id] : others });
    },
    [queryClient, write],
  );

  return { setCountry, setHidden };
}
