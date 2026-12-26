/**
 * What "delete all cycle data" needs to know: whether anything is stored, and
 * what a sync may still bring back afterwards.
 *
 * The purge (`DELETE /api/cycle/all`) removes the rows outright and leaves no
 * tombstone, because a tombstone would keep the dated trace it exists to
 * remove. What stays is one instant, `CycleProfile.dataDeletedAt`. A source
 * is held against it only where that cannot cost a new entry:
 *
 *   - Health Connect says when a record was last changed. One unchanged since
 *     before the purge is an old one, whichever day it names
 *     ({@link predatesCyclePurge}).
 *   - Garmin and Oura are asked by the server every hour and repeat the days
 *     of the running cycle, so days before the purge day stay out
 *     (`createSubordinatePeriodDays`).
 *
 * The iPhone's and the app's own entries carry no such instant: `loggedAt` is
 * the day that was picked, not the moment of capture, so an old entry still
 * waiting on a phone looks exactly like a new one for a past day. It is
 * written; only the app can drop it from its queue. A file the person imports
 * is written too.
 */
import type { PrismaClient } from "@/generated/prisma/client";

import { pregnancyFieldsOf, type StoredPregnancyRow } from "./pregnancy-store";

/**
 * The next `dataDeletionMark`: now, or just past the previous mark when the
 * clock has not moved beyond it. Call it with the account row locked.
 */
export function nextDeletionMark(previous: Date | null, now: Date): Date {
  if (previous === null || previous < now) return now;
  return new Date(previous.getTime() + 1);
}

/** The account's `dataDeletionMark`, or null before the first deletion. */
export async function cycleDeletionMark(
  db: Pick<PrismaClient, "cycleProfile">,
  userId: string,
): Promise<Date | null> {
  const profile = await db.cycleProfile.findUnique({
    where: { userId },
    select: { dataDeletionMark: true },
  });
  return profile?.dataDeletionMark ?? null;
}

/**
 * The purge as a limit for a sync. One that lies ahead was written by a clock
 * that has since been set back; it says nothing about what came before, and
 * holding entries against it would drop new ones.
 */
export function purgeLimit(
  deletedAt: Date | null | undefined,
  now: Date = new Date(),
): Date | null {
  return deletedAt && deletedAt <= now ? deletedAt : null;
}

/** The limit a sync is held against, or null. */
export async function cycleDataDeletedAt(
  db: Pick<PrismaClient, "cycleProfile">,
  userId: string,
): Promise<Date | null> {
  const profile = await db.cycleProfile.findUnique({
    where: { userId },
    select: { dataDeletedAt: true },
  });
  return purgeLimit(profile?.dataDeletedAt);
}

/**
 * The record was last changed before the purge, so the purge covered it. A
 * record without that instant may be new and is not held back.
 */
export function predatesCyclePurge(
  lastModified: string | undefined,
  deletedAt: Date | null,
): boolean {
  if (deletedAt === null || lastModified === undefined) return false;
  return new Date(lastModified) <= deletedAt;
}

/**
 * Whether the record holds cycle data: a day, a cycle, a symptom of the
 * person's own, or a pregnancy or postpartum state. A day deleted on its own
 * counts, because it is stored with its note until its retention ends, and
 * this is the only way to have it gone before that.
 */
export async function hasStoredCycleData(
  db: Pick<PrismaClient, "cycleDayLog" | "menstrualCycle" | "cycleSymptom">,
  userId: string,
  profile: StoredPregnancyRow,
): Promise<boolean> {
  const state = pregnancyFieldsOf(profile);
  if (
    state.reproductiveState ||
    state.pregnancyStartDate ||
    state.pregnancyDueDate ||
    state.deliveryDate
  ) {
    return true;
  }
  const select = { id: true } as const;
  const found = await Promise.all([
    db.cycleDayLog.findFirst({ where: { userId }, select }),
    db.menstrualCycle.findFirst({ where: { userId }, select }),
    db.cycleSymptom.findFirst({ where: { userId }, select }),
  ]);
  return found.some((row) => row !== null);
}
