/**
 * Whether the record takes blood-pressure medication now: an active
 * medication (`isMedicationActiveAt`) the person filed under blood pressure,
 * or whose ATC code or name belongs to an antihypertensive class. As-needed
 * medication counts too. It decides whether the stretch below the default
 * target band keeps its warning tone (`bpUnremarkable`), on every record: the
 * legend and the bar say so before a low reading is there.
 */
import { prisma } from "@/lib/db";
import { isMedicationActiveAt } from "@/lib/medications/medication-active";
import { resolveMedicationTargets } from "@/lib/medications/med-target-map";

/** One statement: the category comes joined, whatever the number of rows. */
export async function takesBpMedication(
  userId: string,
  timezone: string,
  now: Date = new Date(),
): Promise<boolean> {
  const medications = await prisma.$queryRaw<
    Array<{
      name: string;
      treatmentClass: string;
      atcCode: string | null;
      active: boolean;
      startsOn: Date | null;
      endsOn: Date | null;
      endedAt: Date | null;
      category: string | null;
    }>
  >`
    SELECT m.name, m.treatment_class::text AS "treatmentClass",
           m.atc_code AS "atcCode", m.active, m.starts_on AS "startsOn",
           m.ends_on AS "endsOn", m.ended_at AS "endedAt", c.category
    FROM medications m
    LEFT JOIN medication_categories c ON c.medication_id = m.id
    WHERE m.user_id = ${userId} AND m.active`;
  return medications.some(
    (med) =>
      isMedicationActiveAt(med, now, timezone) &&
      (med.category === "BLOOD_PRESSURE" ||
        resolveMedicationTargets(med)?.cls === "antihypertensive"),
  );
}
