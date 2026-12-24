/**
 * `DELETE /api/medications/{id}` from an iPhone app that means "archive".
 *
 * Every app build up to {@link LAST_APP_ARCHIVING_BY_DELETE} archives with
 * that call, tells the person the history is kept, and undoes it with
 * `PUT { active: true }`. It has no way to delete a medication, so from those
 * builds the call is an archive, never a delete.
 */
import { auditLog } from "@/lib/auth/audit";
import { clientBuildOf } from "@/lib/http/deprecation";
import { annotate } from "@/lib/logging/context";
import { findMedicationForEdit } from "@/lib/medications/update-medication/preflight";
import {
  updateMedication,
  type MedicationEditOutcome,
} from "@/lib/medications/update-medication/update-medication";
import { compareSemver } from "@/lib/version/compare-semver";

const LAST_APP_ARCHIVING_BY_DELETE = "1.7.3";

/**
 * The app itself (`HealthLog-iOS/<version> (<bundle id>)`), not its
 * connection probes (`HealthLog-iOS-Settings/1`, `HealthLog-iOS-Onboarding/1`).
 */
const IOS_APP = /^HealthLog-iOS(?![\w-])/;

/**
 * Whether this client's DELETE means archive. An app whose version does not
 * read as plain numbers counts as an older one: archiving can be undone.
 */
export function archivesByDelete(userAgent: string | null): boolean {
  if (!userAgent || !IOS_APP.test(userAgent)) return false;
  const version = /^ios\/(\d+(?:\.\d+)*)$/.exec(
    clientBuildOf(userAgent) ?? "",
  )?.[1];
  return (
    version === undefined ||
    compareSemver(version, LAST_APP_ARCHIVING_BY_DELETE) <= 0
  );
}

/**
 * Archive through the edit the web's pause switch sends. A medication already
 * inactive stays as it is, so a replayed call changes nothing. Null when the
 * medication is gone.
 */
export async function archiveForOlderApp(
  input: Omit<Parameters<typeof updateMedication>[0], "existing" | "data"> & {
    userAgent: string | null;
  },
): Promise<MedicationEditOutcome | { ok: true } | null> {
  const { userAgent, ...edit } = input;
  const existing = await findMedicationForEdit(edit.id);
  if (!existing) return null;
  if (!existing.active) return { ok: true };

  const outcome = await updateMedication({
    ...edit,
    existing,
    data: { active: false },
  });
  if (!outcome.ok) return outcome;

  const client = clientBuildOf(userAgent);
  await auditLog("medication.delete.archived", {
    userId: edit.user.id,
    ipAddress: edit.ipAddress,
    details: { medicationId: edit.id, name: existing.name, client },
  });
  annotate({
    action: {
      name: "medication.delete.archived",
      entity_type: "medication",
      entity_id: edit.id,
    },
    meta: { client_build: client },
  });
  return outcome;
}
