"use client";

import { useSyncExternalStore } from "react";

import {
  useDateFormatPreference,
  useTimeFormatPreference,
  useTranslations,
} from "@/lib/i18n/context";
import { makeFormatters } from "@/lib/format-locale";
import { detectBrowserTimezone, isValidTimezone } from "@/lib/tz/format";
import {
  clocksDiffer,
  instantFromField,
  zoneLabel,
} from "@/lib/tz/instant-field";

/** Look at the clock often enough that the note's minute is the current one. */
function subscribeClock(onChange: () => void): () => void {
  const timer = setInterval(onChange, 10_000);
  return () => clearInterval(timer);
}
const currentMinute = () => Math.floor(Date.now() / 60_000);

/**
 * The zone a field is written in and its present time, when this device's
 * clock differs from it now or at the time `fieldText` names; null otherwise,
 * on the server, while hydrating, and on a device whose own zone is unknown.
 */
export function useZoneNote(
  fieldText: string,
  timeZone: string,
): string | null {
  const { locale } = useTranslations();
  const timeFormat = useTimeFormatPreference();
  const dateFormat = useDateFormatPreference();
  const minute = useSyncExternalStore<number | null>(
    subscribeClock,
    currentMinute,
    () => null,
  );
  const device = detectBrowserTimezone();
  if (minute === null || !isValidTimezone(device)) return null;
  const now = new Date(minute * 60_000);
  const chosen = instantFromField(fieldText, timeZone);
  const instants = chosen ? [now, new Date(chosen)] : [now];
  if (!clocksDiffer(device, timeZone, instants)) return null;
  const fmt = makeFormatters(locale, timeZone, timeFormat, dateFormat);
  return `${zoneLabel(timeZone, now)}, ${fmt.time(now)}`;
}
