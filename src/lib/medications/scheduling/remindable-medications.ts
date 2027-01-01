/**
 * The medications a reminder may speak about: one read for the worker's tick
 * and for the check an admin runs by hand, so the two judge the same rows.
 */
import type { PrismaClient } from "@/generated/prisma/client";
import { OWNED_BY_ACTIVE_ACCOUNT } from "@/lib/account-deletion/active-account";
import { getEvent } from "@/lib/logging/context";
import { TRACKED_INTAKE_WHERE } from "@/lib/medications/intake-tracking";
import { MEDICATION_SCHEDULE_ORDER } from "@/lib/medications/read-order";
import { LIVE_ERA_REVISION_ARGS } from "@/lib/medications/scheduling/live-era";
import { SNOOZE_ANCHOR_INCLUDE } from "@/lib/medications/snooze-scope";
import { isModuleEnabled } from "@/lib/modules/gate";

/**
 * Every medication the tick may remind about, with its schedules, phase
 * config, live-era revisions and the owner's timezone and locale. With
 * `userId`, those of that one account.
 *
 * Active only. As-needed (PRN) medications never remind: they carry zero
 * schedules anyway (the per-schedule loop would be a no-op), but the explicit
 * predicate keeps them out of the tick's per-medication intake reads
 * entirely. A medication with intake tracking off keeps its schedule rows as
 * a record, so it is excluded explicitly: no reminder on any channel and no
 * missed-dose placeholder (#1033). And none whose account is pending
 * deletion: that record is frozen until it is erased or given back.
 *
 * Nor any of a person who switched the Medications module off: no reminder
 * and no missed-dose placeholder while it is off, as the mood reminder does
 * for the Mood module. One module read per owner per tick.
 */
export async function loadRemindableMedications(
  prisma: PrismaClient,
  userId: string | null = null,
) {
  const medications = await prisma.medication.findMany({
    where: {
      active: true,
      asNeeded: false,
      ...TRACKED_INTAKE_WHERE,
      ...OWNED_BY_ACTIVE_ACCOUNT,
      ...(userId ? { userId } : {}),
    },
    include: {
      schedules: {
        orderBy: MEDICATION_SCHEDULE_ORDER,
        omit: { lineId: false },
      },
      phaseConfig: true,
      scheduleRevisions: LIVE_ERA_REVISION_ARGS,
      // A dose that fell into a pause is not reminded once it is over.
      pauseEras: { select: { pausedAt: true, resumedAt: true } },
      ...SNOOZE_ANCHOR_INCLUDE,
      user: {
        select: {
          id: true,
          username: true,
          timezone: true,
          // Used to localise the reminder title / message / keyboard
          // labels per user. Null falls back to the app default.
          locale: true,
          // How the slot time is spelled (`slotClock`).
          timeFormat: true,
          dateFormat: true,
          // The snooze length the Telegram "Remind me later" button offers.
          notificationPrefs: true,
        },
      },
    },
  });
  const moduleOff = new Set<string>();
  for (const owner of new Set(medications.map((med) => med.user.id))) {
    if (!(await isModuleEnabled(owner, "medications"))) moduleOff.add(owner);
  }
  if (moduleOff.size > 0) {
    getEvent()?.addMeta(
      "medication_reminder.skipped_module_disabled",
      moduleOff.size,
    );
  }
  return medications.filter((med) => !moduleOff.has(med.user.id));
}
