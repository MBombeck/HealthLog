/**
 * The name of a dose under the time its plan has now.
 *
 * A plan counted from the last dose carries its open dose along when its time
 * is changed: due at 20:00, it is the one of 19:00 from then on. A page or a
 * phone with the old picture still names 20:00. Read as it stood, that name was
 * no dose, and the second of two taps was stored beside the first.
 */
import { prisma } from "@/lib/db";
import { holdsAnswer } from "@/lib/medications/scheduling/holds-take";
import { TRACKED_INTAKE_WHERE } from "@/lib/medications/intake-tracking";
import { openCountedDosesOf } from "@/lib/medications/scheduling/open-counted-doses";
import {
  clockAt,
  minutesOf,
  plannedDosesOf,
} from "@/lib/medications/scheduling/planned-doses";
import type { CanonicalSchedule } from "@/lib/medications/scheduling/recurrence";
import {
  erasOfPlan,
  type ScheduleRevisionLike,
} from "@/lib/medications/scheduling/schedule-eras";
import {
  findSlotRows,
  loadAttributeMedication,
} from "@/lib/medications/scheduling/slot-upsert";
import { isEarlierTake } from "@/lib/medications/scheduling/take-among-plans";
import { buildCanonicalSchedule } from "@/lib/medications/scheduling/worker-helpers";
import { wallClockInTz, zonedWallClockToUtc } from "@/lib/tz/wall-clock";

export function nameUnderTimeNow(
  plan: {
    schedules: readonly CanonicalSchedule[];
    revisions: readonly ScheduleRevisionLike[];
    oneShot: boolean;
    timeZone: string;
  },
  named: Date,
): Date {
  const { schedules, revisions, oneShot, timeZone } = plan;
  if (revisions.length === 0) return named;
  const eras = plannedDosesOf(erasOfPlan(revisions, schedules, { oneShot }));
  const clock = clockAt(named, timeZone);
  // A dose due at that time now is the one meant.
  if (eras.at(-1)?.some((dose) => dose.clock === clock)) return named;
  const times = new Set<string>();
  for (const dose of eras.flat()) {
    if (dose.clock !== clock) continue;
    let last = dose;
    while (last.rolling && last.next) last = last.next;
    // Of fixed days, or taken off: that one is found under its own time.
    if (!last.rolling || last.removedAt) return named;
    times.add(last.clock);
  }
  const [time, ...others] = times;
  if (time === undefined || others.length > 0) return named;
  const minutes = minutesOf(time);
  return zonedWallClockToUtc(
    {
      ...wallClockInTz(named, timeZone),
      hour: Math.floor(minutes / 60),
      minute: minutes % 60,
    },
    timeZone,
  );
}

/**
 * {@link nameUnderTimeNow} for a stored medication and the dose that was open.
 * An answer on record under the name keeps it.
 */
export async function loadNameUnderTimeNow(
  client: Parameters<typeof findSlotRows>[0],
  input: {
    userId: string;
    medicationId: string;
    userTz: string;
    /** When the dose was taken; a skip has no time of its own. */
    takenAt?: Date;
  },
  named: Date,
): Promise<Date> {
  const { userId, medicationId, userTz } = input;
  const loaded = await loadAttributeMedication({
    userId,
    medicationId,
    userTz,
    client,
  });
  const { schedules, scheduleRevisions, oneShot } = loaded?.medication ?? {};
  if (!schedules?.some((s) => s.rollingIntervalDays)) return named;
  const now = nameUnderTimeNow(
    {
      schedules: schedules.map(buildCanonicalSchedule),
      revisions: scheduleRevisions ?? [],
      oneShot: oneShot ?? false,
      timeZone: userTz,
    },
    named,
  );
  if (+now === +named) return named;
  const answersOn = async (slot: Date) =>
    (await findSlotRows(client, userId, medicationId, slot)).filter(
      holdsAnswer,
    );
  if ((await answersOn(named)).length > 0) return named;
  const answers = await answersOn(now);
  const { takenAt } = input;
  if (
    takenAt &&
    answers.some((row) => row.takenAt && isEarlierTake(takenAt, row.takenAt))
  ) {
    return named;
  }
  // Only the dose open at the change went along, and those after it. One of
  // before, entered late, is found under the time it had.
  const changes = (scheduleRevisions ?? []).map((r) => +r.validUntil);
  if (+named > Math.max(...changes) || answers.length > 0) return now;
  const open = await openCountedDosesOf({ ...input, takenAt: new Date() });
  return open.some((dose) => +dose.at === +now) ? now : named;
}

/** A take with its name under the time the plan has now. */
export async function underTimeNow<
  T extends {
    userId: string;
    medicationId: string;
    userTz: string;
    takenAt: Date;
    namedSlot: Date | undefined;
    external?: boolean;
  },
>(take: T): Promise<T> {
  const { namedSlot: name, takenAt, external, userId, medicationId } = take;
  // Under its own moment it names none to look up.
  if (!name || external || +name === +takenAt) return take;
  const changed = await prisma.medication.findFirst({
    where: {
      id: medicationId,
      userId,
      ...TRACKED_INTAKE_WHERE,
      schedules: { some: { rollingIntervalDays: { not: null } } },
      scheduleRevisions: { some: {} },
    },
    select: { id: true },
  });
  return changed
    ? { ...take, namedSlot: await loadNameUnderTimeNow(prisma, take, name) }
    : take;
}
