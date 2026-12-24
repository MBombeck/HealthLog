/**
 * Resolve a person's check-ups against what their record holds now.
 *
 * The `reminder-satisfy` worker runs it a few seconds after any ingest. A
 * single entry made by hand runs it before it answers (`satisfyAfterEntry`):
 * the page refetches its due counts the moment the save returns, and a
 * check-up resolved later stayed "due" on screen for the measurement that had
 * just answered it.
 */
import type { MeasurementType, PrismaClient } from "@/generated/prisma/client";
import { prisma as defaultPrisma } from "@/lib/db";
import { enqueueReminderSatisfy } from "@/lib/jobs/reminder-satisfy";
import { getEvent } from "@/lib/logging/context";
import { fireAndForget } from "@/lib/logging/fire-and-forget";
import { findSatisfyingEvent } from "@/lib/measurement-reminders/resolve";
import { satisfyReminder } from "@/lib/measurement-reminders/satisfy";
import { isModuleEnabled } from "@/lib/modules/gate";
import { moduleForMeasurementType } from "@/lib/modules/measurement-scope";
import type { ModuleKey } from "@/lib/modules/registry";
import { DEFAULT_TIMEZONE } from "@/lib/tz/format";

/**
 * The toggleable module a reminder's `measurementType` belongs to, from the
 * one ownership table (`measurement-scope.ts`): glucose and ketones, sleep,
 * the mental-wellbeing screenings. A reminder of such a type falls silent
 * the moment its module is off. A core vital (weight, blood pressure, pulse,
 * body composition) and a free-text checkup (`null` type) have no module
 * and dispatch regardless: disabling a module never silences them.
 */
export function reminderModule(type: MeasurementType | null): ModuleKey | null {
  return type === null ? null : moduleForMeasurementType(type);
}

export interface SatisfyDueSummary {
  candidatesScanned: number;
  satisfied: number;
  skippedModuleDisabled: number;
  skippedNoEvent: number;
  failed: number;
}

/**
 * Run every live reminder of the account through the matcher the cron uses.
 * Forward-only `satisfyReminder` makes a second run, and the trailing cron
 * poll, converge without double-stamping. One reminder that fails is counted
 * and never costs the others.
 */
export async function satisfyDueReminders(
  prisma: PrismaClient,
  userId: string,
  moduleGate: typeof isModuleEnabled = isModuleEnabled,
): Promise<SatisfyDueSummary> {
  const summary: SatisfyDueSummary = {
    candidatesScanned: 0,
    satisfied: 0,
    skippedModuleDisabled: 0,
    skippedNoEvent: 0,
    failed: 0,
  };

  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { timezone: true },
  });
  const timezone = user?.timezone || DEFAULT_TIMEZONE;

  const reminders = await prisma.measurementReminder.findMany({
    where: { userId, deletedAt: null, enabled: true },
  });

  for (const reminder of reminders) {
    summary.candidatesScanned += 1;
    try {
      const gatedModule = reminderModule(reminder.measurementType);
      if (gatedModule !== null && !(await moduleGate(userId, gatedModule))) {
        summary.skippedModuleDisabled += 1;
        continue;
      }

      const satisfiedAt = await findSatisfyingEvent(prisma, userId, reminder);
      if (!satisfiedAt) {
        summary.skippedNoEvent += 1;
        continue;
      }

      const result = await satisfyReminder(
        prisma,
        reminder,
        timezone,
        satisfiedAt,
        reminder.measurementType !== null ? "auto_measurement" : "auto_lab",
      );
      if (result.satisfied) {
        summary.satisfied += 1;
        getEvent()?.addMeta(
          "measurement_reminder.satisfied_eventful",
          reminder.id,
        );
      } else {
        // Forward-only no-op: the cron or an earlier run already advanced
        // this row past the event.
        summary.skippedNoEvent += 1;
      }
    } catch (err: unknown) {
      summary.failed += 1;
      const message = err instanceof Error ? err.message : String(err);
      getEvent()?.addWarning(
        `reminder-satisfy per-reminder resolve failed for ${reminder.id}: ${message}`,
      );
    }
  }
  return summary;
}

/**
 * After an entry made by hand is stored: resolve the check-ups before the
 * answer goes out, and leave the rest of the job (the Coach's context cues,
 * the retry) to the worker. A failure here never fails the save.
 */
export async function satisfyAfterEntry(userId: string): Promise<void> {
  try {
    await satisfyDueReminders(defaultPrisma, userId);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    getEvent()?.addWarning(`reminder satisfy on entry failed: ${message}`);
  }
  // The worker's own cron tick picks up a job the queue did not take.
  fireAndForget(() => enqueueReminderSatisfy(userId), {
    action: "reminder.satisfy.enqueue",
  });
}
