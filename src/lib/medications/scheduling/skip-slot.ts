import { forgetSharedMinutes } from "@/lib/medications/scheduling/plan-line";
import { prisma } from "@/lib/db";
import type { SlotWriteClient } from "./auto-take-correction";

import { daysBetween, isBetweenDates } from "./counted-dates";
import { loadNameUnderTimeNow } from "./name-under-time-now";
import { namesPassedDate, openDoseOfLaterDate } from "./named-slot";
import { openCountedDosesOf } from "./open-counted-doses";
import { clockAt } from "./planned-doses";
import { openRollingSlotsForSkip } from "./rolling-anchor";
import {
  loadAttributeMedication,
  resolveForcedSlotForWrite,
  resolveSlotForWriteByBand,
} from "./slot-upsert";

async function isAnswered(
  client: SlotWriteClient,
  { userId, medicationId }: { userId: string; medicationId: string },
  slot: Date,
): Promise<boolean> {
  const row = await client.medicationIntakeEvent.findFirst({
    where: {
      userId,
      medicationId,
      deletedAt: null,
      scheduledFor: slot,
      OR: [{ takenAt: { not: null } }, { skipped: true }],
    },
    select: { id: true },
  });
  return row !== null;
}

async function isMinuteOfTake(
  client: SlotWriteClient,
  { userId, medicationId }: { userId: string; medicationId: string },
  takenAt: Date,
): Promise<boolean> {
  const row = await client.medicationIntakeEvent.findFirst({
    where: {
      userId,
      medicationId,
      deletedAt: null,
      takenAt,
      scheduledFor: { not: takenAt },
    },
    select: { id: true },
  });
  return row !== null;
}

/**
 * The dose answered last, when the name is no date of the one plan there is: an
 * old picture's for that very dose, which had been open since a change.
 */
async function answeredUnderOldName(
  client: SlotWriteClient,
  input: Parameters<typeof openCountedDosesOf>[0],
  named: Date,
): Promise<Date | null> {
  const { userId, medicationId, userTz } = input;
  const [open, ...others] = await openCountedDosesOf(input);
  if (
    !open ||
    others.length > 0 ||
    named >= open.at ||
    clockAt(named, userTz) !== clockAt(open.at, userTz) ||
    daysBetween(named, open.at, userTz) % open.days === 0
  ) {
    return null;
  }
  const row = await client.medicationIntakeEvent.findFirst({
    where: {
      userId,
      medicationId,
      deletedAt: null,
      scheduledFor: { lt: named },
      OR: [{ takenAt: { gte: named } }, { skipped: true, autoMissed: false }],
    },
    orderBy: [{ scheduledFor: "desc" }, { id: "asc" }],
    select: { scheduledFor: true },
  });
  return row?.scheduledFor ?? null;
}

/**
 * The slot a skip, or a row without an outcome, belongs to when the client
 * names an instant: the slot at that instant, else the one whose band holds
 * it. Read against the plan that was live then, as a take is, so skipping
 * yesterday's dose after moving its time answers yesterday's dose.
 *
 * An app that no longer knows the slot of an old dose sends a skip with the
 * time of the tap. It is for the open dose of a plan counted from the last
 * one when that is the only dose open. With another one in its window it is
 * for neither: a dose skipped by mistake is not asked for again.
 */
export async function resolveNamedSlotForWrite(input: {
  userId: string;
  medicationId: string;
  userTz: string;
  instant: Date;
  /** A skip, not a row without an outcome: it may answer an older open dose. */
  skip?: boolean;
  now?: Date;
  client?: SlotWriteClient;
}): Promise<Date | null> {
  const { skip, ...rest } = input;
  const client = input.client ?? prisma;
  const instant = await loadNameUnderTimeNow(client, input, input.instant);
  const named = await resolveForcedSlotForWrite({
    ...rest,
    slotInstant: instant,
    asOf: instant,
  });
  if (named) return named;
  // The skip of a dose recorded at that very time, taken as needed, is for that
  // one: it answered the open weekly dose, or the daily one whose window held it.
  if (skip && (await isAnswered(client, input, instant))) return instant;
  // The later date of a plan that waits for a missed one: both are closed. On
  // the missed one the skip left the date it named open, and that was asked for.
  // Nor is a date the plan went past another one's: entered in one evening, the
  // second of two skipped weeks was taken for the first once more.
  const at = { ...rest, takenAt: input.now ?? new Date() };
  const since = skip ? await openDoseOfLaterDate(at, instant) : null;
  // No date of the plan: an old picture's, for the dose open since a change.
  if (since && isBetweenDates(since, instant, input.userTz)) return since.at;
  if (since || (skip && (await namesPassedDate(at, instant)))) return instant;
  const before = skip ? await answeredUnderOldName(client, at, instant) : null;
  if (before) return before;
  const { slotInstant: found } = await resolveSlotForWriteByBand({
    ...rest,
    takenAt: instant,
    skip,
  });
  // A plan counted from the last dose has a slot at each take, and that dose is
  // taken: on its minute the skip read as the answer of another one.
  const near =
    skip && found && (await isMinuteOfTake(client, input, found))
      ? null
      : found;
  if (!skip) return near;
  const loaded = await loadAttributeMedication({
    ...rest,
    client,
    asOf: instant,
  });
  if (!loaded) return near;
  const open = await openRollingSlotsForSkip(client, {
    ...rest,
    ...loaded,
    instant,
  });
  if (open.length === 0) return near;
  forgetSharedMinutes(near ? [near, ...open] : open);
  const isOpen = (at: Date) => open.some((o) => o.getTime() === at.getTime());
  if (near && !isOpen(near) && !(await isAnswered(client, input, near))) {
    return null;
  }
  return open.length === 1 ? open[0]! : null;
}
