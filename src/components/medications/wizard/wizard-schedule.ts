/**
 * One schedule between its stored row, the wizard's draft and the request:
 * `hydrateScheduleDraft` opens a stored schedule as a draft,
 * `encodeScheduleDraft` turns a draft into the entry the API takes. Pure;
 * split from `./wizard-payload.ts`.
 *
 * A draft opened from a stored schedule keeps that schedule's entry. Encoding
 * starts from it and replaces only what the person changed, so a field the
 * wizard has no control for (the label, the reminder window, a cyclic phase,
 * a wider intake window) comes back as it was.
 */
import { encodeCadence } from "@/components/medications/scheduling/cadence-picker";
import { isExplicitRange } from "@/components/medications/scheduling/dose-window";
import {
  inferCadenceFromLegacy,
  legacyPairFromCadence,
} from "@/components/medications/scheduling/legacy-bridge";
import {
  type CadenceKind,
  type CadenceSubControls,
  type CadenceValue,
  DEFAULT_SUB_CONTROLS,
} from "@/components/medications/scheduling/types";
import {
  type ScheduleInput,
  withoutEmpty,
} from "@/lib/medications/schedule-input";
import { parseUnitsPerDoseInput } from "@/lib/medications/units-per-dose";

import type { ScheduleDraft } from "./wizard-payload";
import { TIME_RE } from "./wizard-step-gate";

/** One `schedules` entry of the request; `id` names the row it came from. */
export type ScheduleEntry = ScheduleInput & { id?: string };

/** A stored schedule as the wizard opens it; `null` reads as absent. */
export type ScheduleSeed = {
  [K in keyof ScheduleInput]: ScheduleInput[K] | null;
} & { id?: string; windowStart: string; windowEnd: string };

/** What a draft was opened from, and what it showed then. */
export interface StoredDraft {
  entry: ScheduleInput;
  mode: ScheduleDraft["mode"];
  cadence: CadenceValue;
  times: string[];
}

const same = (a: unknown, b: unknown) =>
  JSON.stringify(a) === JSON.stringify(b);

export function sortTimes(times: string[]): string[] {
  return [...times]
    .filter((t) => TIME_RE.test(t))
    .sort((a, b) => a.localeCompare(b));
}

function deriveWindow(sortedTimes: string[]): [string, string] {
  if (sortedTimes.length === 0) return ["08:00", "09:00"];
  const start = sortedTimes[0];
  if (sortedTimes.length === 1) return [start, addOneHour(start)];
  return [start, sortedTimes[sortedTimes.length - 1]];
}

function addOneHour(hhmm: string): string {
  const m = TIME_RE.exec(hhmm);
  if (!m) return hhmm;
  const next = (Number(m[1]) + 1) % 24;
  return `${String(next).padStart(2, "0")}:${m[2]}`;
}

/** The fields that say when a dose falls due. */
type PlanFields = Pick<
  ScheduleInput,
  | "rrule"
  | "rollingIntervalDays"
  | "daysOfWeek"
  | "intervalWeeks"
  | "scheduleType"
  | "cyclicOnWeeks"
  | "cyclicOffWeeks"
>;

function planOf(entry: ScheduleInput): PlanFields {
  return {
    rrule: entry.rrule,
    rollingIntervalDays: entry.rollingIntervalDays,
    daysOfWeek: entry.daysOfWeek,
    intervalWeeks: entry.intervalWeeks,
    scheduleType: entry.scheduleType,
    cyclicOnWeeks: entry.cyclicOnWeeks,
    cyclicOffWeeks: entry.cyclicOffWeeks,
  };
}

/**
 * The plan a draft stands for. An as-needed slot (#219) carries no cadence;
 * the schedule validator refuses one there. A cyclic schedule whose rhythm changes stays cyclic: the wizard shows no
 * cyclic control, so nobody took the phase off.
 */
