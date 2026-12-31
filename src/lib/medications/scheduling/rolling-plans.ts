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
  rollingIntakeAnchorFor,
  type CanonicalSchedule,
  type RecurrenceContext,
} from "@/lib/medications/scheduling/recurrence";
import { type RollingPlans } from "@/lib/medications/scheduling/rolling-plan-takes";
import {
  anchorPastSkips,
  type RollingSkip,
} from "@/lib/medications/scheduling/rolling-anchor";
import {
  segmentRangeIntoEras,
  type ScheduleEra,
  type ScheduleRevisionLike,
} from "@/lib/medications/scheduling/schedule-eras";
import { wallClockInTz } from "@/lib/tz/wall-clock";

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
}

/** One plan through its edits: the weekly one stays itself at a new time. */
interface Line {
  plan: CanonicalSchedule;
  ids: string[];
  takes: Date[];
  /** The skips since the last take. */
  skips: RollingSkip[];
  /** Every dose skipped. */
  skipped: Date[];
  /** The planned time of the dose last answered, whenever that was. */
  answered?: number;
  /** Where the plan stands without a take of its own; null: at the course. */
  start: Date | null;
  /** The open dose, until the next answer; undefined: not worked out yet. */
  due?: number | null;
}

const isRolling = (s: { rollingIntervalDays?: number | null }) =>
  Boolean(s.rollingIntervalDays && s.rollingIntervalDays > 0);
const timeOf = (s: CanonicalSchedule) => s.timesOfDay[0] ?? s.windowStart;

/** The local "HH:mm" of an instant, as a plan writes its times. */
export function clockAt(at: Date, timeZone: string): string {
  const { hour, minute } = wallClockInTz(at, timeZone);
  return [hour, minute].map((n) => String(n).padStart(2, "0")).join(":");
}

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
 * `until` leaves out later takes from the grid, not from the position.
 */
