/**
 * Whose each restored cycle day is: the person's, or Health Connect's.
 *
 * A file can carry a day under the wrong owner in two ways. Up to 1.50.2 a
 * restore wrote every Health Connect day back as a manual one, and a copy
 * taken afterwards says so. And up to 1.50.2 a day the person had added
 * something to stayed Health Connect's, so its next deletion on the phone took
 * their note along. Migration 0705 repairs the stored rows by the same rule,
 * and could read one more thing: the audit log names the days edited by hand.
 * A file does not carry it, so a day whose flow alone was corrected between a
 * wrong restore and this version goes back to Health Connect here.
 */
import type { MeasurementSource } from "@/generated/prisma/client";
import { resolveSensitiveFields } from "@/lib/cycle/dto";
import { hcCycleDetailFields } from "@/lib/cycle/health-connect-details";
import { CYCLE_SOURCES, enumOrNull } from "@/lib/cycle/restore-values";
import type { BackupPayload } from "@/lib/validations/backup";

type RestoredDay = BackupPayload["cycleDayLogs"][number];

export interface RestoredDayOwner {
  source: MeasurementSource;
  externalId: string | null;
  hcRecordRefs: string[];
}

/**
 * Whether a day holds anything Health Connect did not write. It writes a
 * day's flow, and the fields its detail records fill, which the day names in
 * `hcRecordRefs`; the rest came from the person.
 */
function holdsPersonsEntry(d: RestoredDay): boolean {
  const imported = new Set(
    (d.symptomSources ?? [])
      .filter((s) => s.source === "HEALTH_CONNECT")
      .map((s) => s.key),
  );
  const sensitive =
    d.sensitive && typeof d.sensitive === "object"
      ? d.sensitive
      : resolveSensitiveFields({
          sensitiveEncrypted: d.sensitiveEncrypted ?? null,
          sexualActivity: d.sexualActivity ?? false,
          protectedSex: d.protectedSex ?? null,
          pregnancyTest: d.pregnancyTest ?? null,
          progesteroneTest: d.progesteroneTest ?? null,
          contraceptive: d.contraceptive ?? null,
        });
  const phone = hcCycleDetailFields(d.hcRecordRefs);
  const { sexualActivity, protectedSex, ...otherSensitive } = sensitive;
  return (
    (d.symptomKeys ?? []).some((key) => !imported.has(key)) ||
    [
      d.note,
      d.notesEncrypted,
      d.temperatureExcluded,
      d.cervixPosition,
      d.cervixFirmness,
      d.cervixOpening,
      ...Object.values(otherSensitive),
      !phone.has("intermenstrualBleeding") && d.intermenstrualBleeding,
      !phone.has("basalBodyTempC") && d.basalBodyTempC,
      !phone.has("ovulationTest") && d.ovulationTest,
      !phone.has("cervicalMucus") && d.cervicalMucus,
      ...(phone.has("sexualActivity") ? [] : [sexualActivity, protectedSex]),
    ].some((value) => value != null && value !== false && value !== "")
  );
}

/**
 * The owner of every day in a file, in the file's order.
 *
 * A manual day is Health Connect's by one of three marks no manual day
 * carries by itself: a Health Connect record id, the id of a detail record
 * behind a field (a day the person takes over loses both, `claimChangedDay`),
 * or a deletion the phone reported. A record that has since
 * moved to another day names both days in such a file, and only one of them
 * can carry its id.
 */
export function restoredDayOwners(
  days: readonly RestoredDay[],
): RestoredDayOwner[] {
  const read = days.map((d) => {
    const source = enumOrNull(d.source, CYCLE_SOURCES) ?? "MANUAL";
    const externalId = d.externalId ?? null;
    const recordId =
      source === "MANUAL" && /^hc(cycle)?:/.test(externalId ?? "");
    const hcRecordRefs = d.hcRecordRefs ?? [];
    const detail =
      source === "MANUAL" && hcCycleDetailFields(hcRecordRefs).size > 0;
    return {
      source,
      externalId,
      hcRecordRefs,
      recordId,
      detail,
      deletedOnPhone:
        source === "MANUAL" &&
        d.deletedAt != null &&
        d.deletedAt === d.appleHealthDeletedAt,
      persons:
        (source === "HEALTH_CONNECT" || recordId || detail) &&
        d.deletedAt == null &&
        holdsPersonsEntry(d),
    };
  });
  const held = new Set(
    read
      .filter((d) => d.source === "HEALTH_CONNECT" && !d.persons)
      .map((d) => d.externalId),
  );
  return read.map((d) => {
    if (d.persons) {
      return { source: "MANUAL", externalId: null, hcRecordRefs: [] };
    }
    const { hcRecordRefs } = d;
    const moved = d.recordId && held.has(d.externalId);
    const externalId = moved ? null : d.externalId;
    return (d.recordId && !moved) || d.detail || d.deletedOnPhone
      ? { source: "HEALTH_CONNECT", externalId, hcRecordRefs }
      : { source: d.source, externalId, hcRecordRefs };
  });
}
