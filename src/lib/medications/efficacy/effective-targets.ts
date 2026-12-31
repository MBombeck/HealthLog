/**
 * Which outcome metrics and lab markers a medication is read against, for the
 * effect tab and the doctor report.
 */
import { prisma } from "@/lib/db";
import {
  resolveMedicationTargets,
  type MedTarget,
  type MedTargetTier,
} from "@/lib/medications/med-target-map";

/**
 * Resolve the effective targets for a medication: the user's persisted
 * override wins (tier "override"); otherwise the derived ATC/name resolution.
 * Returns the tier + class provenance for the DTO alongside the target list.
 */
export async function resolveEffectiveTargets(med: {
  id: string;
  name: string;
  treatmentClass: string;
  atcCode: string | null;
}): Promise<{
  tier: MedTargetTier | "override" | "none";
  cls: string | null;
  targets: MedTarget[];
}> {
  const overrides = await prisma.medicationEfficacyTarget.findMany({
    where: { medicationId: med.id },
    orderBy: [{ primary: "desc" }, { createdAt: "asc" }],
    select: {
      measurementType: true,
      primary: true,
      biomarker: { select: { id: true, name: true } },
    },
  });
  const overrideTargets: MedTarget[] = [];
  for (const row of overrides) {
    if (row.measurementType) {
      overrideTargets.push({
        kind: "metric",
        measurementType: row.measurementType,
      });
    } else if (row.biomarker) {
      overrideTargets.push({
        kind: "lab",
        analyte: row.biomarker.name,
        label: row.biomarker.name,
        biomarkerId: row.biomarker.id,
      });
    }
  }
  if (overrideTargets.length > 0) {
    return { tier: "override", cls: null, targets: overrideTargets };
  }

  const derived = resolveMedicationTargets({
    name: med.name,
    treatmentClass: med.treatmentClass,
    atcCode: med.atcCode,
  });
  if (derived) {
    return {
      tier: derived.tier,
      cls: derived.cls,
      targets: [...derived.targets],
    };
  }
  return { tier: "none", cls: null, targets: [] };
}

/** Whether a medication has an effect view at all (`hasEffectTarget`). */
export async function hasEffectView(
  med: Parameters<typeof resolveEffectiveTargets>[0] & { oneShot: boolean },
): Promise<boolean> {
  return (
    !med.oneShot && (await resolveEffectiveTargets(med)).targets.length > 0
  );
}
