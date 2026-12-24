/**
 * The guided home blood pressure week: which readings count, and what the
 * week says about them. Pure; `read.ts` loads the rows.
 *
 * The protocol is the home monitoring schedule of the ESH position paper
 * (`CITATIONS.ESH_2021_HBPM`; Parati et al., J Hypertens 2021;39:1742,
 * Box 15): "Seven-day monitoring (not fewer than 3 days)", "Duplicate morning
 * and evening measurements", "After a 5 min sitting rest and 1 min between
 * measurements". Day 1 not counting is this app's rule: the paper calls the
 * need for it a "matter of debate", so no text may credit the paper with it.
 *
 * The rules, in the order they are applied:
 *
 *  1. A window is the morning (04:00 to 11:59) or the evening (18:00 to
 *     03:59) of `bp-time-of-day.ts`, on the clock of the reading's own zone
 *     when it has one, else of the week's. A day starts at 04:00, so a
 *     reading at 01:00 is the evening before. Midday readings are not here.
 *  2. A reading is a systolic row with the nearest diastolic row of the same
 *     source within five minutes; a diastolic row is used once.
 *  3. A reading of a wrist, band or ring device never counts (`cuffless`).
 *  4. One source a day, the pick every blood-pressure series uses
 *     (`bloodPressureDaySourceSql`); a reading of another is `duplicate`.
 *  5. Day 1 never counts (`day_one`).
 *  6. The first reading that has another 45 seconds to 10 minutes after it
 *     makes the pair, and those two count. Typed-in readings have no minimum.
 *     Between the two: `too_close`; after them: `extra`; before them, or left
 *     without a second: `outside_pair`.
 *
 * The first reason that applies is the one given. The means average the
 * stored values and round once. Nothing here compares, grades or advises.
 */
import {
  BP_DAY_START_HOUR,
  BP_PART_HOURS,
  bpPartOfDayForHour,
} from "@/lib/analytics/bp-time-of-day";
import { CITATIONS } from "@/lib/medical-citations";
import { mean } from "@/lib/stats/central";
import { daysBetweenDateKeys, shiftDateKey } from "@/lib/tz/format";
import { readingZone } from "@/lib/tz/reading-zone";
import { wallClockInTz, zonedWallClockToUtc } from "@/lib/tz/wall-clock";

export const BP_WEEK_SLOTS = ["morning", "evening"] as const;
export type BpWeekSlot = (typeof BP_WEEK_SLOTS)[number];

export const BP_WEEK_STATUSES = ["active", "completed", "cancelled"] as const;
export type BpWeekStatus = (typeof BP_WEEK_STATUSES)[number];

export const BP_WEEK_SLOT_STATES = [
  "upcoming",
  "open",
  "one",
  "complete",
  "missed",
] as const;
export type BpWeekSlotState = (typeof BP_WEEK_SLOT_STATES)[number];

/** Why a reading does not count, first match first. */
export const BP_WEEK_REASONS = [
  "cuffless",
  "duplicate",
  "day_one",
  "too_close",
  "extra",
  "outside_pair",
] as const;
export type BpWeekReason = (typeof BP_WEEK_REASONS)[number];

export const BP_WEEK_DAYS = 7;
/** Six counting days of two pairs. */
export const BP_WEEK_PLANNED_READINGS = (BP_WEEK_DAYS - 1) * 4;
/** Three counting days, the fewest the paper accepts. */
export const BP_WEEK_MIN_READINGS = 12;
export const BP_WEEK_MIN_PART_READINGS = 6;
/** Readings served per window; the counting pair is always among them. */
export const BP_WEEK_MAX_READINGS_PER_SLOT = 20;

/** One minute with room for a clock that is a little off. */
const PAIR_MIN_MS = 45_000;
const PAIR_MAX_MS = 10 * 60_000;
/** When the second reading is asked for: the paper's one minute. */
const SECOND_READING_AFTER_MS = 60_000;
/** How far a diastolic row may lie from its systolic one. */
const ROW_PAIR_MS = 5 * 60_000;

