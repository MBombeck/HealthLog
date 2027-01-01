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
import { buildRecurrenceContext } from "@/lib/medications/scheduling/worker-helpers";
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
const WEEK_DAYS = 7;

export async function slotOfTakeBeforeChange(input: {
  userId: string;
  medicationId: string;
  userTz: string;
  takenAt: Date;
}): Promise<Date | null> {
  const { userId, medicationId, userTz, takenAt } = input;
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
  const plans = Array.isArray(inForce.payload) ? inForce.payload : [];
  const isSameDay = (a: Date, b: Date) =>
    userDayKey(a, userTz) === userDayKey(b, userTz);
  const windows = windowsAtThatTime(
    inForce,
    inForce.medication,
    userTz,
    takenAt,
  );
  const served = movedSlotsOf(inForce.payload)
    .flatMap((slots, i) => {
      const plan = plans[i] as { rollingIntervalDays?: unknown } | null;
      const every = Number(plan?.rollingIntervalDays) || null;
      return slots.map((slot) => ({
        ...slot,
        every,
        heldTake: +slot.from === +(windows[i] ?? NaN),
      }));
    })
    .filter(({ from, to, every, heldTake }) => {
      if (heldTake) return true;
      // The open dose of a plan counted from the last one waits for any take.
      const isItsTime = every !== null || +takenAt >= +from - RESOLVE_RADIUS_MS;
      const isRare = (every ?? WEEK_DAYS) >= WEEK_DAYS && !isSameDay(from, to);
      const isNear =
        Math.abs(+to - +takenAt) < ((every ?? WEEK_DAYS) * DAY_MS) / 2;
      return isItsTime && (isSameDay(takenAt, to) || (isRare && isNear));
    })
    .sort(
      (a, b) => Math.abs(+a.from - +takenAt) - Math.abs(+b.from - +takenAt),
    )[0];
  // A plan counted from the last dose shares no window: the take was extra.
  const isCounted = canonicalSchedulesFromRevision(inForce).some(
    (plan) => plan.rollingIntervalDays !== null,
  );
  const from =
    served?.from ?? (isCounted ? undefined : windows.find((at) => at));
  if (!from) return null;
  const slot = slotSinceMoved(revisions, from);
  const rows = await prisma.medicationIntakeEvent.findMany({
    where: { userId, medicationId, scheduledFor: slot, deletedAt: null },
  });
  return rows.some(holdsTake) ? null : slot;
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
