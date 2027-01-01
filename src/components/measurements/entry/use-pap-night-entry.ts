"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";

import { useRecordCapabilities } from "@/hooks/use-record-capabilities";
import { apiGet } from "@/lib/api/api-fetch";
import { useFormatters, useTranslations } from "@/lib/i18n/context";
import { VALUE_RANGES } from "@/lib/measurements/value-ranges";
import { queryKeys } from "@/lib/query-keys";
import {
  papSeedText,
  readPapNight,
  storedPapNight,
  type PapFieldProblem,
  type PapNightDraft,
  type PapNightRow,
  type PapType,
  type StoredPapNight,
} from "@/lib/sleep/pap-night-entry";
import { PAP_SOURCE_ORDER } from "@/lib/sleep/pap-night-resolve";
import { PAP_TYPES } from "@/lib/sleep/pap-nights";
import { isCalendarDateKey } from "@/lib/tz/date-only";
import { todayFieldValue } from "@/lib/tz/instant-field";
import { localDayWindow } from "@/lib/tz/local-day";
import { READING_ZONE_SLACK_MS } from "@/lib/tz/reading-zone";

import type { Measurement } from "../list/list-model";
import { MEASUREMENT_TYPES } from "../measurement-form-types";

type StoredRow = Measurement & { timeZone?: string | null };

/** The four figures around the local day `date`, from every source. */
async function readNightRows(date: string, timeZone: string) {
  const { dayStart, dayEnd } = localDayWindow(date, timeZone);
  const window = new URLSearchParams({
    // A row filed in another zone can lie outside the profile's day.
    from: new Date(dayStart.getTime() - READING_ZONE_SLACK_MS).toISOString(),
    to: new Date(dayEnd.getTime() + READING_ZONE_SLACK_MS).toISOString(),
  });
  const answers = await Promise.all(
    PAP_TYPES.map((type) =>
      apiGet<{ measurements: StoredRow[] }>(
        `/api/measurements?type=${type}&${window}`,
      ),
    ),
  );
  return answers.flatMap((answer) => answer.measurements);
}

/**
 * The add form's sleep apnea night: its date, what is stored for it, and the
 * four fields. A field shows the stored value until it is typed in, so
 * another date shows that night and keeps what was typed.
 *
 * `draft` lives in the form, which has to know whether anything was typed
 * before it can say which type it shows.
 */
