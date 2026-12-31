"use client";

/**
 * The slots the intake form may offer, read from the server's dose ledger
 * for the local day of the chosen time in the form's zone and the six hours on either side of it: a dose just after midnight answers the evening before.
 * The ledger is
 * the same read model the server's slot check is built from, so a slot shown
 * here is one the write accepts; the form computes no cadence of its own.
 *
 * The read is keyed by the day, so moving the time within a day reuses it
 * and moving it to another day reads that day. Until the day's answer is in,
 * no slot is offered (`loading`); when the read fails, none is either
 * (`error`), and the dose records as an extra one.
 */

import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";

import { apiGet } from "@/lib/api/api-fetch";
import { queryKeys } from "@/lib/query-keys";
import { userDayKey } from "@/lib/tz/format";
import { localDayWindow } from "@/lib/tz/local-day";

import {
  markFixedSlots,
  openSlotsOf,
  slotsForTake,
  takeWindow,
  type DayLedger,
  type DaySlot,
} from "./slot-attribution";

export type DaySlotsStatus = "loading" | "error" | "ready";

const NO_SLOTS: DaySlot[] = [];

/** The ledger of the local day `at` lies in, and that day. */
function useDayLedger(
  medicationId: string | undefined,
  at: string,
  timeZone: string,
) {
  const instant = new Date(at);
  const dayKey = Number.isNaN(instant.getTime())
    ? null
    : userDayKey(instant, timeZone);
  const window = useMemo(
    () => (dayKey ? localDayWindow(dayKey, timeZone) : null),
    [dayKey, timeZone],
  );
  const query = useQuery({
    queryKey: queryKeys.medicationDoseHistoryDay(
      medicationId ?? "",
      dayKey ?? "",
      timeZone,
    ),
    enabled: Boolean(medicationId && window),
    queryFn: async () => {
      if (!medicationId || !window) return { rows: [] };
      const { from, to } = takeWindow(window);
      const search = new URLSearchParams({
        from: from.toISOString(),
        to: to.toISOString(),
        // A dose may be logged for a slot from before the medication was added,
        // or for one of an earlier day that is still open.
        earlierSlots: "true",
      });
      return apiGet<DayLedger>(
        `/api/medications/${medicationId}/dose-history?${search.toString()}`,
      );
    },
    staleTime: 15_000,
  });
  return { window, query };
}

export function useIntakeDaySlots({
  medicationId,
  takenAt,
  timeZone,
  chosenAt,
  schedules,
}: {
  medicationId: string | undefined;
  /** The medication's plans, to tell fixed days from the last dose. */
  schedules?: Parameters<typeof markFixedSlots>[1];
  /** The chosen time as an instant (ISO). */
  takenAt: string;
  /** The zone the open form holds, the one the time was typed in. */
  timeZone: string;
  /** The instant of the dose the form was opened from, on whatever day. */
  chosenAt?: string;
}): {
  status: DaySlotsStatus;
  slots: DaySlot[];
  /** That dose, as the ledger has it while it is open. */
  chosen: DaySlot | null;
} {
  const { window, query } = useDayLedger(medicationId, takenAt, timeZone);
  // The same read when both lie on one day.
  const own = useDayLedger(
    chosenAt ? medicationId : undefined,
    chosenAt ?? "",
    timeZone,
  );

  const slots = useMemo(
    () =>
      query.data && window
        ? markFixedSlots(
            slotsForTake(
              openSlotsOf(query.data, window, takenAt),
              window,
              takenAt,
            ),
            schedules ?? [],
          )
        : NO_SLOTS,
    [query.data, window, takenAt, schedules],
  );
  const chosen = useMemo(() => {
    if (!chosenAt) return null;
    const instant = new Date(chosenAt);
    const slot =
      own.query.data &&
      own.window &&
      openSlotsOf(own.query.data, own.window).find(
        (open) => open.instant.getTime() === instant.getTime(),
      );
    // Not among the open doses, or not read: it is the one the person tapped
    // all the same, never another. The server says when it is answered.
    return slot || { slotHm: "", instant };
  }, [chosenAt, own.query.data, own.window]);

  const none = { slots: NO_SLOTS, chosen: null };
  if (!medicationId || !window) return { status: "ready", ...none };
  if (query.isError) return { status: "error", slots: NO_SLOTS, chosen };
  if (!query.data || (own.window && own.query.isLoading)) {
    return { status: "loading", ...none };
  }
  return { status: "ready", slots, chosen };
}
