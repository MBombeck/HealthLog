"use client";

import { useSyncExternalStore } from "react";

import { useTranslations } from "@/lib/i18n/context";
import {
  type IsoWeekday,
  weekdayOptions,
  type WeekdayWidth,
} from "@/lib/i18n/weekdays";
import {
  isWeekStartPreference,
  resolveWeekStart,
  type WeekStartPreference,
} from "@/lib/week-start";

/**
 * Client mirror of `users.week_start` (#1809), the same pattern as the
 * date-order mirror in `date-format.ts`: `fetchMe` writes the stored choice
 * into localStorage, so every calendar and week grid can read it through
 * `useSyncExternalStore` without a QueryClient in the tree.
 */
const STORAGE_KEY = "healthlog:week-start";
const CHANGE_EVENT = "healthlog:week-start-change";

function readStoredWeekStart(): WeekStartPreference {
  if (typeof window === "undefined") return "AUTO";
  try {
    const stored = window.localStorage?.getItem(STORAGE_KEY);
    return isWeekStartPreference(stored) ? stored : "AUTO";
  } catch {
    return "AUTO";
  }
}

/** Persist the mirror and notify same-tab subscribers. */
export function storeWeekStart(value: WeekStartPreference): void {
  if (typeof window === "undefined") return;
  try {
    if (window.localStorage?.getItem(STORAGE_KEY) === value) return;
    window.localStorage?.setItem(STORAGE_KEY, value);
  } catch {
    return;
  }
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

function subscribe(onChange: () => void): () => void {
  window.addEventListener(CHANGE_EVENT, onChange);
  window.addEventListener("storage", onChange);
  window.addEventListener("languagechange", onChange);
  return () => {
    window.removeEventListener(CHANGE_EVENT, onChange);
    window.removeEventListener("storage", onChange);
    window.removeEventListener("languagechange", onChange);
  };
}

function browserWeekStart(): IsoWeekday {
  return resolveWeekStart(
    readStoredWeekStart(),
    navigator.languages ?? [navigator.language],
  );
}

/** The stored choice, for the setting itself. AUTO on the server. */
export function useWeekStartPreference(): WeekStartPreference {
  return useSyncExternalStore(subscribe, readStoredWeekStart, () => "AUTO");
}

/**
 * The first day of the week for every client surface: calendars, heatmaps,
 * date pickers, weekday pickers and the week buckets charts fold. A pinned
 * choice wins; AUTO follows the browser's first language tag that names a
 * region (en-US Sunday, en-GB Monday), Monday when none does. The server
 * render draws Monday, and the grid moves once on hydration where the choice
 * or the region says otherwise.
 */
export function useWeekStart(): IsoWeekday {
  return useSyncExternalStore(subscribe, browserWeekStart, () => 1);
}

function bucketWeekStart(): IsoWeekday {
  return resolveWeekStart(readStoredWeekStart());
}

/**
 * The first day of the weeks a chart folds values into: the same day the
 * server's weekly numbers use (`/api/auth/me` `weekStartDay`), so a week
 * bucket drawn in the browser and one read from the server agree. A pinned
 * choice wins; AUTO keeps ISO weeks (Monday), whatever the browser region.
 */
export function useWeekBucketStart(): IsoWeekday {
  return useSyncExternalStore(subscribe, bucketWeekStart, () => 1);
}

/** The two `/api/auth/me` fields of #1809, as the client holds them. */
export interface WeekStartFields {
  /** The stored choice; "AUTO" against a stale payload without it. */
  weekStart: WeekStartPreference;
  /** ISO weekday (1 = Monday) the server's weekly numbers start on. */
  weekStartDay: IsoWeekday;
}

/**
 * Read the `/me` choice, coerced against a stale payload, and (when `apply`)
 * mirror it into localStorage, so every calendar resolves it without the
 * query cache.
 */
export function adoptWeekStart(raw: unknown, apply: boolean): WeekStartFields {
  const weekStart = isWeekStartPreference(raw) ? raw : "AUTO";
  if (apply) storeWeekStart(weekStart);
  return { weekStart, weekStartDay: resolveWeekStart(weekStart) };
}

/** The seven weekdays as picker options, from the reader's first day. */
export function useWeekdayOptions(width: WeekdayWidth) {
  const { locale } = useTranslations();
  return weekdayOptions(locale, width, useWeekStart());
}
