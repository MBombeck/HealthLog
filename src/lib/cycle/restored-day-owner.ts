/**
 * Whose each restored cycle day is: the person's, or Health Connect's.
 *
 * A file can carry a day under the wrong owner in two ways. Up to 1.50.2 a
 * restore wrote every Health Connect day back as a manual one, and a copy
 * taken afterwards says so. And up to 1.50.2 a day the person had added
 * something to stayed Health Connect's, so its next deletion on the phone took
 * their note along. Migration 0586 repairs the stored rows by the same rule,
 * and could read one more thing: the audit log names the days edited by hand.
 * A file does not carry it, so a day whose flow alone was corrected between a
 * wrong restore and this version goes back to Health Connect here.
 */
import type { MeasurementSource } from "@/generated/prisma/client";
import { resolveSensitiveFields } from "@/lib/cycle/dto";
import { CYCLE_SOURCES, enumOrNull } from "@/lib/cycle/restore-values";
import type { BackupPayload } from "@/lib/validations/backup";

type RestoredDay = BackupPayload["cycleDayLogs"][number];

export interface RestoredDayOwner {
  source: MeasurementSource;
  externalId: string | null;
}

/**
 * Whether a day holds anything Health Connect never writes. It writes a day's
 * flow and nothing else, so the rest came from the person.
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
  return (
    (d.symptomKeys ?? []).some((key) => !imported.has(key)) ||
    [
      d.note,
      d.notesEncrypted,
      d.intermenstrualBleeding,
      d.basalBodyTempC,
      d.temperatureExcluded,
      d.ovulationTest,
      d.cervicalMucus,
      d.cervixPosition,
      d.cervixFirmness,
      d.cervixOpening,
      ...Object.values(sensitive),
    ].some((value) => value != null && value !== false && value !== "")
  );
}

/**
 * The owner of every day in a file, in the file's order.
 *
 * A manual day is Health Connect's by one of two marks no manual day carries
 * by itself: a Health Connect record id (a day the person takes over loses it,
 * `claimChangedDay`), or a deletion the phone reported. A record that has since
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
    return {
      source,
      externalId,
      recordId,
      deletedOnPhone:
        source === "MANUAL" &&
        d.deletedAt != null &&
        d.deletedAt === d.appleHealthDeletedAt,
      persons:
        (source === "HEALTH_CONNECT" || recordId) &&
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
    if (d.persons) return { source: "MANUAL", externalId: null };
    const moved = d.recordId && held.has(d.externalId);
    const externalId = moved ? null : d.externalId;
    return (d.recordId && !moved) || d.deletedOnPhone
      ? { source: "HEALTH_CONNECT", externalId }
      : { source: d.source, externalId };
  });
}