/** Device types without a cuff, as `deviceTypeEnum` spells them. */
export const CUFFLESS_DEVICE_TYPES = ["watch", "band", "ring"] as const;
const TYPED_IN_SOURCES: ReadonlySet<string> = new Set([
  "MANUAL",
  "TELEGRAM",
  "MCP",
]);

/** The paper's home threshold, shown beside the mean and compared by nobody. */
export const BP_WEEK_REFERENCE = {
  systolic: 135,
  diastolic: 85,
  citationId: CITATIONS.ESH_2021_HBPM.id,
} as const;

/** The stored week. */
export interface BpHomeWeekFacts {
  id: string;
  /** `YYYY-MM-DD` in `timeZone`. */
  startDay: string;
  plannedDays: number;
  timeZone: string;
  morningHour: number;
  eveningHour: number;
  reminders: boolean;
  cancelledAt: Date | null;
}

/** One stored blood-pressure row with the source its UTC day uses. */
export interface BpWeekRow {
  id: string;
  type: "BLOOD_PRESSURE_SYS" | "BLOOD_PRESSURE_DIA";
  value: number;
  measuredAt: Date;
  source: string;
  deviceType: string | null;
  recordingMethod: string | null;
  timeZone: string | null;
  /** The ladder's source for the row's day, or null when it picked none. */
  daySource: string | null;
}

export interface BpWeekReading {
  /** The systolic row's id. */
  measurementId: string;
  at: string;
  systolic: number;
  diastolic: number;
  pulse?: number;
  counted: boolean;
  /** Absent on a counting reading, and on one still waiting for its second. */
  reason?: BpWeekReason;
}

export interface BpWeekSlotView {
  state: BpWeekSlotState;
  readings: BpWeekReading[];
}

export interface BpWeekMean {
  count: number;
  systolic?: number;
  diastolic?: number;
}

export interface BpHomeWeekSummary {
  overall: BpWeekMean;
  morning: BpWeekMean;
  evening: BpWeekMean;
  pulse?: number;
  minReadings: number;
  minPartReadings: number;
  reference?: { systolic: number; diastolic: number; citationId: string };
}

export interface BpHomeWeekView {
  id: string;
  status: BpWeekStatus;
  plannedDays: number;
  startDay: string;
  endDay: string;
  dayIndexToday?: number;
  timeZone: string;
  morningHour: number;
  eveningHour: number;
  reminders: boolean;
  days: Array<{
    day: string;
    dayIndex: number;
    morning: BpWeekSlotView;
    evening: BpWeekSlotView;
  }>;
  progress: { countedReadings: number; plannedReadings: number };
  summary: BpHomeWeekSummary;
  nextStep?: {
    kind: "second_reading";
    slot: BpWeekSlot;
    after: string;
    until: string;
  };
}

/** The day a wall clock belongs to, with days that start at 04:00. */
export function bpWeekDayKey(at: Date, zone: string): string {
  const wall = wallClockInTz(at, zone);
  const pad = (n: number) => String(n).padStart(2, "0");
  const key = `${wall.year}-${pad(wall.month)}-${pad(wall.day)}`;
  return wall.hour < BP_DAY_START_HOUR ? shiftDateKey(key, -1) : key;
}

/** The instant a day's clock reads `hour` in `zone`. */
export function instantAt(dayKey: string, hour: number, zone: string): Date {
  const [year, month, day] = dayKey.split("-").map(Number);
  return zonedWallClockToUtc({ year, month, day, hour, minute: 0 }, zone);
}