function planFromDraft(draft: ScheduleDraft): PlanFields {
  if (draft.mode === "asNeeded") return { scheduleType: "PRN" };
  const { rrule, rollingIntervalDays } = draft.cadence;
  const legacy = legacyPairFromCadence(draft.cadence, draft.subControls);
  const stored = draft.stored?.entry;
  return {
    ...(rrule !== null
      ? { rrule }
      : rollingIntervalDays !== null && { rollingIntervalDays }),
    ...(legacy.daysOfWeek.length > 0 && { daysOfWeek: legacy.daysOfWeek }),
    intervalWeeks: legacy.intervalWeeks,
    ...(stored?.scheduleType === "CYCLIC" && {
      scheduleType: stored.scheduleType,
      cyclicOnWeeks: stored.cyclicOnWeeks,
      cyclicOffWeeks: stored.cyclicOffWeeks,
    }),
  };
}

/**
 * Encode a single `ScheduleDraft` into the request-body schedule entry.
 * `oneShotMedication` suppresses recurrence on every schedule; the route
 * enforces the one-schedule-per-one-shot invariant on top.
 */
export function encodeScheduleDraft(
  draft: ScheduleDraft,
  oneShotMedication: boolean,
): ScheduleEntry {
  const isOneShot = oneShotMedication || draft.mode === "oneShot";
  const stored = draft.stored;
  const times = sortTimes(
    isOneShot ? draft.timesOfDay.slice(0, 1) : draft.timesOfDay,
  );
  const timesKept =
    stored !== undefined && same(times, sortTimes(stored.times));
  // A one-shot carries no cadence at all, whatever its row says.
  const planKept =
    stored !== undefined &&
    draft.mode === stored.mode &&
    same(draft.cadence, stored.cadence);
  const plan = isOneShot
    ? {}
    : planKept
      ? planOf(stored.entry)
      : planFromDraft(draft);
  const [windowStart, windowEnd] = timesKept
    ? [stored.entry.windowStart, stored.entry.windowEnd]
    : deriveWindow(times);

  // Only the explicit windows that still name a live dose time and actually
  // differ from the default band; none leaves the column on the derivation.
  const windows = draft.doseWindows ?? [];
  const live = new Set(times);
  const explicit = windows.filter(
    (w) => live.has(w.timeOfDay) && isExplicitRange(w),
  );
  const windowsKept =
    timesKept && same(windows, stored.entry.doseWindows ?? []);

  // Empty dose and units leave the schedule on the medication's own values.
  return {
    ...withoutEmpty({
      ...plan,
      windowStart,
      windowEnd,
      timesOfDay: timesKept ? stored.times : times,
      label: stored?.entry.label,
      reminderGraceMinutes: stored?.entry.reminderGraceMinutes,
      dose: draft.dose?.trim() || null,
      unitsPerDose: parseUnitsPerDoseInput(draft.unitsPerDose ?? ""),
      doseWindows: windowsKept
        ? stored.entry.doseWindows
        : explicit.length > 0
          ? explicit
          : null,
    }),
    ...(draft.id && { id: draft.id }),
  };
}

export function hydrateScheduleDraft(
  { id, ...schedule }: ScheduleSeed,
  oneShot: boolean,
): ScheduleDraft {
  const { value: cadence, subControls } = deriveCadenceFromSchedule(
    schedule,
    oneShot,
  );
  const times =
    schedule.timesOfDay && schedule.timesOfDay.length > 0
      ? [...schedule.timesOfDay]
      : schedule.windowStart
        ? [schedule.windowStart]
        : ["08:00"];
  // #219: a PRN schedule round-trips as an as-needed draft; every other type
  // hydrates as recurring (one-shot is driven by the medication flag).
  const isPrn = !oneShot && schedule.scheduleType === "PRN";
  const mode = oneShot ? "oneShot" : isPrn ? "asNeeded" : "recurring";
  const draft: ScheduleDraft = {
    mode,
    cadence,
    subControls,
    timesOfDay: times,
    stored: { entry: withoutEmpty(schedule), mode, cadence, times },
  };
  if (id) draft.id = id;
  if (schedule.dose?.trim()) draft.dose = schedule.dose;
  if (schedule.unitsPerDose && schedule.unitsPerDose > 0) {
    draft.unitsPerDose = String(schedule.unitsPerDose);
  }
  if (schedule.doseWindows && schedule.doseWindows.length > 0) {
    draft.doseWindows = schedule.doseWindows;
  }
  return draft;
}

