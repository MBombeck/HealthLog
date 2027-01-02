/**
 * Which plan a take belongs to, where a plan counted from the last dose
 * ("every 7 days after the last one") stands beside another plan of the same
 * medication.
 *
 * Such a plan counted on from the medication's latest take, whichever plan it
 * was for: the daily evening dose moved the weekly one a week ahead every
 * evening, so the weekly dose never came again. Here every take and skip
 * belongs to one plan, and a plan is placed by its own alone:
 *
 * - On the slot of a plan it is that plan's.
 * - On no slot it is the nearest open dose's: a plan counted from the last
 *   dose has one from a day before it is due, a fixed plan one for every slot
 *   of the day around it still without an answer.
 * - Near no open dose, or recorded as an extra one, it moves no plan: which
 *   one it was meant for is unknown, and a plan moved by mistake drops a dose
 *   silently. A dose asked for once too often is seen.
 *
 * A medication that never had such a pair has no plans here, and every reader
 * counts from the latest take as before. Pure: no database access.
 */
import {
  nextOccurrenceAfter,
  occurrencesBetween,
  type CanonicalSchedule,
  type RecurrenceContext,
} from "@/lib/medications/scheduling/recurrence";
import {
  clockAt,
  minutesOf,
  plannedDosesOf,
} from "@/lib/medications/scheduling/planned-doses";
import { type RollingPlans } from "@/lib/medications/scheduling/rolling-plan-takes";
import {
  anchorAtChange,
  anchorPastSkips,
  ofItsDay,
  startOf,
  type RollingSkip,
} from "@/lib/medications/scheduling/rolling-anchor";
import {
  isExtra,
  isOnOwnTime,
  rowsBefore,
  type History,
} from "@/lib/medications/scheduling/rows-before-change";
import {
  segmentRangeIntoEras,
  type ScheduleEra,
  type ScheduleRevisionLike,
} from "@/lib/medications/scheduling/schedule-eras";

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

/** What the rule reads of a recorded dose. */
export interface PlanRow {
  scheduledFor: Date;
  takenAt: Date | null;
  skipped: boolean;
  autoMissed?: boolean;
  /** `USER_PIN` on the row's own time is an extra dose. */
  attributionSource?: string;
  /** When a skip was decided. */
  updatedAt?: Date;
  /** Read from Apple Health, where a dose recorded here can come again. */
  externalId?: string | null;
  /** `IMPORT` for a row from a file. */
  source?: string;
}

/** One plan through its edits: the weekly one stays itself at a new time. */
interface Line {
  plan: CanonicalSchedule;
  ids: string[];
  takes: Date[];
  /** The row of the last take. */
  lastTake?: PlanRow;
  /** The skips since the last take. */
  skips: RollingSkip[];
  /** Every dose skipped. */
  skipped: Date[];
  /** Every answer of this plan, oldest first. */
  rows: PlanRow[];
  /** The planned time of the dose last answered, whenever that was. */
  answered?: number;
  /** Where the plan stands without a take of its own; null: at the course. */
  start: Date | null;
  /** Where a change of its rhythm put the plan, and its skips by then. */
  moved?: { anchor: Date | null; skips: number };
  /** The day it is asked about; undefined: now ({@link asDecidedBy}). */
  asOf?: Date;
  /** The open dose, until the next answer; undefined: not worked out yet. */
  due?: number | null;
}

const isRolling = (s: { rollingIntervalDays?: number | null }) =>
  Boolean(s.rollingIntervalDays && s.rollingIntervalDays > 0);
const timeOf = (s: CanonicalSchedule) => s.timesOfDay[0] ?? s.windowStart;

/** Whether a plan counted from the last dose stands, or stood, beside another. */
export function mixesRollingPlans(medication: {
  schedules: readonly { rollingIntervalDays?: number | null }[];
  scheduleRevisions?: readonly Pick<
    ScheduleRevisionLike,
    "payload" | "supersededByRevisionId"
  >[];
}): boolean {
  const past = (medication.scheduleRevisions ?? []).filter(
    (r) => !r.supersededByRevisionId,
  );
  return [medication.schedules, ...past.map((r) => r.payload)].some(
    (plans) =>
      Array.isArray(plans) &&
      plans.length > 1 &&
      plans.some((p) => p && isRolling(p)),
  );
}