/** `[start, end)` of one window, on the clock of `zone`. */
function slotWindow(dayKey: string, slot: BpWeekSlot, zone: string) {
  const { startHour, endHour } = BP_PART_HOURS[slot];
  const endDay = endHour <= startHour ? shiftDateKey(dayKey, 1) : dayKey;
  return {
    start: instantAt(dayKey, startHour, zone).getTime(),
    end: instantAt(endDay, endHour, zone).getTime(),
  };
}

/** `[start, end)` of the whole week: 04:00 of day 1 to 04:00 after day 7. */
export function bpWeekBounds(
  week: Pick<BpHomeWeekFacts, "startDay" | "plannedDays" | "timeZone">,
): { start: Date; end: Date } {
  return {
    start: instantAt(week.startDay, BP_DAY_START_HOUR, week.timeZone),
    end: instantAt(
      shiftDateKey(week.startDay, week.plannedDays),
      BP_DAY_START_HOUR,
      week.timeZone,
    ),
  };
}

export function bpWeekEndDay(
  week: Pick<BpHomeWeekFacts, "startDay" | "plannedDays">,
): string {
  return shiftDateKey(week.startDay, week.plannedDays - 1);
}

interface Reading {
  id: string;
  at: number;
  zone: string;
  systolic: number;
  diastolic: number;
  pulse: number | null;
  cuffless: boolean;
  otherSource: boolean;
  typedIn: boolean;
}

function isCuffless(deviceType: string | null): boolean {
  return (CUFFLESS_DEVICE_TYPES as readonly string[]).includes(
    deviceType?.toLowerCase() ?? "",
  );
}

/**
 * The readings behind the rows. Pairs are given out nearest first, so two
 * measurements a minute apart never swap their diastolic values, and a cuff's
 * row never meets a watch's that came through the same source.
 */
function readingsOf(
  rows: readonly BpWeekRow[],
  pulseBySystolicId: ReadonlyMap<string, number>,
  weekZone: string,
): Reading[] {
  const party = (row: BpWeekRow) =>
    `${row.source}|${isCuffless(row.deviceType)}`;
  const diastolic = new Map<string, BpWeekRow[]>();
  for (const row of rows) {
    if (row.type !== "BLOOD_PRESSURE_DIA") continue;
    const list = diastolic.get(party(row)) ?? [];
    list.push(row);
    diastolic.set(party(row), list);
  }
  const candidates = rows
    .filter((row) => row.type === "BLOOD_PRESSURE_SYS")
    .flatMap((sys) =>
      (diastolic.get(party(sys)) ?? []).map((dia) => ({
        sys,
        dia,
        apart: Math.abs(dia.measuredAt.getTime() - sys.measuredAt.getTime()),
      })),
    )
    .filter((c) => c.apart <= ROW_PAIR_MS)
    .sort(
      (a, b) =>
        a.apart - b.apart ||
        a.sys.measuredAt.getTime() - b.sys.measuredAt.getTime() ||
        a.dia.measuredAt.getTime() - b.dia.measuredAt.getTime() ||
        a.sys.id.localeCompare(b.sys.id),
    );
  const used = new Set<string>();
  const readings: Reading[] = [];
  for (const { sys, dia } of candidates) {
    if (used.has(sys.id) || used.has(dia.id)) continue;
    used.add(sys.id).add(dia.id);
    readings.push({
      id: sys.id,
      at: sys.measuredAt.getTime(),
      zone: readingZone(sys.timeZone, weekZone),
      systolic: sys.value,
      diastolic: dia.value,
      pulse: pulseBySystolicId.get(sys.id) ?? null,
      cuffless: isCuffless(sys.deviceType),
      otherSource: sys.source !== sys.daySource,
      typedIn:
        TYPED_IN_SOURCES.has(sys.source) || sys.recordingMethod === "MANUAL",
    });
  }
  return readings.sort((a, b) => a.at - b.at || a.id.localeCompare(b.id));
}

