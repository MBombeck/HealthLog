/**
 * A person's own export, back into the account it came from.
 *
 * The personal file leaves out what only a sync needs: which entries were
 * deleted, most ids the phone and the services know an entry by, and the row
 * ids, because the file may go into another account. Since v1.51.0 it holds
 * those of the medications and doses, as `syncIds`, which are read here alone. Into another account
 * that is right. Back into the same one it cost the person twice: the phone
 * sent every deleted entry again and it was stored again, and a dose the
 * phone still held for a medication was refused, because the medication had
 * a new id.
 *
 * So the account itself is asked, never the file alone:
 *
 *   - an entry that names a row the account holds (`ref`) keeps that row's id
 *     and the ids it was synced under ({@link recogniseEntries}), and a
 *     reading, which keeps its id anyway, the latter
 *     ({@link withStoredReadingIds}). Where the account can hold only one
 *     row in a place (a dose of a medication at a time, a cycle day, a
 *     reading of one source at an instant), the row in that place is the
 *     entry ({@link SLOTS});
 *   - a deletion mark stays, unless the file brings that entry back
 *     ({@link isDeletionMark}, {@link MARK_LEDGERS}; `restore-omitted.ts`
 *     carries the rows through the restore).
 *
 * Only rows of the account being restored are read. An id of another account
 * is treated like one that does not exist, and the entry gets a new id.
 * Nothing is matched by name: two medications may share one, and a dose on
 * the wrong medication is worse than one that is refused.
 */
import type { Prisma } from "@/generated/prisma/client";
import {
  SECTION_MODELS,
  SECTION_TABLES,
  type SectionKey,
  type SectionModel,
} from "@/lib/export/backup-section-models";
import type { RestoreSkipLog } from "@/lib/export/restore-skips";
import { isLegacyRmssdRow } from "@/lib/export/legacy-rmssd";
import { ownValue } from "@/lib/own-key";
import { SLEEP_RATING_TYPE } from "@/lib/sleep/rating-levels";
import type {
  BackupMeasurement,
  BackupPayload,
} from "@/lib/validations/backup";

type Tx = Prisma.TransactionClient;
type Raw = Readonly<Record<string, unknown>>;

const isRecord = (value: unknown): value is Raw =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Whether this is a personal file going back where it came from. An upload
 * into another account is marked as such, and that account is empty
 * (`restore-target.ts`). The server's own copies hold the deletions and the
 * ids themselves.
 */
export function isOwnExportInPlace(raw: Raw, retargeted: boolean): boolean {
  const manifest = ownValue(raw, "manifest");
  const documents = isRecord(manifest)
    ? ownValue(manifest, "documents")
    : undefined;
  return (
    !retargeted && isRecord(documents) && documents.included === "metadata-only"
  );
}

// ── Deletion marks ───────────────────────────────────────────────────────────

/** The rows of a table that are deletion marks, seen as `c`. */
export const isDeletionMark = "c.deleted_at IS NOT NULL";

/**
 * The tables whose every row is a mark, each with the table that holds the
 * entry while it is alive. Null where the mark speaks of no single entry.
 * `restore-deletion-marks-guard.test.ts` holds this to the schema.
 */
export const MARK_LEDGERS: Readonly<
  Partial<Record<SectionModel, SectionModel | null>>
> = {
  WorkoutTombstone: "Workout",
  MealImportKey: "MealEntry",
  LabResultImportKey: "LabResult",
  SyncExclusion: null,
};

/** A table whose marks wait, and how to tell them. */
export interface MarkedTable {
  table: string;
  /** Which of the account's rows, seen as `c`, wait. */
  rows: string;
  /** Not put back when this holds once the file is written. */
  unless?: string;
}