/**
 * The plans counted from the last dose, each with its own takes and the
 * position the next dose is counted from; undefined for a medication that
 * never had one beside another plan.
 *
 * `until` leaves out later takes from the grid, not from the position. `asOf`
 * gives the position on that day: see {@link asDecidedBy}.
 */
export function rollingPlansOf(input: {
  schedules: readonly CanonicalSchedule[];
  revisions?: readonly ScheduleRevisionLike[];
  ctx: RecurrenceContext;
  rows: readonly PlanRow[];
  until?: Date;
  asOf?: Date;
}): RollingPlans | undefined {
  const { schedules, revisions = [], ctx, until, asOf } = input;
  if (
    ctx.medication.oneShot ||
    !mixesRollingPlans({ schedules, scheduleRevisions: revisions })
  ) {
    return undefined;
  }
  const changes = revisions
    .filter((r) => !r.supersededByRevisionId)
    .map((r) => r.validUntil);
  const answers = input.rows
    .filter((r) => (r.skipped ? !r.autoMissed : r.takenAt))
    .map((row) => ({ row, at: decidedAt(row, changes) }))
    .sort((a, b) => a.at - b.at);
  const marks = [
    ...answers.flatMap((a) => [a.at, a.row.scheduledFor.getTime()]),
    ...revisions.flatMap((r) => [
      r.validFrom.getTime(),
      r.validUntil.getTime(),
    ]),
    ctx.medication.createdAt.getTime(),
  ].sort((a, b) => a - b);
  const eras = segmentRangeIntoEras(
    {
      from: new Date(marks[0]! - DAY_MS),
      to: new Date(marks[marks.length - 1]! + DAY_MS),
    },
    [...revisions],
    [...schedules],
    { oneShot: false },
  );

  const minutes = new Set(
    answers.map(({ row }) => minuteOf(row.scheduledFor.getTime())),
  );
  const rowCtx = { ...ctx, ...timesOfDayOf(answers, ctx.timeZone) };
  const doses = plannedDosesOf(eras);
  const fixedOf = eras.map((era) => fixedSlots(era, ctx, minutes));
  const all: Line[] = [];
  let lines: Line[] = [];
  let next = 0;
  // Decided before a change for a dose after it that the plans before do not
  // have: entered later, it is for the plans from the change on.
  let held: PlanRow[] = [];
  for (const [index, era] of eras.entries()) {
    const opening = (plan: CanonicalSchedule) =>
      index === 0
        ? { takes: [], skips: [], start: null }
        : openingOf(
            plan,
            era.from,
            rowsBefore(
              doses[index]!.find((dose) => dose.scheduleId === plan.id),
              answers.slice(0, next),
              all,
              { eras, doses, clockOf: rowCtx.clockOf },
              index,
            ),
            ctx,
          );
    lines = linesOf(era, lines, opening, ctx);
    for (const line of lines) if (!all.includes(line)) all.push(line);
    const fixed = fixedOf[index]!;
    const rows = held;
    held = [];
    for (; next < answers.length; next++) {
      const { row, at } = answers[next]!;
      if (!era.live && at > era.to.getTime()) break;
      rows.push(row);
    }
    for (const row of rows) {
      const slot = row.scheduledFor.getTime();
      for (const line of lines) asDecidedBy(line, row.takenAt ?? undefined);
      const wasOf = era.live
        ? undefined
        : originOfSlot(row, index, { eras, doses, clockOf: rowCtx.clockOf });
      if (
        !era.live &&
        !wasOf &&
        (slot > era.to.getTime() ||
          isMovedTo(eras[index + 1], slot) ||
          isSkippedSince(row, era)) &&
        !fixed.has(slot) &&
        !isDueToAny(lines, slot, ctx)
      ) {
        held.push(row);
        continue;
      }
      const heir = isDueToAny(lines, slot, ctx)
        ? undefined
        : heirOfSlot(row, index, { eras, doses, fixedOf, rowCtx });
      const owners = wasOf
        ? lines.filter((line) => line.plan.id === wasOf)
        : heir
          ? lines.filter((line) => line.plan.id === heir.scheduleId)
          : ownersOf(row, era, lines, fixed, rowCtx);
      for (const line of owners) {
        line.rows.push(row);
        if (row.takenAt) {
          line.takes.push(row.takenAt);
          line.lastTake = row;
          line.moved = undefined;
          line.skips = [];
        } else {
          const { scheduledFor, updatedAt = scheduledFor } = row;
          line.skips.push({ scheduledFor, updatedAt });
          line.skipped.push(scheduledFor);
        }
        line.answered = row.scheduledFor.getTime();
        line.due = undefined;
      }
    }
  }

  const out = new Map<
    string,
    { takes: Date[]; anchor: Date | null; skipped: Date[] }
  >();
  for (const line of all) {
    const plan = {
      takes: until ? line.takes.filter((t) => t <= until) : line.takes,
      anchor: anchorOf(asDecidedBy(line, asOf), ctx),
      skipped: line.skipped,
    };
    for (const id of line.ids) out.set(id, plan);
  }
  return out;
}

