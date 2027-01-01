/**
 * The dose a take from before a plan change was for, entered after it.
 *
 * The change put the day's dose on another time (`moved-slots.ts`): open since
 * morning, it is due at eight in the evening. Who took it at eight in the
 * morning and only enters it now took that dose. Stored on its own minute, as
 * an extra one, the evening asked for the tablet once more; entered before the
 * change, the same take was moved and nothing asked again.
 *
 * So it is the same rule as at the change (`moved-doses.ts`): the dose of the
 * same day, and of a plan once a week or more rarely the one within half its
 * rhythm. And it is the dose whose window held the take under the plan of that
 * time: Sunday's tablet of a plan on Mondays was Monday's.
 *
 * A take that names the dose is the same one, by the time it had then: the phone
 * that was offline knows no other. And the dose of a plan counted from the last
 * one that only has another time or rhythm is found in the plan of that time
 * ({@link countedDoseAtThatTime}).
 *
 * Taken after the change but before the new time, it is the same dose too
 * ({@link doseMovedAhead}).
 */
import { prisma } from "@/lib/db";
import { attributeIntakeToSlot } from "@/lib/medications/scheduling/attribution";
import {
  buildBandsForSchedules,
  type BandMinterMedication,
} from "@/lib/medications/scheduling/band-minter";
import { canonicalSchedulesFromRevision } from "@/lib/medications/scheduling/schedule-eras";
import {
  clockAt,
  plannedDosesOf,
} from "@/lib/medications/scheduling/planned-doses";
import {
  advanceRollingOccurrence,
  nextOccurrenceAfter,
  type CanonicalSchedule,
  type RecurrenceContext,
} from "@/lib/medications/scheduling/recurrence";
import {
  daysApart,
  firstDateOf,
  isSameDose,
} from "@/lib/medications/scheduling/same-dose";
import { loadAttributeMedication } from "@/lib/medications/scheduling/slot-upsert";
import {
  buildCanonicalSchedule,
  buildRecurrenceContext,
} from "@/lib/medications/scheduling/worker-helpers";
import { RESOLVE_RADIUS_MS } from "@/lib/medications/scheduling/slot-resolution";
import {
  holdsAnswer,
  holdsTake,
} from "@/lib/medications/scheduling/holds-take";
import {
  movedSlotsOf,
  slotSinceMoved,
} from "@/lib/medications/scheduling/moved-slots";
import { userDayKey } from "@/lib/tz/format";

/** The slot of a plan on fixed days whose window held the take, by its index. */
function windowsAtThatTime(
  revision: { id: string; payload: unknown },
  medication: BandMinterMedication & { endedAt: Date | null },
  userTz: string,
  takenAt: Date,
): Array<Date | undefined> {
  const reach = 8 * DAY_MS;
  return canonicalSchedulesFromRevision(revision, medication).map(
    (schedule) => {
      if (schedule.rollingIntervalDays !== null) return undefined;
      const bands = buildBandsForSchedules({
        medication,
        schedules: [schedule],
        ctx: buildRecurrenceContext({ medication, userTz, lastIntakeAt: null }),
        userTz,
        range: {
          from: new Date(+takenAt - reach),
          to: new Date(+takenAt + reach),
        },
        now: takenAt,
      }).flatMap((group) => group.bands);
      return attributeIntakeToSlot(takenAt, bands)?.band.at;
    },
  );
}

const DAY_MS = 24 * 60 * 60 * 1000;
const MINUTE_MS = 60_000;
const WEEK_DAYS = 7;
const MAX_STEPS = 400;

const isSameMinute = (a: Date, b: Date) => Math.abs(+a - +b) < MINUTE_MS;