/** Every table among `emptied` that holds marks, by its columns. */
export function markedTables(
  emptied: ReadonlySet<string>,
  columnsOf: (table: string) => ReadonlySet<string>,
): MarkedTable[] {
  const marked: MarkedTable[] = [];
  for (const table of emptied) {
    if (columnsOf(table).has("deleted_at")) {
      marked.push({ table, rows: isDeletionMark });
    }
  }
  for (const [model, entry] of Object.entries(MARK_LEDGERS)) {
    const table = SECTION_TABLES[model as SectionModel];
    if (!emptied.has(table)) continue;
    marked.push({
      table,
      rows: "true",
      ...(entry && {
        unless: `EXISTS (SELECT 1 FROM ${SECTION_TABLES[entry]} e WHERE e.user_id = c.user_id AND e.source::text = c.source::text AND e.external_id = c.external_id)`,
      }),
    });
  }
  // The FHIR import notes every resource it took in, so only the note of a
  // record that is gone is a mark. The note of a live one stays with it.
  if (emptied.has("fhir_imported_resources")) {
    marked.push({
      table: "fhir_imported_resources",
      rows: `NOT EXISTS (SELECT 1 FROM medications e WHERE e.id = c.record_id) AND ${[
        "illness_episodes",
        "vaccination_records",
        "encounters",
      ]
        .map(
          (table) =>
            `NOT EXISTS (SELECT 1 FROM ${table} e WHERE e.id = c.record_id AND e.deleted_at IS NULL)`,
        )
        .join(" AND ")}`,
    });
  }
  // A mark cannot stand without the symptom it was recorded under. One the
  // phone brought after the download is not in the file; it stays for the
  // marks that need it.
  if (emptied.has("symptom_definitions")) {
    marked.push({
      table: "symptom_definitions",
      rows: "c.code IS NOT NULL AND EXISTS (SELECT 1 FROM symptom_events e WHERE e.definition_id = c.id AND e.deleted_at IS NOT NULL AND e.external_id IS NOT NULL)",
    });
  }
  return marked;
}

// ── The ids of what comes back ───────────────────────────────────────────────

/** What a source or a phone knows a row by, as the payload names it. */
interface StoredIdentity {
  id: string;
  /** What the row was found by. */
  foundBy: string;
  externalId: string | null;
  externalSource: string | null;
  idempotencyKey: string | null;
  hcRecordRefs: string[] | null;
}

type Entry = Record<string, unknown>;

/** A place the account can fill once, as SQL on `c` and from an entry. */
interface Slot {
  sql: string;
  of: (entry: Entry) => string | undefined;
}

/**
 * Where the database lets one live row stand for a thing, that row is the
 * entry even when it has another id by now: after an older file was restored,
 * the phone sent what that one lacked again. A day log has no id in the file
 * at all.
 */
const SLOTS: Readonly<Partial<Record<SectionKey, Slot>>> = {
  intakeEvents: {
    sql: `c.medication_id || ' ' || to_char(c.scheduled_for, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`,
    of: (entry) =>
      entry.medicationRef
        ? `${entry.medicationRef} ${new Date(String(entry.scheduledFor)).toISOString()}`
        : undefined,
  },
  cycleDayLogs: { sql: "c.date", of: (entry) => String(entry.date) },
};

const BATCH = 5_000;

/** The account's own rows that `by` names; a live one before a deleted one. */
async function storedIdentities(
  tx: Tx,
  ownerId: string,
  table: string,
  by: string,
  names: readonly string[],
): Promise<StoredIdentity[]> {
  const found: StoredIdentity[] = [];
  for (let at = 0; at < names.length; at += BATCH) {
    // `table` and `by` are literals of this file and of
    // `backup-section-models.ts`; a column the table does not have is null.
    found.push(
      ...(await tx.$queryRawUnsafe<StoredIdentity[]>(
        `SELECT c.id, ${by} AS "foundBy",
                to_jsonb(c)->>'external_id' AS "externalId",
                to_jsonb(c)->>'external_source' AS "externalSource",
                to_jsonb(c)->>'idempotency_key' AS "idempotencyKey",
                to_jsonb(c)->'hc_record_refs' AS "hcRecordRefs"
           FROM ${table} c
          WHERE c.user_id = $1 AND ${by} = ANY($2::text[])
          ORDER BY (to_jsonb(c)->>'deleted_at') IS NOT NULL, c.id`,
        ownerId,
        names.slice(at, at + BATCH),
      )),
    );
  }
  return found;
}