/**
 * When a row was decided. A skip is ordered by its dose, unless the plan was
 * changed between the skip and that dose: it was for the plan before.
 */
function decidedAt(
  { takenAt, scheduledFor, updatedAt = scheduledFor }: PlanRow,
  changes: readonly Date[],
): number {
  const isBeforeChange = changes.some(
    (c) => updatedAt < c && c <= scheduledFor,
  );
  return (takenAt ?? (isBeforeChange ? updatedAt : scheduledFor)).getTime();
}

/**
 * The plan as it stood on the day of `at`: a skip entered later counts as
 * decided by then. The 10th, skipped on the 30th along with the takes since,
 * moved the plan on to the 30th, and the take of the 12th answered a dose of
 * another plan. Without `at`, as it stands now.
 */
function asDecidedBy(line: Line, at?: Date): Line {
  const asOf =
    at && line.skips.some((skip) => skip.updatedAt > at) ? at : undefined;
  if (+(line.asOf ?? 0) !== +(asOf ?? 0)) line.due = undefined;
  line.asOf = asOf;
  return line;
}

/** The take a plan stands at, until the next one, and the skips since. */
function standingOf({ moved, takes, start, skips }: Line) {
  return moved
    ? { lastIntakeAt: moved.anchor, skips: skips.slice(moved.skips) }
    : { lastIntakeAt: takes.at(-1) ?? start, skips };
}

/** The take the next dose of a plan is counted from, past the doses skipped. */
function anchorOf(line: Line, ctx: RecurrenceContext): Date | null {
  const { lastIntakeAt, skips } = standingOf(line);
  const { lastTake, asOf } = line;
  return anchorPastSkips(
    [line.plan],
    { ...ctx, lastIntakeAt, lastTake },
    asOf
      ? skips.map((skip) =>
          skip.updatedAt > asOf ? { ...skip, updatedAt: asOf } : skip,
        )
      : skips,
  );
}

function dueOf(line: Line, ctx: RecurrenceContext): number | null {
  if (line.due === undefined) {
    const lastIntakeAt = anchorOf(line, ctx);
    const { startsOn, createdAt } = ctx.medication;
    line.due =
      nextOccurrenceAfter(line.plan, lastIntakeAt ?? startsOn ?? createdAt, {
        ...ctx,
        lastIntakeAt,
      })?.at.getTime() ?? null;
  }
  return line.due;
}

function isDueAt(line: Line, at: number, ctx: RecurrenceContext): boolean {
  const due = dueOf(line, ctx);
  return due !== null && Math.abs(due - at) <= MINUTE_MS;
}

const isDueToAny = (
  lines: readonly Line[],
  at: number,
  ctx: RecurrenceContext,
) => lines.some((line) => isDueAt(line, at, ctx));

/**
 * Where a plan stands that begins with a change. It goes on from the last dose
 * of the fixed plan it was; one it would ask for from before the change is due
 * at its first time after it. The dose of today, taken before the change, was
 * asked for again.
 */