function deriveCadenceFromSchedule(
  schedule: ScheduleSeed,
  oneShot: boolean,
): { value: CadenceValue; subControls: CadenceSubControls } {
  if (oneShot) {
    const sub = { ...DEFAULT_SUB_CONTROLS };
    return { value: encodeCadence("oneShot", sub), subControls: sub };
  }
  if (typeof schedule.rollingIntervalDays === "number") {
    const sub: CadenceSubControls = {
      ...DEFAULT_SUB_CONTROLS,
      rollingDays: schedule.rollingIntervalDays,
    };
    return { value: encodeCadence("rolling", sub), subControls: sub };
  }
  if (schedule.rrule) {
    const { rrule } = schedule;
    const subControls = subControlsFromRrule(rrule);
    const value = encodeCadence(kindFromRrule(rrule), subControls);
    // The stored rule is carried as it is; a rule the picker would not write
    // back with the same meaning is one it cannot show.
    return {
      value: {
        ...value,
        rrule,
        kind: same(rruleParts(value.rrule ?? ""), rruleParts(rrule))
          ? value.kind
          : "custom",
      },
      subControls,
    };
  }
  // Legacy fallback: infer from daysOfWeek + intervalWeeks.
  return inferCadenceFromLegacy({
    daysOfWeek: schedule.daysOfWeek ?? [],
    intervalWeeks: schedule.intervalWeeks ?? 1,
  });
}

/** A rule's parts in one order, without the interval every rule implies. */
function rruleParts(rrule: string): string[] {
  return rrule
    .split(";")
    .filter((part) => part !== "INTERVAL=1")
    .map((part) =>
      part.startsWith("BYDAY=")
        ? `BYDAY=${part.slice(6).split(",").sort().join(",")}`
        : part,
    )
    .sort();
}

/** The `INTERVAL` of a rule; 1 when it names none. */
export function rruleInterval(rrule: string): number {
  return Number(/INTERVAL=(\d{1,3})/.exec(rrule)?.[1] ?? 1);
}

/** The nearest picker kind for a rule. */
function kindFromRrule(rrule: string): CadenceKind {
  const every = rruleInterval(rrule) > 1;
  if (rrule.includes("FREQ=WEEKLY")) return every ? "everyNWeeks" : "weekdays";
  if (rrule.includes("FREQ=MONTHLY")) return every ? "everyNMonths" : "monthly";
  if (rrule.includes("FREQ=YEARLY")) return "yearly";
  return "daily";
}

function subControlsFromRrule(rrule: string): CadenceSubControls {
  const sub: CadenceSubControls = { ...DEFAULT_SUB_CONTROLS };
  const byday = /BYDAY=([A-Z,]+)/.exec(rrule);
  if (byday) {
    const tokens = byday[1]
      .split(",")
      .filter((t) => ["MO", "TU", "WE", "TH", "FR", "SA", "SU"].includes(t));
    if (tokens.length > 0) {
      sub.weekdays = tokens as CadenceSubControls["weekdays"];
    }
  }
  const interval = /INTERVAL=(\d{1,3})/.exec(rrule);
  if (interval) {
    const n = Number(interval[1]);
    if (rrule.includes("FREQ=WEEKLY")) sub.intervalWeeks = n;
    else if (rrule.includes("FREQ=MONTHLY")) sub.intervalMonths = n;
  }
  const bymonthday = /BYMONTHDAY=(-?\d{1,2})/.exec(rrule);
  if (bymonthday) {
    const n = Number(bymonthday[1]);
    if (n >= 1 && n <= 31) sub.dayOfMonth = n;
  }
  const bymonth = /BYMONTH=(\d{1,2})/.exec(rrule);
  if (bymonth && bymonthday) {
    const month = Number(bymonth[1]);
    const day = Number(bymonthday[1]);
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      sub.yearlyDate = `${new Date().getUTCFullYear()}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
    }
  }
  return sub;
}