/** The first reading with a second one at a fitting distance, and that one. */
function findPair(readings: readonly Reading[]): [Reading, Reading] | null {
  for (const [i, first] of readings.entries()) {
    const second = readings.slice(i + 1).find((next) => {
      const apart = next.at - first.at;
      const least = first.typedIn || next.typedIn ? 0 : PAIR_MIN_MS;
      return apart >= least && apart <= PAIR_MAX_MS;
    });
    if (second) return [first, second];
  }
  return null;
}

interface ResolvedSlot {
  view: BpWeekSlotView;
  counted: Reading[];
  waiting: { after: string; until: string } | null;
}

function resolveSlot(args: {
  readings: readonly Reading[];
  day: string;
  slot: BpWeekSlot;
  dayOne: boolean;
  weekZone: string;
  now: number;
}): ResolvedSlot {
  const { readings, day, slot, dayOne, weekZone, now } = args;
  const eligible = readings.filter((r) => !r.cuffless && !r.otherSource);
  const pair = findPair(eligible);
  // A reading waits by the clock it was taken on: for a traveller the
  // window ends where they are, not at home.
  const until = (r: Reading) =>
    Math.min(r.at + PAIR_MAX_MS, slotWindow(day, slot, r.zone).end);
  const waiting = pair ? null : (eligible.find((r) => now < until(r)) ?? null);

  const reasonOf = (r: Reading): BpWeekReason | null => {
    if (r.cuffless) return "cuffless";
    if (r.otherSource) return "duplicate";
    if (dayOne) return "day_one";
    if (pair) {
      if (r === pair[0] || r === pair[1]) return null;
      if (r.at > pair[1].at) return "extra";
      return r.at < pair[0].at ? "outside_pair" : "too_close";
    }
    if (waiting && r === waiting) return null;
    return waiting && r.at >= waiting.at ? "too_close" : "outside_pair";
  };

  const window = slotWindow(day, slot, weekZone);
  const state: BpWeekSlotState = pair
    ? "complete"
    : waiting
      ? "one"
      : now >= window.end
        ? "missed"
        : now < window.start
          ? "upcoming"
          : "open";

  const keep = new Set<Reading>([
    ...(pair ?? []),
    ...(waiting ? [waiting] : []),
  ]);
  for (const r of readings) {
    if (keep.size >= BP_WEEK_MAX_READINGS_PER_SLOT) break;
    keep.add(r);
  }
  return {
    view: {
      state,
      readings: readings
        .filter((r) => keep.has(r))
        .map((r) => {
          const reason = reasonOf(r);
          return {
            measurementId: r.id,
            at: new Date(r.at).toISOString(),
            systolic: Math.round(r.systolic),
            diastolic: Math.round(r.diastolic),
            ...(r.pulse === null ? {} : { pulse: Math.round(r.pulse) }),
            counted: reason === null && pair !== null,
            ...(reason === null ? {} : { reason }),
          };
        }),
    },
    counted: pair && !dayOne ? [...pair] : [],
    waiting: waiting && {
      after: new Date(waiting.at + SECOND_READING_AFTER_MS).toISOString(),
      until: new Date(until(waiting)).toISOString(),
    },
  };
}

function meanOf(readings: readonly Reading[], enough: boolean): BpWeekMean {
  return {
    count: readings.length,
    ...(enough
      ? {
          systolic: Math.round(mean(readings.map((r) => r.systolic))!),
          diastolic: Math.round(mean(readings.map((r) => r.diastolic))!),
        }
      : {}),
  };
}

