/**
 * How much of its history a medication has to be read with to place its
 * plans now. `rolling-plans.ts` gives every dose to a plan in order, so it
 * reads them all: years of a daily tablet, to say when the weekly one is due.
 *
 * What a dose decides is often plain without the ones before it. A row on the
 * time of day of one plan alone is that plan's, and a plan stands on its last
 * take whatever came before. Once each plan has such a take, with nothing in
 * between that depends on the order, the older doses change no answer.
 */
import type { CanonicalSchedule } from "@/lib/medications/scheduling/recurrence";
import {
  clockAt,
  isOnOwnTime,
  isRolling,
  timeOf,
  timesOfDayOf,
  type PlanRow,
} from "@/lib/medications/scheduling/rolling-plans";
import type { ScheduleRevisionLike } from "@/lib/medications/scheduling/schedule-eras";

const DAY_MS = 24 * 60 * 60 * 1000;
/** The rows that tell a move: of a day about it, seen again 1.5 days off. */
const MOVE_REACH_MS = 2.5 * DAY_MS;

/**
 * Whether `rows`, all the answers from `from` on, give the plans the same
 * takes, skips and position from `since` on as the whole history does.
 */
export function placesPlansSince(input: {
  schedules: readonly CanonicalSchedule[];
  revisions?: readonly ScheduleRevisionLike[];
  rows: readonly PlanRow[];
  timeZone: string;
  from: Date;
  since: Date;
}): boolean {
  const { schedules, revisions = [], timeZone, from, since } = input;
  if (revisions.some((r) => !r.supersededByRevisionId && r.validUntil > from)) {
    return false;
  }
  const rolling = schedules.filter(isRolling);
  const others = new Set(
    schedules.filter((s) => !isRolling(s)).flatMap((s) => s.timesOfDay),
  );
  const planAt = new Map(rolling.map((s) => [timeOf(s), s]));
  if (
    schedules.length < 2 ||
    planAt.size < rolling.length ||
    [...planAt.keys()].some((clock) => others.has(clock))
  ) {
    return false;
  }

  const answers = input.rows
    .filter((r) => (r.skipped ? !r.takenAt && !r.autoMissed : r.takenAt))
    .map((row) => ({ row, at: (row.takenAt ?? row.scheduledFor).getTime() }))
    .sort((a, b) => a.at - b.at);
  const { isOneOfMany, movedPlan } = timesOfDayOf(answers, timeZone);
  const end = answers.at(-1)?.row.scheduledFor ?? since;
  const to = new Date(Math.max(end.getTime(), since.getTime()));
  const era = { from, to, schedules: [...schedules], live: true };
  const placed = new Set<CanonicalSchedule>();
  for (const { row, at } of answers) {
    if (at >= since.getTime()) return false;
    const clock = clockAt(row.scheduledFor, timeZone);
    const plan = planAt.get(clock);
    if (
      row.scheduledFor.getTime() - MOVE_REACH_MS < from.getTime() ||
      // The weekly dose of another time zone at the daily one's time.
      movedPlan(row.scheduledFor, era)
    ) {
      placed.clear();
      continue;
    }
    if (!isOnOwnTime(row) && !plan && others.has(clock)) continue;
    const reach = plan ? plan.rollingIntervalDays! / 2 : 0;
    if (
      isOnOwnTime(row) ||
      !plan ||
      // Its neighbours have to be among the rows read.
      row.scheduledFor.getTime() - reach * DAY_MS < from.getTime() ||
      // After the clocks changed the plans stand at other times than theirs.
      clockAt(new Date(row.scheduledFor.getTime() - DAY_MS), timeZone) !==
        clock ||
      isOneOfMany(row.scheduledFor, reach)
    ) {
      // Read by where the plans stand, which is not known yet.
      placed.clear();
      continue;
    }
    if (row.takenAt) placed.add(plan);
    if (placed.size === rolling.length) return true;
  }
  return false;
}
