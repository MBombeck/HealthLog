/**
 * A booked visit's reminder — one row on the EXISTING engine, not a second one.
 *
 * A planned encounter mints exactly one `MeasurementReminder` with
 * `origin = ENCOUNTER`. No new queue, no new cron, no new notification event
 * type, no new preference key: the enum's own docblock states the rule, and an
 * appointment is a reminder with a date like every other reminder with a date.
 *
 * ── Why the row is shaped the way it is ─────────────────────────────────────
 *
 * `measurementType` is NULL, which is the engine's free-text arm: there is no
 * measurement that could satisfy "you have an appointment", so it resolves only
 * on an explicit satisfy. `intervalDays` and `rrule` are both NULL, which the
 * schema documents as a one-shot anchored on `anchorDate`.
 *
 * That last part carries a consequence worth stating rather than discovering:
 * `computeReminderNextDueAt` returns NULL when there is no cadence, so a
 * one-shot's first `nextDueAt` cannot come from it and is stamped here
 * directly. The same fact is what makes the never-nag property STRUCTURAL —
 * after the cron fires the row it calls that function to advance the slot, gets
 * NULL, and the reminder can never fire again. There is no guard enforcing
 * this and there should not be one; it is a property of having no cadence.
 *
 * ── When it nudges ──────────────────────────────────────────────────────────
 *
 * The day before at the hour of the visit, two hours before when the visit was
 * booked less than a day ahead, and not at all when even that has passed
 * ({@link appointmentReminderDue}). It was stamped on the visit itself, so the
 * nudge came minutes after the visit had begun. `anchorDate` stays the visit's
 * own time: the tick sends nothing once it has passed.
 *
 * ── One row per visit, ever ─────────────────────────────────────────────────
 *
 * Rescheduling re-anchors the existing row. It never mints a second, which is
 * why `Encounter.reminderId` is a single column and not a list. Deliberately NO
 * partial unique index enforces this: the COACH one is `WHERE origin = 'COACH'`
 * so ENCOUNTER rows do not inherit it, and a similar index here would break
 * anyone who books two appointments.
 *
 * ── The practice address is read, not copied ────────────────────────────────
 *
 * The practitioner's address is encrypted at rest (`locationEncrypted`), so
 * the reminder row carries no copy of it: `MeasurementReminder.location` stays
 * NULL on every ENCOUNTER row, and a re-anchor clears a copy an earlier release
 * wrote. The tick resolves the address from the visit's practitioner when it
 * builds the push ({@link appointmentReminderAddress}), which also means an
 * edit of the address reaches a nudge that is already booked.
 */
import type { Prisma, PrismaClient } from "@/generated/prisma/client";
import { ownedByActiveAccount } from "@/lib/account-deletion/active-account";
import { visitPath } from "@/lib/encounters/visit-links";
import { readPractitionerContact } from "@/lib/practitioners/dto";
import {
  computeReminderNextDueAt,
  type ReminderScheduleInput,
} from "@/lib/measurement-reminders/scheduling";
import { DEFAULT_TIMEZONE } from "@/lib/tz/format";
import { wallClockInTz, zonedWallClockToUtc } from "@/lib/tz/wall-clock";

/** What the reminder needs to know about the visit that owns it. */
export interface AppointmentReminderInput {
  userId: string;
  occurredAt: Date;
  /** Used as the label when present; the kind label is the fallback. */
  practitionerName: string | null;
  /** The fallback label when the visit names no practice. */
  kindLabel: string;
}

/** The local hour of an instant, for the row's `notifyHour`. */
export function appointmentNotifyHour(
  occurredAt: Date,
  timezone: string,
): number {
  const hour = new Intl.DateTimeFormat("en-GB", {
    timeZone: timezone,
    hour: "2-digit",
    hour12: false,
  }).format(occurredAt);
  const parsed = Number.parseInt(hour, 10);
  // `24` is a legal formatter output for midnight in some locales; the column
  // is 0–23 and midnight is 0.
  if (!Number.isFinite(parsed)) return 9;
  return parsed % 24;
}

const DAY_MS = 86_400_000;
const SHORT_NOTICE_LEAD_MS = 2 * 3_600_000;