/** The entries of one part, each that the account holds with its ids. */
async function recognisePart(
  tx: Tx,
  ownerId: string,
  table: string,
  inFile: readonly Entry[],
  slot?: Slot,
): Promise<readonly Entry[]> {
  // What the file itself says a phone knows the entry by (`syncIds`).
  const entries = inFile.map((entry) =>
    isRecord(entry.syncIds) ? { ...entry.syncIds, ...entry } : entry,
  );
  const taken = new Set<unknown>();
  for (const entry of entries) {
    taken.add(entry.id).add(entry.externalId).add(entry.idempotencyKey);
  }
  const identities = new Map<Entry, Partial<StoredIdentity>>();
  const recognise = async (
    by: string,
    nameOf: (entry: Entry) => string | undefined,
  ) => {
    // A file that names one row twice: the first entry is that row.
    const named = new Map<string, Entry>();
    for (const entry of entries) {
      const name = nameOf(entry);
      if (entry.id !== undefined || identities.has(entry) || !name) continue;
      if (!named.has(name)) named.set(name, entry);
    }
    if (named.size === 0) return;
    const names = [...named.keys()];
    for (const row of await storedIdentities(tx, ownerId, table, by, names)) {
      const entry = named.get(row.foundBy);
      if (!entry || taken.has(row.id)) continue;
      named.delete(row.foundBy);
      taken.add(row.id);
      const identity: Partial<StoredIdentity> = { id: row.id };
      if (row.externalSource) identity.externalSource = row.externalSource;
      if (row.hcRecordRefs?.length) identity.hcRecordRefs = row.hcRecordRefs;
      // Two rows can share one while the other is deleted; once is enough.
      for (const key of ["externalId", "idempotencyKey"] as const) {
        if (row[key] === null || taken.has(row[key])) continue;
        taken.add(row[key]);
        identity[key] = row[key];
      }
      identities.set(entry, identity);
    }
  };
  await recognise("c.id", (entry) =>
    typeof entry.ref === "string" ? entry.ref : undefined,
  );
  if (slot) await recognise(slot.sql, slot.of);
  return entries.map((entry) => {
    const identity = identities.get(entry);
    if (!identity) return entry;
    const stated = Object.entries(entry).filter(([, v]) => v !== undefined);
    return { ...identity, ...Object.fromEntries(stated) };
  });
}

/**
 * The symptoms have neither id nor `ref` in the file. A built-in one is
 * unique by its code, one the person named is the one written at the same
 * millisecond, where that fits exactly one.
 */
async function recogniseSymptoms(
  tx: Tx,
  ownerId: string,
  definitions: BackupPayload["symptomDefinitions"],
): Promise<BackupPayload["symptomDefinitions"]> {
  if (definitions.every((definition) => definition.id)) return definitions;
  const stored = await tx.symptomDefinition.findMany({
    where: { userId: ownerId },
    select: { id: true, code: true, createdAt: true },
  });
  const keyOf = (row: { code?: string | null; createdAt: Date | string }) =>
    row.code ?? new Date(row.createdAt).toISOString();
  const only = <T>(rows: readonly T[]) =>
    rows.length === 1 ? rows[0] : undefined;
  return definitions.map((definition) => {
    const key = keyOf(definition);
    const twin = only(stored.filter((row) => keyOf(row) === key));
    return !definition.id &&
      twin &&
      only(definitions.filter((other) => keyOf(other) === key))
      ? { ...definition, id: twin.id }
      : definition;
  });
}

/**
 * "Delete all cycle data" leaves one instant on the cycle settings, which the
 * syncs are held against. The later of the account's and the file's counts.
 */
async function withCyclePurge(
  tx: Tx,
  ownerId: string,
  profile: BackupPayload["cycleProfile"],
): Promise<BackupPayload["cycleProfile"]> {
  if (!profile) return profile;
  const stored = await tx.cycleProfile.findUnique({
    where: { userId: ownerId },
    select: { dataDeletedAt: true },
  });
  const purged = stored?.dataDeletedAt;
  return purged && purged > new Date(profile.dataDeletedAt ?? 0)
    ? { ...profile, dataDeletedAt: purged.toISOString() }
    : profile;
}

/**
 * The mirrored doses that come back without their Apple Health id, because
 * neither the file nor the account has it any more: the next sync adds them a
 * second time, with the medication where that is gone too. A mirrored
 * medication without any dose cannot be told from one entered by hand.
 */
function recordLostMirrors(
  log: RestoreSkipLog,
  { medications, intakeEvents }: BackupPayload,
): void {
  const unknown = intakeEvents.filter(
    (dose) => dose.source === "APPLE_HEALTH" && !dose.id && !dose.externalId,
  );
  medications.forEach((medication, at) => {
    const links = unknown.filter((dose) =>
      dose.medicationRef
        ? dose.medicationRef === medication.ref
        : dose.medication === medication.name,
    ).length;
    if (links === 0) return;
    const key = ["medications", medication.ref ?? at].join(".");
    log.push({ catalogue: "mirroredMedication", key, links });
  });
}

/**
 * The payload to restore: for a person's own export going back in place, with
 * the ids the account holds its entries under. Before the first delete.
 */
export async function recogniseEntries(
  tx: Tx,
  ownerId: string,
  file: { payload: BackupPayload; streamed: { raw: Raw } },
  retargeted: boolean,
  log: RestoreSkipLog,
): Promise<BackupPayload> {
  const { payload } = file;
  if (!isOwnExportInPlace(file.streamed.raw, retargeted)) return payload;
  const recognised: Record<string, unknown> = {};
  for (const key of Object.keys(SECTION_MODELS) as SectionKey[]) {
    const entries: unknown = payload[key];
    if (!Array.isArray(entries)) continue;
    recognised[key] = await recognisePart(
      tx,
      ownerId,
      SECTION_TABLES[SECTION_MODELS[key][0]],
      entries as Entry[],
      SLOTS[key],
    );
  }
  const restored = {
    ...payload,
    ...recognised,
    symptomDefinitions: await recogniseSymptoms(
      tx,
      ownerId,
      payload.symptomDefinitions,
    ),
    cycleProfile: await withCyclePurge(tx, ownerId, payload.cycleProfile),
  } as BackupPayload;
  recordLostMirrors(log, restored);
  return restored;
}