export async function slotOfTakeBeforeChange(input: {
  userId: string;
  medicationId: string;
  userTz: string;
  takenAt: Date;
  /** The dose the take names, by the time it had before the change or since. */
  named?: Date;
}): Promise<Date | null> {
  const { userId, medicationId, userTz, takenAt, named } = input;
  const revisions = await prisma.medicationScheduleRevision.findMany({
    where: {
      medicationId,
      medication: { userId },
      supersededByRevisionId: null,
      validUntil: { gt: takenAt },
    },
    orderBy: [{ validUntil: "asc" }, { id: "asc" }],
    select: {
      id: true,
      validFrom: true,
      validUntil: true,
      payload: true,
      medication: {
        select: {
          id: true,
          startsOn: true,
          endsOn: true,
          endedAt: true,
          oneShot: true,
          createdAt: true,
        },
      },
    },
  });
  const [inForce] = revisions;
  if (!inForce) return null;
  const loaded = await loadAttributeMedication({
    userId,
    medicationId,
    userTz,
    client: prisma,
  });
  if (!loaded) return null;
  const eras = [
    ...revisions.map((revision) => canonicalSchedulesFromRevision(revision)),
    loaded.medication.schedules.map(buildCanonicalSchedule),
  ];
  const ctx = buildRecurrenceContext({
    medication: inForce.medication,
    userTz,
    lastIntakeAt: null,
  });
  const isSameDay = (a: Date, b: Date) =>
    userDayKey(a, userTz) === userDayKey(b, userTz);
  /** As at the change: the dose of the day, or a date too close to the take. */
  const isItsDate = (
    { from, to, every }: { from: Date; to: Date; every: number | null },
    next: readonly CanonicalSchedule[],
  ) => {
    if (isSameDay(from, to))
      return named !== undefined || isSameDay(takenAt, to);
    const old = { days: every ?? WEEK_DAYS, isCounted: every !== null };
    return next.some((plan) => {
      const first = firstDateOf({
        plan,
        clock: clockAt(to, userTz),
        old,
        now: to,
        ctx,
        userTz,
      });
      return (
        first !== null &&
        +first.to === +to &&
        isSameDose({ at: takenAt, ...first, userTz })
      );
    });
  };
  const windows = windowsAtThatTime(
    inForce,
    inForce.medication,
    userTz,
    takenAt,
  );
  const doses = plannedDosesOf(
    eras.map((schedules, i) => ({ from: new Date(i), schedules })),
  );
  /** The rhythm a plan was counted in when the dose was taken. */
  const everyThen = (k: number, i: number): number | null => {
    let dose = doses[k]!.find((d) => d.scheduleId === eras[k]![i]?.id);
    let at = k;
    for (; dose?.previous; at--) dose = dose.previous;
    const plan = eras[at]!.find(({ id }) => id === dose?.scheduleId);
    return plan?.rollingIntervalDays ?? null;
  };
  const served = revisions
    .flatMap(({ payload, validFrom }, k) => {
      return movedSlotsOf(payload).flatMap((slots, i) => {
        const every = everyThen(k, i);
        return (
          slots
            .map((slot) => ({
              ...slot,
              every,
              next: eras[k + 1]!,
              heldTake: k === 0 && +slot.from === +(windows[i] ?? NaN),
            }))
            // Of a later change, the dose the one before had left where it was.
            .filter(({ from }) => k === 0 || from < validFrom)
        );
      });
    })
    .filter((moved) => {
      const { from, every, heldTake } = moved;
      // The open dose of a plan counted from the last one waits for any take.
      const isItsTime = named
        ? isSameMinute(named, from) ||
          isSameMinute(named, slotSinceMoved(revisions, from))
        : heldTake || every !== null || +takenAt >= +from - RESOLVE_RADIUS_MS;
      return isItsTime && isItsDate(moved, moved.next);
    })
    .sort(
      (a, b) => Math.abs(+a.from - +takenAt) - Math.abs(+b.from - +takenAt),
    )[0];
  // A plan counted from the last dose shares no window: the take was extra.
  const isCounted = eras[0]!.some((plan) => plan.rollingIntervalDays !== null);
  const from =
    served?.from ??
    (isCounted
      ? countedDoseAtThatTime(loaded, {
          eras,
          takenAt,
          named,
          windows,
          ctx,
        })
      : named
        ? undefined
        : windows.find((at) => at));
  if (!from) return null;
  const slot = slotSinceMoved(revisions, from);
  const rows = await prisma.medicationIntakeEvent.findMany({
    where: { userId, medicationId, scheduledFor: slot, deletedAt: null },
  });
  return rows.some(holdsTake) ? null : slot;
}