/** When a visit's one nudge is due, null when it was booked too late for one. */
export function appointmentReminderDue(
  occurredAt: Date,
  timezone: string,
  now: Date,
): Date | null {
  if (occurredAt.getTime() - now.getTime() < DAY_MS) {
    const due = new Date(occurredAt.getTime() - SHORT_NOTICE_LEAD_MS);
    return due > now ? due : null;
  }
  const { year, month, day, hour, minute } = wallClockInTz(
    occurredAt,
    timezone,
  );
  // Day 0 is the last day of the month before.
  return zonedWallClockToUtc(
    { year, month, day: day - 1, hour, minute },
    timezone,
  );
}

/** The columns that place the nudge of a visit at `occurredAt`. */
function nudgeStamp(occurredAt: Date, timezone: string, now: Date) {
  const nextDueAt = appointmentReminderDue(occurredAt, timezone, now);
  return {
    anchorDate: occurredAt,
    notifyHour: appointmentNotifyHour(nextDueAt ?? occurredAt, timezone),
    nextDueAt,
  };
}

function reminderLabel(input: AppointmentReminderInput): string {
  return input.practitionerName?.trim() || input.kindLabel;
}

/**
 * Mint the one reminder a planned visit owns, inside the caller's transaction.
 *
 * Returns the row's id for `Encounter.reminderId`.
 */
export async function mintAppointmentReminder(
  tx: Prisma.TransactionClient,
  input: AppointmentReminderInput,
  timezone: string,
  now: Date,
): Promise<string> {
  const created = await tx.measurementReminder.create({
    data: {
      userId: input.userId,
      label: reminderLabel(input),
      // The free-text arm: nothing a person could measure satisfies this.
      measurementType: null,
      // Both NULL — a one-shot anchored on `anchorDate`.
      intervalDays: null,
      rrule: null,
      origin: "ENCOUNTER",
      // Stamped directly: see the note at the top of this file on why the
      // cadence helper cannot produce a one-shot's first slot.
      ...nudgeStamp(input.occurredAt, timezone, now),
    },
    select: { id: true },
  });
  return created.id;
}

/**
 * Move an existing appointment reminder to a new instant.
 *
 * Re-anchors and re-stamps the same row rather than minting a second, and
 * re-enables it: a visit that was cancelled and then rebooked should nudge
 * again, which is the whole reason the person moved the date. An edit that
 * leaves the date alone leaves the nudge alone: it may have gone out already.
 */
export async function reanchorAppointmentReminder(
  tx: Prisma.TransactionClient,
  reminderId: string,
  input: AppointmentReminderInput,
  timezone: string,
  now: Date,
): Promise<void> {
  const current = await tx.measurementReminder.findUniqueOrThrow({
    where: { id: reminderId },
    select: { anchorDate: true, enabled: true, deletedAt: true },
  });
  const sameDate =
    current.enabled &&
    current.deletedAt === null &&
    current.anchorDate?.getTime() === input.occurredAt.getTime();
  await tx.measurementReminder.update({
    where: { id: reminderId },
    data: {
      label: reminderLabel(input),
      // No readable copy of the address; clears one an earlier release wrote.
      location: null,
      ...(sameDate
        ? {}
        : {
            ...nudgeStamp(input.occurredAt, timezone, now),
            enabled: true,
            deletedAt: null,
          }),
    },
  });
}

/**
 * Give the visits booked before the nudge had a lead theirs, and those a
 * restore brings back from such a server. Their row is due at the visit
 * itself, which no stamp of this release is, so each is found once.
 */
export async function leadOldAppointmentReminders(
  prisma: PrismaClient,
  now: Date,
): Promise<void> {
  const old = await prisma.measurementReminder.findMany({
    where: ownedByActiveAccount({
      origin: "ENCOUNTER" as const,
      enabled: true,
      deletedAt: null,
      nextDueAt: {
        gt: now,
        equals: prisma.measurementReminder.fields.anchorDate,
      },
    }),
    select: {
      id: true,
      nextDueAt: true,
      user: { select: { timezone: true } },
    },
    take: 500,
  });
  for (const { id, nextDueAt, user } of old) {
    if (nextDueAt === null) continue;
    await prisma.measurementReminder.updateMany({
      where: { id, nextDueAt },
      data: nudgeStamp(nextDueAt, user.timezone || DEFAULT_TIMEZONE, now),
    });
  }
}