function openingOf(
  plan: CanonicalSchedule,
  from: Date,
  rows: readonly PlanRow[],
  ctx: RecurrenceContext,
): Pick<Line, "takes" | "lastTake" | "skips" | "start"> {
  // Tomorrow's dose, taken this evening, before today's was entered: the plan
  // goes on from tomorrow's all the same.
  const reach = (row: PlanRow) =>
    row.takenAt && !row.skipped
      ? Math.max(+row.takenAt, +row.scheduledFor)
      : -Infinity;
  const furthest = Math.max(...rows.map(reach));
  const last = rows.findLastIndex(
    (row) => row.takenAt && !row.skipped && reach(row) === furthest,
  );
  const lastTake = rows[last];
  const takes = lastTake ? [lastTake.takenAt!] : [];
  const skips = rows
    .slice(last + 1)
    .filter((row) => row.skipped)
    .map(({ scheduledFor, updatedAt = scheduledFor }) =>
      ofItsDay({ scheduledFor, updatedAt }),
    );
  const opened = { takes, lastTake, skips, start: null };
  const due =
    lastTake && dueOf({ ...opened, plan, ids: [], skipped: [], rows: [] }, ctx);
  return due && due >= from.getTime()
    ? opened
    : {
        takes: [],
        skips: skips.filter((skip) => skip.scheduledFor >= from),
        start: startOf(plan, from, ctx),
      };
}

/**
 * The dose now in the plan that a slot of fixed days from before a change went
 * over to, or the open dose of a plan counted from the last one that stood on
 * fixed days in between. Recorded after the change, such a slot is that dose's, whatever
 * other plan stands there alone now; `undefined` for any other row.
 */
function heirOfSlot(
  row: PlanRow,
  index: number,
  {
    eras,
    doses,
    fixedOf,
    rowCtx,
  }: History & {
    fixedOf: readonly FixedSlots[];
    rowCtx: { clockOf: (at: number) => string };
  },
): { scheduleId: string | null } | undefined {
  const slot = row.scheduledFor.getTime();
  if (slot >= eras[index]!.from.getTime() || isExtra(row)) return undefined;
  const at = eras.findIndex((era) => slot <= era.to.getTime());
  const clock = rowCtx.clockOf(slot);
  let dose = doses[at]?.find(
    (d) =>
      d.clock === clock &&
      (d.rolling ? d.next?.rolling === false : fixedOf[at]!.has(slot)),
  );
  if (!dose) return undefined;
  for (let i = at; i < index; i++) dose = dose?.next;
  return { scheduleId: dose?.rolling ? dose.scheduleId : null };
}

/**
 * The plan counted from the last dose that a row was recorded for, where the
 * change to fixed days put it on a slot of the next plan: taken at eight, it
 * stands on 18:00. Read as the next plan's alone, the dose just taken was still
 * open in the plan before.
 */
function originOfSlot(
  row: PlanRow,
  index: number,
  { eras, doses, clockOf }: History & { clockOf: (at: number) => string },
): string | undefined {
  const slot = row.scheduledFor.getTime();
  if (isOnOwnTime(row)) return undefined;
  const at = eras.findIndex((era) => slot <= era.to.getTime());
  const isMoved = isMovedTo(eras[index + 1], slot);
  if (at <= index && !isMoved) return undefined;
  const clock = clockOf(slot);
  // By the plan in force at the slot, or one before it that put the dose there
  // and was changed again before the time came.
  for (let to = isMoved ? index + 1 : at; to > index; to--) {
    let dose = doses[to]?.find((d) => d.clock === clock);
    for (let i = to; i > index; i--) dose = dose?.previous;
    if (dose?.rolling) return dose.scheduleId;
  }
  return undefined;
}

/**
 * The plans of an era, each going on from the one it was before the edit: the
 * same rhythm and time, else the same time, else the same rhythm, else the
 * only one left on both sides. A new one starts with the era.
 */
function linesOf(
  era: ScheduleEra,
  before: readonly Line[],
  opening: (
    plan: CanonicalSchedule,
  ) => Pick<Line, "takes" | "lastTake" | "skips" | "start">,
  ctx: RecurrenceContext,
): Line[] {
  const plans = era.schedules.filter(isRolling);
  const left = new Set(before);
  const found = new Map<CanonicalSchedule, Line>();
  const sameTime = (a: CanonicalSchedule, b: CanonicalSchedule) =>
    timeOf(a) === timeOf(b);
  const sameDays = (a: CanonicalSchedule, b: CanonicalSchedule) =>
    a.rollingIntervalDays === b.rollingIntervalDays;
  for (const same of [
    (a: CanonicalSchedule, b: CanonicalSchedule) =>
      sameTime(a, b) && sameDays(a, b),
    sameTime,
    sameDays,
    () => left.size === 1 && plans.length - found.size === 1,
  ]) {
    for (const plan of plans) {
      if (found.has(plan)) continue;
      const line = [...left].find((l) => same(l.plan, plan));
      if (!line) continue;
      left.delete(line);
      if (!sameDays(line.plan, plan)) {
        const change = { at: era.from, before: line.plan, after: plan };
        const { lastIntakeAt, skips } = standingOf(line);
        const origin = { take: line.takes.at(-1) ?? null, skips: line.skips };
        line.moved = {
          anchor: anchorAtChange(
            change,
            { ...ctx, lastIntakeAt, lastTake: line.lastTake },
            skips,
            origin,
          ),
          skips: line.skips.length,
        };
      }
      line.plan = plan;
      line.ids.push(plan.id);
      line.due = undefined;
      found.set(plan, line);
    }
  }
  return plans.map(
    (plan) =>
      found.get(plan) ?? {
        plan,
        ids: [plan.id],
        skipped: [],
        rows: [],
        ...opening(plan),
      },
  );
}

