"use client";

import { useSyncExternalStore } from "react";

import { type IsoWeekday, weekStartForTags } from "@/lib/i18n/weekdays";

function subscribe(onChange: () => void): () => void {
  window.addEventListener("languagechange", onChange);
  return () => window.removeEventListener("languagechange", onChange);
}

function browserWeekStart(): IsoWeekday {
  return weekStartForTags(navigator.languages ?? [navigator.language]);
}

/**
 * The first day of the week for calendars and week grids: from the
 * browser's first language tag that names a region (en-US Sunday, en-GB
 * Monday), Monday when none does. The server render, which cannot see the
 * browser, draws Monday, and the grid moves once on hydration where the
 * region says otherwise. Display only; stored weeks stay ISO.
 */
export function useWeekStart(): IsoWeekday {
  return useSyncExternalStore(subscribe, browserWeekStart, () => 1);
}
