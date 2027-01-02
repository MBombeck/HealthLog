/**
 * What a cycle day-log write does beside the row itself: the day's symptom
 * links, and whose the day is afterwards. Shared by the upsert
 * (`./day-log-write.ts`) and the PATCH route.
 */
import type { MeasurementSource, Prisma } from "@/generated/prisma/client";
import {
  afterPerson,
  DAY_FIELD_EMPTY,
  type DayField,
} from "@/lib/cycle/apple-health-marks";
import {
  dayLogSymptomInclude,
  toCycleDayLogDTO,
  type DayLogWithLinks,
} from "@/lib/cycle/dto";
import { prisma } from "@/lib/db";

type LinkDb = Pick<
  Prisma.TransactionClient,
  "cycleDayLog" | "cycleSymptom" | "cycleSymptomLink"
>;

/** A symptom selection carrying its catalog key + optional 1-4 severity. */
export interface SymptomSelection {
  key: string;
  severity?: number | null;
}

/**
 * Resolve catalog symptom keys → `{ key, id }`, dropping unknown keys
 * silently. Returns the pairs (not bare ids) so the caller can carry the
 * per-link severity through to the join write.
 */
export async function resolveSymptomIds(
  userId: string,
  keys: readonly string[],
  db: LinkDb = prisma,
): Promise<{ key: string; id: string }[]> {
  if (keys.length === 0) return [];
  const unique = Array.from(new Set(keys));
  // Catalog rows (userId null) plus this user's own custom symptoms.
  const rows = await db.cycleSymptom.findMany({
    where: {
      key: { in: unique },
      isActive: true,
      OR: [{ userId: null }, { userId }],
    },
    select: { id: true, key: true },
  });
  return rows.map((r) => ({ key: r.key, id: r.id }));
}

/**
 * Replace the symptom-link set for a day-log. Shared by the upsert helper
 * and the PATCH route so both resolve + write the join identically. Each
 * selection's optional 1-4 severity is persisted on the link (NULL = a
 * plain presence link).
 *
 * Source-aware (iOS #191): each link remembers the write it came from
 * (`CycleSymptomLink.source`).
 *   - An import's write (`APPLE_HEALTH`, `HEALTH_CONNECT`) sets only its own
 *     links: it removes those it no longer sends and adds the new ones, and a
 *     symptom the person logged by hand on that day stays as it is, even when
 *     the import names it too.
 *   - A hand-made write (`MANUAL`, the log-day sheet and the PATCH) sets the
 *     day's whole set, as the person sees it. A link it keeps unchanged keeps
 *     its source, so the import can still take it away later; one whose
 *     severity it changes becomes the person's own.
 */
export async function replaceSymptomLinks(
  userId: string,
  dayLogId: string,
  selections: readonly SymptomSelection[],
  source: MeasurementSource = "MANUAL",
  db: LinkDb = prisma,
): Promise<void> {
  const resolved = await resolveSymptomIds(
    userId,
    selections.map((s) => s.key),
    db,
  );
  // Map each resolved id back to its requested severity by key.
  const severityByKey = new Map(
    selections.map((s) => [
      s.key,
      typeof s.severity === "number" ? s.severity : null,
    ]),
  );
  const wanted = new Map(
    resolved.map(({ key, id }) => [id, severityByKey.get(key) ?? null]),
  );
  const existing = await db.cycleSymptomLink.findMany({
    where: { dayLogId },
    select: { symptomId: true, severity: true, source: true },
  });
  const imported = source !== "MANUAL";
  // An import only ever touches its own links.
  const ownLinks = imported
    ? existing.filter((l) => l.source === source)
    : existing;
  const gone = ownLinks
    .filter((l) => !wanted.has(l.symptomId))
    .map((l) => l.symptomId);
  if (gone.length > 0) {
    await db.cycleSymptomLink.deleteMany({
      where: { dayLogId, symptomId: { in: gone } },
    });
  }
  const held = new Map(existing.map((l) => [l.symptomId, l]));
  const fresh: { symptomId: string; severity: number | null }[] = [];
  for (const [symptomId, severity] of wanted) {
    const link = held.get(symptomId);
    if (!link) {
      fresh.push({ symptomId, severity });
      continue;
    }
    // A link of another source: the import leaves it alone.
    if (imported && link.source !== source) continue;
    if (link.severity === severity) continue;
    await db.cycleSymptomLink.update({
      where: { dayLogId_symptomId: { dayLogId, symptomId } },
      data: { severity, source },
    });
  }
  if (fresh.length > 0) {
    await db.cycleSymptomLink.createMany({
      data: fresh.map(({ symptomId, severity }) => ({
        dayLogId,
        symptomId,
        severity,
        source,
      })),
      skipDuplicates: true,
    });
  }
}