function summarise(
  counted: Record<BpWeekSlot, Reading[]>,
  referenceApplies: boolean,
): BpHomeWeekSummary {
  const enough = (slot: BpWeekSlot) =>
    counted[slot].length >= BP_WEEK_MIN_PART_READINGS;
  const all = [...counted.morning, ...counted.evening];
  const overallShown = enough("morning") && enough("evening");
  const pulses = all.flatMap((r) => (r.pulse === null ? [] : [r.pulse]));
  return {
    overall: meanOf(all, overallShown),
    morning: meanOf(counted.morning, enough("morning")),
    evening: meanOf(counted.evening, enough("evening")),
    ...(overallShown && pulses.length >= BP_WEEK_MIN_READINGS
      ? { pulse: Math.round(mean(pulses)!) }
      : {}),
    minReadings: BP_WEEK_MIN_READINGS,
    minPartReadings: BP_WEEK_MIN_PART_READINGS,
    ...(overallShown && referenceApplies
      ? { reference: { ...BP_WEEK_REFERENCE } }
      : {}),
  };
}

/**
 * The week as every surface shows it. A cancelled week is read as of its
 * cancellation: the rows after it and the time since are left out.
 */
export function computeBpHomeWeek(input: {
  week: BpHomeWeekFacts;
  rows: readonly BpWeekRow[];
  pulseBySystolicId: ReadonlyMap<string, number>;
  now: Date;
  /** Whether the paper's threshold holds for this person in this week. */
  referenceApplies: boolean;
}): BpHomeWeekView {
  const { week, pulseBySystolicId, referenceApplies } = input;
  const cancelled = week.cancelledAt;
  const now = (cancelled ?? input.now).getTime();
  const rows = cancelled
    ? input.rows.filter((row) => row.measuredAt.getTime() <= now)
    : input.rows;

  const bySlot = new Map<string, Reading[]>();
  for (const reading of readingsOf(rows, pulseBySystolicId, week.timeZone)) {
    const at = new Date(reading.at);
    const part = bpPartOfDayForHour(wallClockInTz(at, reading.zone).hour);
    if (part === "midday") continue;
    const key = `${bpWeekDayKey(at, reading.zone)}|${part}`;
    const list = bySlot.get(key);
    if (list) list.push(reading);
    else bySlot.set(key, [reading]);
  }

  const counted: Record<BpWeekSlot, Reading[]> = { morning: [], evening: [] };
  let nextStep: BpHomeWeekView["nextStep"];
  const days = Array.from({ length: week.plannedDays }, (_, i) => {
    const day = shiftDateKey(week.startDay, i);
    const slotView = (slot: BpWeekSlot) => {
      const resolved = resolveSlot({
        readings: bySlot.get(`${day}|${slot}`) ?? [],
        day,
        slot,
        dayOne: i === 0,
        weekZone: week.timeZone,
        now,
      });
      counted[slot].push(...resolved.counted);
      if (resolved.waiting && !cancelled) {
        nextStep = { kind: "second_reading", slot, ...resolved.waiting };
      }
      return resolved.view;
    };
    return {
      day,
      dayIndex: i + 1,
      morning: slotView("morning"),
      evening: slotView("evening"),
    };
  });

  const bounds = bpWeekBounds(week);
  const status: BpWeekStatus = cancelled
    ? "cancelled"
    : now >= bounds.end.getTime() ||
        days[days.length - 1].evening.state === "complete"
      ? "completed"
      : "active";
  const dayIndex =
    daysBetweenDateKeys(
      week.startDay,
      bpWeekDayKey(new Date(now), week.timeZone),
    ) + 1;

  return {
    id: week.id,
    status,
    plannedDays: week.plannedDays,
    startDay: week.startDay,
    endDay: bpWeekEndDay(week),
    ...(status === "active" && dayIndex >= 1 && dayIndex <= week.plannedDays
      ? { dayIndexToday: dayIndex }
      : {}),
    timeZone: week.timeZone,
    morningHour: week.morningHour,
    eveningHour: week.eveningHour,
    reminders: week.reminders,
    days,
    progress: {
      countedReadings: counted.morning.length + counted.evening.length,
      plannedReadings: BP_WEEK_PLANNED_READINGS,
    },
    summary: summarise(counted, referenceApplies),
    ...(status === "active" && nextStep ? { nextStep } : {}),
  };
}