export function rollingPlansOf(input: {
  schedules: readonly CanonicalSchedule[];
  revisions?: readonly ScheduleRevisionLike[];
  ctx: RecurrenceContext;
  rows: readonly PlanRow[];
  until?: Date;
}): RollingPlans | undefined {
  const { schedules, revisions = [], ctx, until } = input;
  if (
    ctx.medication.oneShot ||
    !mixesRollingPlans({ schedules, scheduleRevisions: revisions })
  ) {
    return undefined;
  }
  const answers = input.rows
    .filter((r) => (r.skipped ? !r.autoMissed : r.takenAt))
    .map((row) => ({ row, at: (row.takenAt ?? row.scheduledFor).getTime() }))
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
  const timesOfDay = timesOfDayOf(answers, ctx.timeZone);
  const all: Line[] = [];
  let lines: Line[] = [];
  let next = 0;
  for (const [index, era] of eras.entries()) {
    lines = linesOf(era, lines, index === 0 ? null : era.from, ctx);
    for (const line of lines) if (!all.includes(line)) all.push(line);
    const fixed = fixedSlots(era, ctx, minutes);
    for (; next < answers.length; next++) {
      const { row, at } = answers[next]!;
      if (!era.live && at > era.to.getTime()) break;
      for (const line of ownersOf(row, era, lines, fixed, {
        ...ctx,
        ...timesOfDay,
      })) {
        if (row.takenAt) {
          line.takes.push(row.takenAt);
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
      anchor: anchorOf(line, ctx),
      skipped: line.skipped,
    };
    for (const id of line.ids) out.set(id, plan);
  }
  return out;
}

/** The take the next dose of a plan is counted from, past the doses skipped. */
function anchorOf(line: Line, ctx: RecurrenceContext): Date | null {
  const lastIntakeAt = line.takes[line.takes.length - 1] ?? line.start;
  return anchorPastSkips([line.plan], { ...ctx, lastIntakeAt }, line.skips);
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

/**
 * The plans of an era, each going on from the one it was before the edit: the
 * same rhythm and time, else the same time, else the same rhythm, else the
 * only one left on both sides. A new one starts with the era.
 */
function linesOf(
  era: ScheduleEra,
  before: readonly Line[],
  startsAt: Date | null,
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
        takes: [],
        skips: [],
        skipped: [],
        start: startsAt && startOf(plan, startsAt, ctx),
      },
  );
}

/**
 * The take that makes the first of the plan's times from `from` on the next
 * dose. A time already past that day would lie before the plan and be no slot.
 */
function startOf(
  plan: CanonicalSchedule,
  from: Date,
  ctx: RecurrenceContext,
): Date | null {
  const { startsOn } = ctx.medication;
  if (startsOn && startsOn > from) return null;
  for (const at of [from, new Date(from.getTime() + DAY_MS)]) {
    const lastIntakeAt = rollingIntakeAnchorFor(
      plan,
      { scheduleId: plan.id, at, graceUntil: at, timeOfDay: timeOf(plan) },
      ctx,
    );
    const first = nextOccurrenceAfter(plan, from, { ...ctx, lastIntakeAt });
    if (first && first.at >= from) return lastIntakeAt;
  }
  return null;
}

interface FixedSlots {
  /** The slots within a day of an instant, ascending. */
  near: (at: number) => readonly number[];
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
  return {
    near: (at) => {
      const from = new Date(Math.max(at - DAY_MS, era.from.getTime()));
      const to = new Date(Math.min(at + DAY_MS, era.to.getTime()));
      return from > to
        ? []
        : plans
            .flatMap((s) => occurrencesBetween(s, from, to, ctx))
            .map((o) => o.at.getTime())
            .sort((x, y) => x - y);
    },
    answered: (slot) => minutes.has(minuteOf(slot)),
  };
}

const minuteOf = (t: number) => Math.round(t / MINUTE_MS);

/** The minutes from one "HH:mm" to the next other one, round the clock. */
function minutesFrom(from: string, to: string): number {
  const of = (clock: string) => {
    const [hours, minutes] = clock.split(":").map(Number);
    return hours! * 60 + minutes!;
  };
  return (of(to) - of(from) + 1440) % 1440;
}

/**
 * Whether more rows stand on the time of day of `at` within `days` of it. It
 * tells the plan of a slot no plan has at that time any more, because the
 * person moved to another time zone since: the daily one has such a row the
 * next day, the weekly one does not.
 */
function timesOfDayOf(answers: readonly { row: PlanRow }[], timeZone: string) {
  let byClock: Map<string, number[]> | null = null;
  const isOneOfMany = (at: Date, days: number): boolean => {
    byClock ??= Map.groupBy(
      answers
        .map(({ row }) => row.scheduledFor.getTime())
        .sort((a, b) => a - b),
      (t) => clockAt(new Date(t), timeZone),
    );
    const same = byClock.get(clockAt(at, timeZone)) ?? [];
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
    return answers
      .filter(({ row: { scheduledFor: slot } }) => {
        const near = Math.abs(slot.getTime() - at) < DAY_MS;
        return (
          near &&
          slot >= era.from &&
          slot <= era.to &&
          !ownTimes.has(clockAt(slot, timeZone)) &&
          isOneOfMany(slot, 1.5)
        );
      })
      .map(({ row }) => clockAt(row.scheduledFor, timeZone));
  };
  /**
   * The rolling plan of a row that now stands at a time of a fixed one: 09:00
   * in Berlin is 08:00 in London. It is as far from its plan's time as the
   * fixed plan's rows of that day are from theirs, and comes on no other day.
   */
  const movedPlan = (slot: Date, era: ScheduleEra) => {
    if (isOneOfMany(slot, 1.5)) return undefined;
    const clocks = elsewhere(slot.getTime(), era);
    if (clocks.length === 0) return undefined;
    const shifts = new Set(
      era.schedules
        .filter((s) => !isRolling(s))
        .flatMap((s) => s.timesOfDay)
        .flatMap((time) => clocks.map((clock) => minutesFrom(clock, time))),
    );
    const own = clockAt(slot, timeZone);
    return era.schedules.find(
      (s) => isRolling(s) && shifts.has(minutesFrom(own, timeOf(s))),
    );
  };
  /**
   * Whether a row at the time of a rolling plan is a fixed plan's, from
   * another time zone: 08:00 in Berlin is the 09:00 of Athens. The rolling
   * plan's own row of that day is then as far from its time, or the fixed
   * plan's row of the day beside stands at that time as well; and at the fixed
   * plan's time there is none.
   */
  const isMovedFixed = (row: PlanRow, era: ScheduleEra): boolean => {
    const own = clockAt(row.scheduledFor, timeZone);
    const fixedTimes = era.schedules
      .filter((s) => !isRolling(s) && s.scheduleType !== "PRN")
      .flatMap((s) => s.timesOfDay);
    const rolling = era.schedules.filter(isRolling);
    if (
      !row.takenAt ||
      row.externalId != null ||
      isExtra(row) ||
      fixedTimes.length === 0 ||
      fixedTimes.includes(own) ||
      !rolling.some((s) => timeOf(s) === own)
    ) {
      return false;
    }
    const near = answers.flatMap(({ row: other }) => {
      const days = Math.abs(+other.scheduledFor - +row.scheduledFor) / DAY_MS;
      return other === row || days > 1.25 || isExtra(other)
        ? []
        : [{ clock: clockAt(other.scheduledFor, timeZone), days, other }];
    });
    const sameDay = near.filter(({ days }) => days < 0.5);
    const dayBeside = near.filter(({ days }) => days > 0.75);
    const has = (some: typeof near, clock: string) =>
      some.some((r) => r.clock === clock);
    return fixedTimes.some((time) => {
      if (has(sameDay, time)) return false;
      const shift = minutesFrom(time, own);
      return (
        sameDay.some(
          ({ clock, other }) =>
            other.takenAt !== null &&
            other.externalId == null &&
            rolling.some((s) => minutesFrom(timeOf(s), clock) === shift),
        ) ||
        (!isOnOwnTime(row) &&
          !has(dayBeside, time) &&
          dayBeside.some((r) => r.clock === own && !isOnOwnTime(r.other)))
      );
    });
  };
  return { isOneOfMany, elsewhere, movedPlan, isMovedFixed };
}

/** A released pin on the take's own moment. */
const isExtra = (row: PlanRow) =>
  row.attributionSource === "USER_PIN" &&
  row.takenAt?.getTime() === row.scheduledFor.getTime();

/** Recorded at a moment, not for a slot. */
export function isOnOwnTime(row: PlanRow): boolean {
  const recordedAt = row.takenAt ?? row.updatedAt;
  return (
    recordedAt !== undefined &&
    Math.abs(recordedAt.getTime() - row.scheduledFor.getTime()) <= MINUTE_MS
  );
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
  if (lines.length === 0 || ctx.isMovedFixed(row, era)) return [];
  const at = row.scheduledFor.getTime();
  const ownTime = isOnOwnTime(row);

  const onSlot = lines.filter((line) => {
    const due = dueOf(line, ctx);
    return due !== null && Math.abs(due - at) <= MINUTE_MS;
  });
  if (onSlot.length > 0) return onSlot;
  // An extra dose. After the slot: a dose taken on the minute it was due and
  // named is stored the same way.
  if (isExtra(row)) return [];
  const allOpen = lines.filter((line) => {
    const due = dueOf(line, ctx);
    const halfway = line.plan.rollingIntervalDays! / 2;
    return due !== null && at >= due - Math.min(halfway, 1) * DAY_MS;
  });
  const moved = ctx.movedPlan(row.scheduledFor, era);
  if (moved) {
    return allOpen.filter((line) => line.plan === moved);
  }
  const clock = clockAt(row.scheduledFor, ctx.timeZone);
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
  const atOwnTime = lines.filter((line) => timeOf(line.plan) === clock);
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
    const open = nearest(allOpen);
    return !open || oneOfMany(open) ? [] : [open];
  }

  // From an hour before a dose is due to an hour after, a take that names none
  // is this one, unless another nobody answered is nearer. Earlier the nearest
  // of all planned doses decides: when that one is answered, this is an extra
  // dose and the one to come stays open. Later, one hours ahead is not meant.
  // The rarer plan is asked first: of two, its dose is the one to miss.
  const unanswered = near.filter(
    (slot) => !fixed.answered(slot) && ctx.elsewhere(slot, era).length === 0,
  );
  const claims = (line: Line) => {
    const ahead = dueOf(line, ctx)! - at;
    const anyNearer = ahead > HOUR_MS || (ahead > 0 && row.externalId != null);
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