export function usePapNightEntry({
  active,
  draft,
  setDraft,
  defaultDate,
  timeZone: ownZone,
  mayReplace,
}: {
  /** One of the four types is chosen; nothing is read otherwise. */
  active: boolean;
  draft: PapNightDraft;
  setDraft: (next: PapNightDraft) => void;
  defaultDate?: string;
  /** The caller's own zone; a shared record brings its own. */
  timeZone: string;
  /** The caller may change a value that is already on the record. */
  mayReplace: boolean;
}) {
  const { t, locale } = useTranslations();
  const fmt = useFormatters();
  const { inSharedRecord } = useRecordCapabilities();
  // The server names a night in the zone of the record, which in somebody
  // else's need not be the caller's. This read answers with it; asked here
  // and not through `useBpTimeOfDay`, which would leave its page's chunk.
  const recordZone = useQuery({
    queryKey: queryKeys.bpTimeOfDay(1),
    queryFn: () =>
      apiGet<{ timeZone: string }>(
        "/api/measurements/blood-pressure/time-of-day?days=1",
      ),
    enabled: active && inSharedRecord,
  });
  const timeZone = inSharedRecord ? recordZone.data?.timeZone : ownZone;
  const today = timeZone ? todayFieldValue(timeZone) : "";
  // A night belongs to the day the person woke up: last night is today's.
  const [picked, setPicked] = useState<string | null>(null);
  const date =
    picked ??
    (isCalendarDateKey(defaultDate ?? "") && defaultDate! <= today
      ? defaultDate!
      : today);
  const [problems, setProblems] = useState<
    Partial<Record<PapType, PapFieldProblem>>
  >({});
  const dateReads = isCalendarDateKey(date) && date <= today;

  const query = useQuery({
    queryKey: queryKeys.measurementsPapNight(date, timeZone ?? ""),
    queryFn: () => readNightRows(date, timeZone!),
    enabled: active && dateReads,
    // What is replaced has to be what is stored now.
    staleTime: 0,
    refetchOnWindowFocus: false,
  });
  // The order belongs to the person: in another record the default stands in.
  const order = useQuery({
    queryKey: queryKeys.sourcePriority(),
    queryFn: () =>
      apiGet<{ metricPriority: { sleepApnea: string[] } }>(
        "/api/auth/me/source-priority",
      ),
    enabled: active && !inSharedRecord,
    retry: false,
  });
  const stored = {
    rows: query.data ?? [],
    sourceOrder: order.data?.metricPriority.sleepApnea ?? PAP_SOURCE_ORDER,
  };
  const night: StoredPapNight = timeZone
    ? storedPapNight(stored, date, timeZone)
    : {};

  function problemText(type: PapType): string | null {
    const problem = problems[type];
    if (!problem) return null;
    if (problem === "duration") return t("measurements.durationInvalid");
    if (problem === "tooLong") return t("measurements.durationTooLong");
    if (problem === "number") return t("measurements.invalidValue");
    const { min, max } = VALUE_RANGES[type]!;
    return t("measurements.valueOutOfRange", {
      min: fmt.number(min),
      max: fmt.number(max),
      unit: papUnit(type, t),
    });
  }

  const fields = PAP_TYPES.map((type) => {
    const stored = night[type];
    const seed = papSeedText(type, stored?.value, locale);
    const locked = !mayReplace && stored?.source === "MANUAL";
    return {
      type,
      stored,
      seed,
      /** Typed in on the record already, and not this caller's to change. */
      locked,
      text: locked ? seed : (draft[type] ?? seed),
      error: problemText(type),
    };
  });

  /**
   * The rows to save, or the sentence for the form when there is nothing to
   * send. A field that does not read says so itself and holds the save.
   */
  function read(): { rows: PapNightRow[]; error: string | null } {
    if (!dateReads || !timeZone) {
      return { rows: [], error: t("measurements.invalidTimestamp") };
    }
    const open = Object.fromEntries(
      fields.flatMap((f) => (f.locked ? [] : [[f.type, f.text]])),
    ) as PapNightDraft;
    const result = readPapNight({
      draft: open,
      stored,
      date,
      timeZone,
      locale,
    });
    setProblems(result.problems);
    if (Object.keys(result.problems).length > 0) {
      return { rows: [], error: null };
    }
    if (result.meets) {
      const night = { date: fmt.date(result.meets) };
      return { rows: [], error: t("measurements.papMeetsNight", night) };
    }
    return result.rows.length > 0
      ? { rows: result.rows, error: null }
      : { rows: [], error: t("measurements.papNothingNew") };
  }

  return {
    date,
    /** Typed values move with the date; a cleared field opens anew. */
    setDate(next: string) {
      setPicked(next);
      setDraft(
        Object.fromEntries(
          Object.entries(draft).filter(([, text]) => text.trim() !== ""),
        ),
      );
    },
    today,
    /** The zone the date is a day of; undefined while it is being read. */
    timeZone,
    fields,
    /** The read the form cannot do without that failed, for its retry. */
    failed: [recordZone, query].find((read) => read.isError) ?? null,
    /** The night is not known yet, so a save could replace unseen values. */
    waiting:
      active &&
      (!timeZone ||
        (dateReads && (query.isFetching || !query.data)) ||
        order.isLoading),
    setText(type: PapType, text: string) {
      setDraft({ ...draft, [type]: text });
      setProblems({ ...problems, [type]: undefined });
    },
    read,
    reset() {
      setDraft({});
      setProblems({});
      setPicked(null);
    },
  };
}

export type PapNightEntry = ReturnType<typeof usePapNightEntry>;

/** The unit a field asks in, from the form's type table. */
export function papUnit(type: PapType, t: (key: string) => string): string {
  const info = MEASUREMENT_TYPES.find((mt) => mt.value === type)!;
  return "unitKey" in info ? t(info.unitKey) : info.unit;
}
