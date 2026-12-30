import type { PrismaClient } from "@/generated/prisma/client";

/**
 * "Later" on a sent check-up reminder: due again at `until`.
 *
 * Returns false and moves nothing when the check-up was done or skipped since
 * its last reminder went out. The message outlives the answer (a synced
 * reading does not remove it), and putting it off then would make a finished
 * check-up due again. Read from the ledger, whose rows carry when an answer
 * was written: a reading may be dated before the message it answers.
 */
export async function putOffCheckup(
  prisma: PrismaClient,
  reminder: { id: string; lastNotifiedAt: Date | null },
  until: Date,
): Promise<boolean> {
  if (reminder.lastNotifiedAt) {
    const answered = await prisma.measurementReminderEvent.findFirst({
      where: {
        reminderId: reminder.id,
        createdAt: { gt: reminder.lastNotifiedAt },
      },
      select: { id: true },
    });
    if (answered) return false;
  }
  await prisma.measurementReminder.update({
    where: { id: reminder.id },
    // Both cursors on one instant, as the check-up page's snooze writes them:
    // that is how the tick knows it comes back then, not in its own hour.
    data: { nextDueAt: until, snoozedUntil: until },
  });
  return true;
}