// ── Readings ─────────────────────────────────────────────────────────────────

interface StoredReading {
  id: string;
  createdAt: Date;
  type: string;
  source: string;
  slot: string;
  externalId: string | null;
  aggregationProvenance: string | null;
  ingestTokenId: string | null;
}

/**
 * What the readings are synced under, in a table of its own until the
 * transaction ends: an account can hold more of them than this process can.
 */
export async function setAsideReadingIds(
  tx: Tx,
  ownerId: string,
): Promise<void> {
  await tx.$executeRaw`
    CREATE TEMP TABLE restore_reading_ids ON COMMIT DROP AS
    SELECT id, type::text, source::text,
           type || ' ' || source || ' ' || coalesce(sleep_stage::text, '') || ' ' || to_char(measured_at, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS slot,
           external_id, aggregation_provenance::text, ingest_token_id, created_at, false AS used
      FROM measurements
     WHERE user_id = ${ownerId} AND (external_id IS NOT NULL OR ingest_token_id IS NOT NULL)`;
  await tx.$executeRaw`CREATE INDEX ON restore_reading_ids (id)`;
  await tx.$executeRaw`CREATE INDEX ON restore_reading_ids (slot)`;
  await tx.$executeRaw`ANALYZE restore_reading_ids`;
}

const typeOf = (reading: BackupMeasurement) =>
  isLegacyRmssdRow(reading) ? "HRV_RMSSD" : reading.type;

/** The one place the account has for a reading, as the temp table writes it. */
const slotOf = (reading: BackupMeasurement) =>
  `${typeOf(reading)} ${reading.source ?? "MANUAL"} ${reading.sleepStage ?? ""} ${new Date(reading.measuredAt).toISOString()}`;

/**
 * A batch of the file's readings with what {@link setAsideReadingIds} kept of
 * them: of the row with the same id, type and source, else of the one in the
 * same place (type, source, sleep stage and instant, which the database holds
 * once). Each row is given out once. The person's own night ratings are left
 * to the key the restore gives them.
 */
export async function withStoredReadingIds(
  tx: Tx,
  batch: readonly BackupMeasurement[],
): Promise<BackupMeasurement[]> {
  const open = new Set(
    batch.filter((reading) => typeOf(reading) !== SLEEP_RATING_TYPE),
  );
  const stored = new Map<BackupMeasurement, StoredReading>();
  const take = async (
    by: "id" | "slot",
    nameOf: (reading: BackupMeasurement) => string | undefined,
  ) => {
    const named = new Map<string, BackupMeasurement>();
    for (const reading of open) {
      const name = nameOf(reading);
      if (name) named.set(name, reading);
    }
    if (named.size === 0) return;
    // `by` is one of the two literals above.
    const rows = await tx.$queryRawUnsafe<StoredReading[]>(
      `UPDATE restore_reading_ids SET used = true
        WHERE ${by} = ANY($1::text[]) AND NOT used
        RETURNING id, type, source, slot, external_id AS "externalId",
                  aggregation_provenance AS "aggregationProvenance",
                  ingest_token_id AS "ingestTokenId", created_at AS "createdAt"`,
      [...named.keys()],
    );
    for (const row of rows) {
      const reading = named.get(row[by]);
      if (
        reading &&
        row.type === typeOf(reading) &&
        row.source === (reading.source ?? "MANUAL")
      ) {
        stored.set(reading, row);
        open.delete(reading);
      }
    }
  };
  await take("id", (reading) => reading.id);
  await take("slot", slotOf);
  return batch.map((reading) => {
    const row = stored.get(reading);
    if (!row) return reading;
    return {
      ...reading,
      ingestTokenId: reading.ingestTokenId ?? row.ingestTokenId,
      // Whether the person deleted a night whole is read off when its stages
      // were written (`nightsDeletedByPerson`).
      createdAt: reading.createdAt ?? row.createdAt.toISOString(),
      ...(reading.externalId === undefined && {
        externalId: row.externalId,
        aggregationProvenance:
          row.aggregationProvenance as BackupMeasurement["aggregationProvenance"],
      }),
    };
  });
}
