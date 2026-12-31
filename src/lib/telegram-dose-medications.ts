/**
 * The medications the Telegram bot may offer a dose for or record one
 * against: the `/add` list, the "taken" keyword, and the reminder buttons.
 *
 * Active and with intake tracked, as every bot path has asked since #1033,
 * and two conditions the bot used to skip:
 *
 *   - The Medications module is on. With it off the web shows no medication
 *     surface and the reminder jobs send nothing, so the bot offers and books
 *     nothing either; re-enabling the module finds every row where it was.
 *   - The course has not ended on the person's clock (`isMedicationActiveAt`,
 *     the one active rule). The
 *     web card stops offering a dose then, and a dose booked through the bot
 *     after the end would take a unit off the stock. A course that has not
 *     started yet is left to the bot as before.
 *
 * A paused medication is `active: false` (pausing writes both), so the
 * `active` filter already keeps it out.
 */
import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { isModuleEnabled } from "@/lib/modules/gate";
import { TRACKED_INTAKE_WHERE } from "@/lib/medications/intake-tracking";
import { MEDICATION_WINDOW_SELECT } from "@/lib/medications/course-window";
import { isMedicationActiveAt } from "@/lib/medications/medication-active";
import { doseToOffer } from "@/lib/medications/plan-amount";
import { withRollingTakes } from "@/lib/medications/rolling-takes";
import {
  slotDosesAt,
  SLOT_DOSE_MEDICATION_SELECT,
} from "@/lib/medications/scheduling/slot-dose";
import { resolveSlotForWriteByBand } from "@/lib/medications/scheduling/slot-upsert";
import { slotDoseText } from "@/lib/medications/slot-dose-text";
import type { Locale } from "@/lib/i18n/config";
import { getServerTranslator } from "@/lib/i18n/server-translator";
import { DEFAULT_TIMEZONE } from "@/lib/tz/format";
import { NOT_MERGED_AWAY } from "@/lib/medications/merge/not-merged";

const DOSE_MEDICATION_SELECT = {
  id: true,
  name: true,
  dose: true,
  active: true,
  deliveryForm: true,
  appliedToSkin: true,
  ...MEDICATION_WINDOW_SELECT,
} as const;

function courseEnded(
  medication: {
    active: boolean;
    startsOn: Date | null;
    endsOn: Date | null;
    endedAt: Date | null;
  },
  timeZone: string | null,
  at: Date = new Date(),
): boolean {
  return !isMedicationActiveAt(medication, at, timeZone || DEFAULT_TIMEZONE);
}

/** Every medication the person may pick a dose from, by name. */
export async function listTelegramDoseMedications(
  userId: string,
  timeZone: string | null,
) {
  if (!(await isModuleEnabled(userId, "medications"))) return [];
  const medications = await prisma.medication.findMany({
    where: { userId, active: true, ...TRACKED_INTAKE_WHERE },
    select: DOSE_MEDICATION_SELECT,
    orderBy: [{ name: "asc" }, { id: "asc" }],
  });
  return medications.filter((m) => !courseEnded(m, timeZone));
}

/**
 * The medication `where` names, or null when the bot may not act on it. A
 * name can match an ended course beside the current one, so the course is
 * judged on every match. `at` is the moment the dose is for: a reminder's
 * button books its own slot, so the last evening dose of a course can still
 * be confirmed after midnight.
 */
export async function findTelegramDoseMedication(
  userId: string,
  timeZone: string | null,
  where: Prisma.MedicationWhereInput,
  at: Date = new Date(),
) {
  if (!(await isModuleEnabled(userId, "medications"))) return null;
  const medications = await prisma.medication.findMany({
    where: { ...where, userId, active: true, ...TRACKED_INTAKE_WHERE },
    select: DOSE_MEDICATION_SELECT,
    orderBy: { id: "asc" },
  });
  return medications.find((m) => !courseEnded(m, timeZone, at)) ?? null;
}

/**
 * The buttons of the `/add` list, one per row: each names the amount a tap on
 * it records, the one of the slot a dose taken now lands on
 * (`markMedicationTaken`), else the one a dose on no slot is booked with.
 */
export async function telegramDoseButtons(
  user: { id: string; timezone: string | null },
  locale: Locale,
  medications: readonly { id: string; name: string }[],
  callbackSuffix: string,
): Promise<Array<Array<{ text: string; callback_data: string }>>> {
  const { t } = getServerTranslator(locale);
  const tz = user.timezone || DEFAULT_TIMEZONE;
  const rows = await withRollingTakes(
    prisma,
    user.id,
    await prisma.medication.findMany({
      where: {
        userId: user.id,
        id: { in: medications.map((m) => m.id) },
        ...NOT_MERGED_AWAY,
      },
      select: SLOT_DOSE_MEDICATION_SELECT,
    }),
  );
  const buttons = [];
  for (const { id, name } of medications) {
    const row = rows.find((m) => m.id === id);
    if (!row) continue;
    const { slotInstant } = await resolveSlotForWriteByBand({
      userId: user.id,
      medicationId: id,
      userTz: tz,
      takenAt: new Date(),
    });
    const target = slotInstant
      ? {
          kind: "slot" as const,
          slotDose: slotDosesAt(row, tz, [slotInstant]).publish(slotInstant),
        }
      : { kind: "extra" as const };
    const offered = doseToOffer(target, {
      dose: row.dose,
      unitsPerDose: Number(row.unitsPerDose),
      schedules: row.schedules.map((s) => ({
        ...s,
        unitsPerDose: s.unitsPerDose === null ? null : Number(s.unitsPerDose),
      })),
    });
    const amount = slotDoseText(offered, t, locale);
    buttons.push([
      {
        text: amount ? `${name} (${amount})` : name,
        callback_data: `add:${id}${callbackSuffix}`,
      },
    ]);
  }
  return buttons;
}

/** The name an "OK" tap is answered with, tracked or not. */
export function visibleMedicationName(userId: string, medicationId: string) {
  return prisma.medication.findFirst({
    where: { id: medicationId, userId, ...NOT_MERGED_AWAY },
    select: { name: true },
  });
}