/** Whether the change before an era put a dose on the slot, already past. */
const isMovedTo = (era: ScheduleEra | undefined, slot: number) =>
  era?.movedIn.some((at) => at.getTime() === slot) ?? false;

/**
 * Whether a dose was skipped after the plans of `era` were changed. Missed on
 * the 13th at 20:00 and moved to 19:00 two weeks later, it is skipped as the
 * 19:00 of the 13th: a time only the plan since the change has.
 */
const isSkippedSince = (row: PlanRow, era: ScheduleEra) =>
  !row.takenAt &&
  !isOnOwnTime(row) &&
  row.updatedAt !== undefined &&
  row.updatedAt > era.to;

interface FixedSlots {
  /** The slots within a day of an instant, ascending. */
  near: (at: number) => readonly number[];
  /** Whether a plan has a slot then, also one after the era's end. */
  has: (at: number) => boolean;
  answered: (slot: number) => boolean;
}

/**
 * The slots of an era's fixed plans around one instant. Expanded where a row
 * asks: years of a daily plan are thousands, and nearly every row says by its
 * time of day which one it is for.
 */
function fixedSlots(
  era: ScheduleEra,
  ctx: RecurrenceContext,
  minutes: ReadonlySet<number>,
): FixedSlots {
  const plans = era.schedules.filter((s) => !isRolling(s));
  const days = new Map<number, number[]>();
  /** The slots any row of a UTC day can be near to, expanded once. */
  const aroundDay = (day: number) => {
    let slots = days.get(day);
    if (!slots) {
      const from = new Date((day - 1) * DAY_MS);
      const to = new Date((day + 2) * DAY_MS);
      slots = plans
        .flatMap((s) => {
          const away = era.movedAway.get(s.id);
          return occurrencesBetween(s, from, to, ctx)
            .map((o) => o.at.getTime())
            .filter((slot) => !away?.has(slot));
        })
        .sort((x, y) => x - y);
      days.set(day, slots);
    }
    return slots;
  };
  return {
    near: (at) =>
      between(
        aroundDay(Math.floor(at / DAY_MS)),
        at - DAY_MS,
        Math.min(at + DAY_MS, era.to.getTime()),
      ).filter((slot) => slot >= era.from.getTime() || isMovedTo(era, slot)),
    has: (at) =>
      between(
        aroundDay(Math.floor(at / DAY_MS)),
        at - MINUTE_MS,
        at + MINUTE_MS,
      ).length > 0,
    answered: (slot) => minutes.has(minuteOf(slot)),
  };
}

const minuteOf = (t: number) => Math.round(t / MINUTE_MS);

/** The minutes from one "HH:mm" to the next other one, round the clock. */
function minutesFrom(from: string, to: string): number {
  return (minutesOf(to) - minutesOf(from) + 1440) % 1440;
}

/**
 * Whether more rows stand on the time of day of `at` within `days` of it. It
 * tells the plan of a slot no plan has at that time any more, because the
 * person moved to another time zone since: the daily one has such a row the
 * next day, the weekly one does not.
 */
