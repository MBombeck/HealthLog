/**
 * Whether the record takes blood-pressure medication now: an active
 * medication (`medicationActiveWhere`) the person filed under blood pressure,
 * or whose ATC code or name belongs to an antihypertensive class. As-needed
 * medication counts too. It decides whether a reading below the default
 * target band keeps its warning tone (`bpUnremarkable`).
 */
import { prisma } from "@/lib/db";
import { getMedicationCategories } from "@/lib/medication-category";
import { medicationActiveWhere } from "@/lib/medications/medication-active";
import { resolveMedicationTargets } from "@/lib/medications/med-target-map";
import { userDayKey } from "@/lib/tz/format";

export async function takesBpMedication(
  userId: string,
  timezone: string,
  now: Date = new Date(),
): Promise<boolean> {
  const medications = await prisma.medication.findMany({
    where: {
      userId,
      ...medicationActiveWhere(now, userDayKey(now, timezone)),
    },
    select: { id: true, name: true, treatmentClass: true, atcCode: true },
    orderBy: { id: "asc" },
  });
  if (
    medications.some(
      (med) => resolveMedicationTargets(med)?.cls === "antihypertensive",
    )
  ) {
    return true;
  }
  const categories = await getMedicationCategories(
    medications.map((med) => med.id),
  );
  return Object.values(categories).includes("BLOOD_PRESSURE");
}
