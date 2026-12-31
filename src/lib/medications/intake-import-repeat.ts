import { prisma } from "@/lib/db";
import {
  importRowInstant,
  type MedicationImportRow,
} from "@/lib/medications/intake-import-payload";

/**
 * Whether importing this list would store doses a second time.
 *
 * An earlier version read the rows in the server's zone. For a record in
 * another zone those doses still sit hours off, and the same list, now read in
 * the record's zone, does not recognise them. The doses themselves are the
 * evidence: a finished import job keeps no dose list. More than half of the
 * rows must stand at the server's reading, because the right time of one row
 * can be the old time of another (08:00 and 13:00 in New York), and at least
 * one must be missing at its right time, or the import adds nothing.
 */
export async function repeatsImportInServerZone(input: {
  recordUserId: string;
  medicationId: string;
  rows: readonly MedicationImportRow[];
  timeZone: string;
}): Promise<boolean> {
  const { recordUserId, medicationId, rows, timeZone } = input;
  const readings = rows.map((row) => ({
    right: importRowInstant(row, timeZone).getTime(),
    // No offset on purpose: this is how the earlier version read a row.
    old: new Date(`${row.datum}T${row.uhrzeit}`).getTime(),
  }));
  if (readings.every(({ right, old }) => right === old)) return false;

  const instants = new Set(readings.flatMap(({ right, old }) => [right, old]));
  const doses = await prisma.medicationIntakeEvent.findMany({
    where: {
      userId: recordUserId,
      medicationId,
      deletedAt: null,
      takenAt: { not: null },
      scheduledFor: { in: [...instants].map((at) => new Date(at)) },
    },
    select: { scheduledFor: true, source: true },
  });
  // A dose at its right time counts whoever recorded it: the import leaves it.
  const held = new Set(doses.map((dose) => dose.scheduledFor.getTime()));
  const imported = new Set(
    doses
      .filter((dose) => dose.source === "IMPORT")
      .map((dose) => dose.scheduledFor.getTime()),
  );
  return (
    readings.filter(({ old }) => imported.has(old)).length * 2 >
      readings.length && readings.some(({ right }) => !held.has(right))
  );
}