/**
 * Stop an appointment reminder without deleting it.
 *
 * A cancelled or missed appointment keeps its row so the history stays honest,
 * but must never nudge again. `enabled: false` is the engine's own master
 * switch and is distinct from the tombstone.
 */
export async function disableAppointmentReminder(
  tx: Prisma.TransactionClient,
  reminderId: string,
): Promise<void> {
  await tx.measurementReminder.update({
    where: { id: reminderId },
    data: { enabled: false, nextDueAt: null },
  });
}

/** Soft-delete the reminder alongside the visit that owns it. */
export async function deleteAppointmentReminder(
  tx: Prisma.TransactionClient,
  reminderId: string,
  at: Date,
): Promise<void> {
  await tx.measurementReminder.update({
    where: { id: reminderId },
    data: { deletedAt: at, enabled: false, nextDueAt: null },
  });
}

/**
 * What a one-shot appointment reminder's next slot becomes once it has fired.
 *
 * Exported for `__tests__/appointment-reminder.test.ts`, which proves the
 * never-nag property rather than asserting it in prose: the answer must be
 * NULL, and it must come from the same function the cron uses to advance a
 * reminder it has just fired.
 */
export function appointmentNextDueAfterFiring(
  reminder: Pick<
    ReminderScheduleInput,
    "intervalDays" | "rrule" | "anchorDate" | "notifyHour" | "createdAt"
  >,
  timezone: string,
  now: Date,
): Date | null {
  return computeReminderNextDueAt(
    { ...reminder, lastSatisfiedAt: null },
    timezone,
    now,
  );
}

/**
 * What the reminder tick reads beside an ENCOUNTER row: the live visit that
 * owns it, for the push's tap target ({@link appointmentReminderVisitPath}),
 * and its practitioner, to name the practice address.
 */
export const APPOINTMENT_REMINDER_ADDRESS_INCLUDE = {
  encounters: {
    where: { deletedAt: null },
    select: {
      id: true,
      userId: true,
      practitioner: {
        select: {
          userId: true,
          location: true,
          locationEncrypted: true,
        },
      },
    },
    take: 1,
  },
} as const;

/**
 * The address a reminder's push names. A checkup's own free-text `location`;
 * for an appointment, the owning visit's practitioner address, decrypted
 * here. Null when the visit names no practitioner of the same account. A
 * practitioner deleted from the address book is still the one the booked
 * visit is with, and the visit still shows it, so the reminder names it too.
 */
export function appointmentReminderAddress(reminder: {
  userId: string;
  origin: string;
  location: string | null;
  encounters?: ReadonlyArray<{
    userId: string;
    practitioner: {
      userId: string;
      location: string | null;
      locationEncrypted: Uint8Array | null;
    } | null;
  }>;
}): string | null {
  if (reminder.origin !== "ENCOUNTER") return reminder.location;
  const visit = reminder.encounters?.[0];
  const practitioner = visit?.practitioner;
  if (
    !visit ||
    !practitioner ||
    visit.userId !== reminder.userId ||
    practitioner.userId !== reminder.userId
  ) {
    return null;
  }
  return readPractitionerContact(
    practitioner.locationEncrypted,
    practitioner.location,
    "location",
  );
}

/**
 * Where an appointment's push opens: the visit itself.
 *
 * The nudge rides the checkup event type, whose default target is the bare
 * `/checkups` — the preventive-care tab, which never lists an appointment. A
 * checkup's push keeps that default (null here); an appointment's names its
 * visit, through the producer override `resolveTapPath` already honours.
 */
export function appointmentReminderVisitPath(reminder: {
  userId: string;
  origin: string;
  encounters?: ReadonlyArray<{ id: string; userId: string }>;
}): string | null {
  if (reminder.origin !== "ENCOUNTER") return null;
  const visit = reminder.encounters?.[0];
  if (!visit || visit.userId !== reminder.userId) return null;
  return visitPath(visit.id);
}
