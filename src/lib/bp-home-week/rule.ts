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
 * A reading a clinic recorded is not one of the week's: `read.ts` leaves it
 * out, since the protocol and its threshold are for readings taken at home.
 *
 * The rules, in the order they are applied:
 *
 *  1. A window is the morning (04:00 to 11:59) or the evening (18:00 to
 *     03:59) of `bp-time-of-day.ts`, on the clock of the reading's own zone
 *     when it has one, else of the zone the profile was set to when it was
 *     taken: the week's, until a change it notes (`zone-history.ts`). A day
 *     starts at 04:00, so a reading at 01:00 is the evening before. Midday
 *     readings are not here.
 *     What is due now (a window's state, today, the end) follows the clock
 *     the person lives by today: the profile's, which a journey moves.
 *  2. A reading is a systolic row with the nearest diastolic row of the same
 *     source within five minutes; a diastolic row is used once.
 *  3. A reading of a watch, band or ring never counts (`cuffless`), unless it
 *     was typed in: then the device is what it was typed on. Any other device
 *     (`unknown`, `other`, none) is taken for a cuff.
 *  4. One source a window: the best on the account's source order that has a
 *     pair there, else the best whose reading still waits for its second,
 *     else the best with a reading. A reading of another is `duplicate`. Not
 *     the one source a day of the series: a cuff synced in the morning and
 *     readings typed in the evening are both the week's.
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
const CUFFLESS_DEVICE_TYPES: ReadonlySet<string> = new Set([
  "watch",
  "band",
  "ring",
]);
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

/** The profile moved to another zone while the week was planned or running. */
export interface BpWeekZoneChange {
  at: Date;
  timeZone: string;
}

/** The stored week. */
export interface BpHomeWeekFacts {
  id: string;
  /** `YYYY-MM-DD` in `timeZone`. */
  startDay: string;
  plannedDays: number;
  timeZone: string;
  /** Oldest first. */
  zoneChanges: readonly BpWeekZoneChange[];
  morningHour: number;
  eveningHour: number;
  reminders: boolean;
  cancelledAt: Date | null;
}

/** One stored blood-pressure row. */
export interface BpWeekRow {
  id: string;
  type: "BLOOD_PRESSURE_SYS" | "BLOOD_PRESSURE_DIA";
  value: number;
  measuredAt: Date;
  source: string;
  /** The source's place on the account's blood-pressure order, 0 for best. */
  sourceRank: number;
  deviceType: string | null;
  recordingMethod: string | null;
  timeZone: string | null;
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

/**
 * Day 1 of a week started `now`. Today is the day whose windows are running,
 * so a start at 01:00 begins with the evening it falls in, like every reading
 * taken then.
 */
export function bpWeekStartDay(
  startDay: "today" | "tomorrow",
  now: Date,
  zone: string,
): string {
  const today = bpWeekDayKey(now, zone);
  return startDay === "today" ? today : shiftDateKey(today, 1);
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

/** The zone the profile was set to at `at`, as the week knows it. */
function zoneAt(week: BpHomeWeekFacts, at: Date): string {
  const last = week.zoneChanges.findLast((change) => change.at <= at);
  return last?.timeZone ?? week.timeZone;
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
  source: string;
  sourceRank: number;
  cuffless: boolean;
  typedIn: boolean;
}

function isTypedIn(row: BpWeekRow): boolean {
  return TYPED_IN_SOURCES.has(row.source) || row.recordingMethod === "MANUAL";
}

function isCuffless(row: BpWeekRow): boolean {
  return (
    !isTypedIn(row) &&
    CUFFLESS_DEVICE_TYPES.has(row.deviceType?.toLowerCase() ?? "")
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
  week: BpHomeWeekFacts,
): Reading[] {
  const party = (row: BpWeekRow) => `${row.source}|${isCuffless(row)}`;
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
      zone: readingZone(sys.timeZone, zoneAt(week, sys.measuredAt)),
      systolic: sys.value,
      diastolic: dia.value,
      pulse: pulseBySystolicId.get(sys.id) ?? null,
      source: sys.source,
      sourceRank: sys.sourceRank,
      cuffless: isCuffless(sys),
      typedIn: isTypedIn(sys),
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

/** The readings of the one source a window is read from (rule 4). */
function oneSource(
  readings: readonly Reading[],
  waits: (r: Reading) => boolean,
): Reading[] {
  const bySource = new Map<string, Reading[]>();
  for (const r of readings) {
    bySource.set(r.source, [...(bySource.get(r.source) ?? []), r]);
  }
  const ranked = [...bySource.values()].sort(
    ([a], [b]) => a.sourceRank - b.sourceRank || (a.source < b.source ? -1 : 1),
  );
  return (
    ranked.find((own) => findPair(own)) ??
    ranked.find((own) => own.some(waits)) ??
    ranked[0] ??
    []
  );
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
  clockZone: string;
  now: number;
}): ResolvedSlot {
  const { readings, day, slot, dayOne, clockZone, now } = args;
  // A reading waits by the clock it was taken on: for a traveller the
  // window ends where they are, not at home.
  const until = (r: Reading) =>
    Math.min(r.at + PAIR_MAX_MS, slotWindow(day, slot, r.zone).end);
  const waits = (r: Reading) => now < until(r);
  const eligible = oneSource(
    readings.filter((r) => !r.cuffless),
    waits,
  );
  const pair = findPair(eligible);
  const waiting = pair ? null : (eligible.find(waits) ?? null);

  const reasonOf = (r: Reading): BpWeekReason | null => {
    if (r.cuffless) return "cuffless";
    if (r.source !== eligible[0].source) return "duplicate";
    if (dayOne) return "day_one";
    if (pair) {
      if (r === pair[0] || r === pair[1]) return null;
      if (r.at > pair[1].at) return "extra";
      return r.at < pair[0].at ? "outside_pair" : "too_close";
    }
    if (waiting && r === waiting) return null;
    return waiting && r.at >= waiting.at ? "too_close" : "outside_pair";
  };

  const window = slotWindow(day, slot, clockZone);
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
  /** The zone the profile is set to now; `week.timeZone` is where it began. */
  profileZone: string;
  /** Whether the paper's threshold holds for this person in this week. */
  referenceApplies: boolean;
  /**
   * Whether another week was started after this one. That needed this one to
   * be over, so it stays over, also when a reading of its last evening is
   * deleted afterwards.
   */
  newerBegun: boolean;
}): BpHomeWeekView {
  const { week, pulseBySystolicId, referenceApplies, newerBegun } = input;
  const cancelled = week.cancelledAt;
  const now = (cancelled ?? input.now).getTime();
  // A cancelled week stands still, so a later journey does not move it.
  const clockZone = cancelled ? week.timeZone : input.profileZone;
  const rows = cancelled
    ? input.rows.filter((row) => row.measuredAt.getTime() <= now)
    : input.rows;

  const bySlot = new Map<string, Reading[]>();
  for (const reading of readingsOf(rows, pulseBySystolicId, week)) {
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
        clockZone,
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

  const bounds = bpWeekBounds({ ...week, timeZone: clockZone });
  const status: BpWeekStatus = cancelled
    ? "cancelled"
    : newerBegun ||
        now >= bounds.end.getTime() ||
        days[days.length - 1].evening.state === "complete"
      ? "completed"
      : "active";
  const dayIndex =
    daysBetweenDateKeys(week.startDay, bpWeekDayKey(new Date(now), clockZone)) +
    1;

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