function timesOfDayOf(answers: readonly { row: PlanRow }[], timeZone: string) {
  /** The planned times of all rows, ascending, with the time of day of each. */
  const slots = answers
    // A list from another app has the times it was taken at, none of a plan:
    // two at 08:25 read as a plan kept elsewhere, and the daily tablet then
    // answered the weekly dose. Recorded here, on its minute, it is a plan's.
    .filter(({ row }) => row.source !== "IMPORT" || !isOnOwnTime(row))
    .map(({ row }) => row.scheduledFor.getTime())
    .sort((a, b) => a - b);
  const clocks = new Map<number, string>();
  const clockOf = (t: number): string => {
    let clock = clocks.get(t);
    if (!clock) clocks.set(t, (clock = clockAt(new Date(t), timeZone)));
    return clock;
  };
  let byClock: Map<string, number[]> | null = null;
  const isOneOfMany = (at: Date, days: number): boolean => {
    byClock ??= Map.groupBy(slots, clockOf);
    const same = byClock.get(clockOf(at.getTime())) ?? [];
    const reach = days * DAY_MS;
    // Another day's: one dose can be on record twice.
    return between(same, at.getTime() - reach, at.getTime() + reach).some(
      (t) => Math.abs(t - at.getTime()) > DAY_MS / 2,
    );
  };
  /**
   * The rows within a day of `at` that show the plans of `era` were kept
   * in another time zone then: at a time none of them has, day after day. The
   * slots the present zone gives that day were nobody's.
   */
  const elsewhere = (at: number, era: ScheduleEra): string[] => {
    const ownTimes = new Set(era.schedules.flatMap((s) => [...s.timesOfDay]));
    const from = Math.max(at - DAY_MS + 1, era.from.getTime());
    const to = Math.min(at + DAY_MS - 1, era.to.getTime());
    return between(slots, from, to)
      .filter(
        (slot) =>
          !ownTimes.has(clockOf(slot)) && isOneOfMany(new Date(slot), 1.5),
      )
      .map(clockOf);
  };
  /**
   * The rolling plan of a row that now stands at a time of a fixed one: 09:00
   * in Berlin is 08:00 in London. It is as far from its plan's time as the
   * fixed plan's rows of that day are from theirs, and comes on no other day.
   */
  const movedPlan = (slot: Date, era: ScheduleEra) => {
    if (isOneOfMany(slot, 1.5)) return undefined;
    const others = elsewhere(slot.getTime(), era);
    if (others.length === 0) return undefined;
    const shifts = new Set(
      era.schedules
        .filter((s) => !isRolling(s))
        .flatMap((s) => s.timesOfDay)
        .flatMap((time) => others.map((clock) => minutesFrom(clock, time))),
    );
    const own = clockOf(slot.getTime());
    return era.schedules.find(
      (s) => isRolling(s) && shifts.has(minutesFrom(own, timeOf(s))),
    );
  };
  return { clockOf, isOneOfMany, elsewhere, movedPlan };
}