/** One day with its symptoms, as the DTO reads it. */
export const readDayWithLinks = (id: string, db: LinkDb = prisma) =>
  db.cycleDayLog.findUniqueOrThrow({
    where: { id },
    include: dayLogSymptomInclude,
  });

/** What a day tells the person, without the columns the server keeps for itself. */
function dayContent(row: DayLogWithLinks): string {
  const { symptoms, ...day } = toCycleDayLogDTO(row);
  return JSON.stringify({
    ...day,
    symptoms: symptoms.map((s) => `${s.key}:${s.severity ?? ""}`).sort(),
    cycleId: null,
    syncVersion: null,
    updatedAt: null,
  });
}

/**
 * Hand a day Health Connect or Apple Health wrote to the person who changed
 * it, and answer the day as it stands.
 *
 * Who owns a day is its `source`: the sync, the export import and the phone's
 * delete report write and remove `HEALTH_CONNECT` days only. A day the person
 * corrected, or added a note or a symptom to, is theirs from then on, as
 * `docs/integrations/health-connect.md` promises. The record ids go with it,
 * the day's own and those behind single fields (`hcRecordRefs`): they mean
 * nothing on a manual day, and a manual day that still carries one is how a
 * day restored under the wrong source is told apart (`restoredDayOwners`,
 * migration 0705).
 *
 * Call it after every write by the person, with the day as it read before:
 * the forms send every field, so only the comparison says whether anything
 * changed, and saving a form unchanged takes nothing over. `said` names what
 * the person stated outright, whatever the day already held: the one-tap
 * period start and end.
 *
 * On a day Apple Health wrote to, the marks of the fields the person left
 * alone stay (`apple-health-marks.ts`), so the next send keeps those up to
 * date and a deletion takes those back, and nothing else.
 *
 * A deleted day the person writes again is theirs whatever it held: it starts
 * empty, so nothing the deleted day held counts as emptied by them.
 */
export async function claimChangedDay(
  stored: DayLogWithLinks,
  db: LinkDb = prisma,
  said: readonly DayField[] = [],
) {
  const before = stored.deletedAt
    ? {
        ...stored,
        ...DAY_FIELD_EMPTY,
        sensitiveEncrypted: null,
        notesEncrypted: null,
        symptomLinks: [],
      }
    : stored;
  const after = await readDayWithLinks(stored.id, db);
  const synced =
    after.source === "HEALTH_CONNECT" || after.source === "APPLE_HEALTH";
  if (
    (!synced && !(after.hcRecordRefs ?? []).length) ||
    (said.length === 0 && dayContent(before) === dayContent(after))
  ) {
    return after;
  }
  await db.cycleDayLog.updateMany({
    where: { id: after.id, source: after.source },
    data: {
      ...(synced
        ? {
            source: "MANUAL",
            externalId: null,
            syncVersion: { increment: 1 },
          }
        : {}),
      hcRecordRefs: afterPerson(before, after, said),
    },
  });
  return readDayWithLinks(after.id, db);
}