/**
 * The dose open then of a plan counted from the last one that has another time
 * or rhythm since. The plan has it at the new time now, and by the clock a take
 * of the morning is none for it: stored as an extra one, the evening asked for
 * the dose again.
 */
function countedDoseAtThatTime(
  {
    medication,
    lastIntakeAt,
  }: NonNullable<Awaited<ReturnType<typeof loadAttributeMedication>>>,
  then: {
    eras: readonly CanonicalSchedule[][];
    takenAt: Date;
    named: Date | undefined;
    windows: ReadonlyArray<Date | undefined>;
    ctx: RecurrenceContext;
  },
): Date | undefined {
  const { eras, takenAt, named, windows, ctx } = then;
  // By its own minute a take is the last one of the only plan anyway.
  if (!named && !medication.rollingPlans) return undefined;
  const [doses = []] = plannedDosesOf(
    eras.map((schedules, i) => ({ from: new Date(i), schedules })),
  );
  const due = doses.flatMap((dose) => {
    let last = dose;
    while (last.rolling && last.next) last = last.next;
    const plan = eras[0]!.find(({ id }) => id === dose.scheduleId);
    const own = medication.rollingPlans?.get(last.scheduleId);
    const since = own ? (own.takes.at(-1) ?? null) : lastIntakeAt;
    // Counted on from a later take, the plan has no dose open from then.
    if (!dose.rolling || !last.rolling || last === dose || !plan) return [];
    if (since && since >= takenAt) return [];
    const from = { ...ctx, lastIntakeAt: since };
    const { startsOn, createdAt } = ctx.medication;
    let open = nextOccurrenceAfter(plan, since ?? startsOn ?? createdAt, from);
    const isSkipped = (at: Date) =>
      own?.skipped?.some((skip) => daysApart(skip, at, ctx.timeZone) === 0);
    for (let i = 0; open && isSkipped(open.at) && i < MAX_STEPS; i++) {
      open = advanceRollingOccurrence(plan, open, from);
    }
    return open ? [open.at] : [];
  });
  const apart = (at: Date) => Math.abs(+at - +takenAt);
  return due
    .filter((at) =>
      named
        ? isSameMinute(at, named)
        : +takenAt >= +at - RESOLVE_RADIUS_MS &&
          windows.every((slot) => !slot || apart(at) < apart(slot)),
    )
    .sort((a, b) => apart(a) - apart(b))[0];
}

/**
 * The dose a plan change put ahead of the take, however far: open since eight
 * and moved at noon to six in the evening, or from Wednesday to Thursday. By the
 * clock the new time was too far off to count, the tablet taken at one was an
 * extra one, and the evening asked for another. A take that names a dose is this
 * one only under its old or its new time.
 */
export async function doseMovedAhead(input: {
  userId: string;
  medicationId: string;
  takenAt: Date;
  named?: Date;
}): Promise<Date | null> {
  const { userId, medicationId, takenAt, named } = input;
  const changes = await prisma.medicationScheduleRevision.findMany({
    where: {
      medicationId,
      medication: { userId },
      supersededByRevisionId: null,
      validUntil: { gt: new Date(+takenAt - WEEK_DAYS * DAY_MS) },
    },
    orderBy: [{ validUntil: "asc" }, { id: "asc" }],
    select: { validUntil: true, payload: true },
  });
  const ahead = changes
    .filter(({ validUntil }) => validUntil <= takenAt)
    .flatMap(({ payload }) => movedSlotsOf(payload).flat())
    .filter(({ from }) => from <= takenAt)
    .map(({ from }) => slotSinceMoved(changes, from))
    .filter((slot) => slot > takenAt)
    .sort((a, b) => +a - +b);
  const wanted = named && slotSinceMoved(changes, named);
  const slot = ahead.find((at) => !wanted || +at === +wanted);
  if (!slot) return null;
  const rows = await prisma.medicationIntakeEvent.findMany({
    where: { userId, medicationId, scheduledFor: slot, deletedAt: null },
  });
  return rows.some(holdsAnswer) ? null : slot;
}