/** The plans counted from the last dose whose dose `row` answers. */
function ownersOf(
  row: PlanRow,
  era: ScheduleEra,
  lines: readonly Line[],
  fixed: FixedSlots,
  ctx: RecurrenceContext & ReturnType<typeof timesOfDayOf>,
): readonly Line[] {
  // The only plan of its time: every take is its own.
  if (era.schedules.length === 1) return lines;
  if (lines.length === 0) return [];
  const at = row.scheduledFor.getTime();
  const ownTime = isOnOwnTime(row);

  // An extra dose. On the very instant of a dose it reads as that one: a named
  // take was once stored so too. A new extra dose stands a millisecond beside
  // it (`ad-hoc-intake.ts`).
  if (isExtra(row)) {
    return lines.filter((line) => dueOf(line, ctx) === at);
  }
  const onSlot = lines.filter((line) => isDueAt(line, at, ctx));
  if (onSlot.length > 0) return onSlot;
  const allOpen = lines.filter((line) => {
    const due = dueOf(line, ctx);
    const halfway = line.plan.rollingIntervalDays! / 2;
    return due !== null && at >= due - Math.min(halfway, 1) * DAY_MS;
  });
  const clock = ctx.clockOf(at);
  const atOwnTime = lines.filter((line) => timeOf(line.plan) === clock);
  // Nearly every row: no such dose is open, and none is due at its time.
  if (allOpen.length === 0 && (ownTime || atOwnTime.length === 0)) return [];
  const moved = ctx.movedPlan(row.scheduledFor, era);
  if (moved) {
    return allOpen.filter((line) => line.plan === moved);
  }
  // Two such plans answered the same day, then a move: both doses are as far
  // from their plans' times, and 09:00 in Berlin is the 08:00 of London.
  const alike = allOpen.filter((line) =>
    lines.some(({ plan, answered }) => {
      if (plan === line.plan || answered === undefined) return false;
      const shift = minutesFrom(
        clockAt(new Date(answered), ctx.timeZone),
        timeOf(plan),
      );
      return (
        shift !== 0 &&
        Math.abs(answered - at) < DAY_MS &&
        shift === minutesFrom(clock, timeOf(line.plan))
      );
    }),
  );
  if (alike.length === 1) return alike;
  const atFixedTime = era.schedules.some(
    (s) => !isRolling(s) && s.timesOfDay.includes(clock),
  );
  // The usual row, stored on a slot at a time only a fixed plan has.
  if (!ownTime && atFixedTime && atOwnTime.length === 0) return [];
  const near = fixed.near(at);
  if (near.some((slot) => Math.abs(slot - at) <= MINUTE_MS)) return [];

  const distance = (line: Line) => {
    const due = dueOf(line, ctx);
    return due === null ? Infinity : Math.abs(due - at);
  };
  const nearest = (some: readonly Line[]) =>
    some.reduce<Line | null>(
      (best, line) => (!best || distance(line) < distance(best) ? line : best),
      null,
    );
  const oneOfMany = (line: Line) =>
    ctx.isOneOfMany(row.scheduledFor, line.plan.rollingIntervalDays! / 2);
  // Stored on a slot the plans no longer mint: its time of day tells whose.
  if (!ownTime) {
    const own = nearest(atOwnTime);
    if (own && !oneOfMany(own)) return [own];
    if (atFixedTime) return [];
  }
  // A skip for one dose is stored on its slot (`skip-slot.ts`).
  if (!row.takenAt) return [];

  // On the minute of one that is open, only later than it was due: recorded
  // by the server on the first day after a pause, say.
  const onItsMinute = nearest(allOpen.filter((l) => atOwnTime.includes(l)));
  if (ownTime && onItsMinute && !oneOfMany(onItsMinute)) {
    return [onItsMinute];
  }
  // The time of day of another time zone.
  if (!ownTime) {
    // Stored on a dose already taken, whose slot is its take: Apple Health
    // reported that one again. It is no answer to the dose of another plan.
    const isCopy = lines.some(({ takes }) =>
      takes.some((taken) => Math.abs(taken.getTime() - at) <= MINUTE_MS),
    );
    if (isCopy) return [];
    const open = nearest(allOpen);
    return !open || oneOfMany(open) ? [] : [open];
  }

  // From an hour before a dose is due to an hour after, a take that names none
  // is this one, unless another nobody answered is nearer. Earlier the nearest
  // of all planned doses decides: when that one is answered, this is an extra
  // dose and the one to come stays open. Later, one hours ahead is not meant.
  // A dose of an imported list is the nearest one's, answered or not: once the
  // tablet was recorded, its copy went on to the weekly dose.
  // The rarer plan is asked first: of two, its dose is the one to miss.
  const unanswered = near.filter(
    (slot) => !fixed.answered(slot) && ctx.elsewhere(slot, era).length === 0,
  );
  const claims = (line: Line) => {
    const ahead = dueOf(line, ctx)! - at;
    const anyNearer =
      ahead > HOUR_MS ||
      (ahead > 0 && row.externalId != null) ||
      row.source === "IMPORT";
    const others = lines.filter((other) => other !== line);
    const open = [...unanswered];
    const answered = near.filter(fixed.answered);
    for (const other of others) {
      if (allOpen.includes(other)) open.push(dueOf(other, ctx)!);
      if (other.answered !== undefined) answered.push(other.answered);
    }
    return ![...open, ...(anyNearer ? answered : [])].some(
      (slot) =>
        (ahead > 0 || slot <= at + HOUR_MS) &&
        Math.abs(slot - at) < distance(line),
    );
  };
  const owner = [...allOpen]
    .sort((a, b) => b.plan.rollingIntervalDays! - a.plan.rollingIntervalDays!)
    // A daily dose taken on its minute, in the time zone before.
    .find((line) => !oneOfMany(line) && claims(line));
  return owner ? [owner] : [];
}

/** The instants of the sorted `list` in `[from, to]`. */
function between(list: readonly number[], from: number, to: number): number[] {
  let lo = 0;
  let hi = list.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (list[mid]! < from) lo = mid + 1;
    else hi = mid;
  }
  const out: number[] = [];
  for (; lo < list.length && list[lo]! <= to; lo++) out.push(list[lo]!);
  return out;
}
