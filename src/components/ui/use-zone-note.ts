"use client";

import { useSyncExternalStore } from "react";

import { useDisplayTimezone, useFormatters } from "@/lib/i18n/context";
import { detectBrowserTimezone } from "@/lib/tz/format";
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
 * The profile's zone and its present time, when this device's clock differs
 * from it now or at the time `fieldText` names; null otherwise, on the server
 * and while hydrating.
 */
export function useZoneNote(fieldText: string): string | null {
  const timeZone = useDisplayTimezone();
  const fmt = useFormatters();
  const minute = useSyncExternalStore<number | null>(
    subscribeClock,
    currentMinute,
    () => null,
  );
  if (minute === null) return null;
  const now = new Date(minute * 60_000);
  const chosen = instantFromField(fieldText, timeZone);
  const instants = chosen ? [now, new Date(chosen)] : [now];
  return clocksDiffer(detectBrowserTimezone(), timeZone, instants)
    ? `${zoneLabel(timeZone, now)}, ${fmt.time(now)}`
    : null;
}
