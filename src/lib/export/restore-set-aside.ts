/**
 * What a restore must not lose although no copy holds it.
 *
 * A restore deletes the account's rows and writes the copy's in their place,
 * and the database takes every row that hangs off a deleted one along with
 * it. Most of those travel in the copy and come back with it. The ones named
 * in {@link KEPT_THROUGH_RESTORE} do not: a workout's GPS route and sample
 * series, the documents a share link names, and a few smaller ones. The copy
 * cannot put them back, and the copy taken before the restore cannot either,
 * so they are set aside before the first delete and put back under their
 * parent once it is there again.
 *
 * All of it happens inside the database and inside the restore's transaction.
 * The rows go into temporary tables that end with the transaction, so a
 * series never passes through this process, sealed columns stay the bytes
 * they are under whatever key wrote them, and a restore that fails leaves the
 * originals where they were.
 *
 * A row whose parent the copy does not hold goes with that parent: there is
 * nothing left for it to belong to. The restore dialog says so.
 *
 * Every other table the deletes reach is in {@link LET_GO_BY_RESTORE} with
 * its reason. `restore-keeps-what-it-replaces-guard.test.ts` derives the
 * tables from the schema and fails on one that is in neither.
 */
import type { Prisma } from "@/generated/prisma/client";

type Tx = Prisma.TransactionClient;

interface Parent {
  table: string;
  /** Holds for the account's own rows, seen as `p`; `$1` is the owner. */
  owned: string;
  /**
   * What is noted about each parent before the deletes, for the rows whose
   * return depends on the parent coming back the same, as one JSON value.
   */
  state?: string;
}

const PARENTS = {
  workouts: {
    table: "workouts",
    owned: "p.user_id = $1",
    // What the written paragraph is about (`workout-insight-generate.ts`).
    state:
      "jsonb_build_array(p.sport_type, p.started_at, p.ended_at, p.duration_sec, p.total_energy_kcal, p.total_distance_m, p.avg_heart_rate, p.max_heart_rate, p.min_heart_rate, p.step_count, p.elevation_m, p.pause_duration_sec, p.heart_rate_zones, p.metadata)",
  },
  medications: {
    table: "medications",
    owned: "p.user_id = $1",
    state: "jsonb_build_array(p.snoozed_until)",
  },
  documents: { table: "inbound_documents", owned: "p.user_id = $1" },
  coachMessages: {
    table: "coach_messages",
    owned:
      "p.conversation_id IN (SELECT id FROM coach_conversations WHERE user_id = $1)",
  },
} as const satisfies Record<string, Parent>;

type ParentKey = keyof typeof PARENTS;

interface KeptRows {
  table: string;
  /** The column naming the parent. */
  link: string;
  parent: ParentKey;
  /** A condition on the parent (`p`) as it is before the deletes. */
  onlyIf?: string;
  /** Put back only while the parent's noted state is what it was. */
  onlyUnchanged?: true;
  /** A further condition on the row (`c`) once the copy is written. */
  unless?: string;
  /** The row itself survives the delete and only loses its link. */
  relinkOnly?: true;
}

/** By `Model.field`, the way the schema names the reference. */
export const KEPT_THROUGH_RESTORE: Readonly<Record<string, KeptRows>> = {
  "WorkoutRoute.workoutId": {
    table: "workout_routes",
    link: "workout_id",
    parent: "workouts",
  },
  "WorkoutSamples.workoutId": {
    table: "workout_samples",
    link: "workout_id",
    parent: "workouts",
  },
  // Writing it again costs a model call. About other figures than the copy
  // brings back it would be wrong, so then it goes, as on an edit.
  "WorkoutInsight.workoutId": {
    table: "workout_insights",
    link: "workout_id",
    parent: "workouts",
    onlyUnchanged: true,
  },
  // With the paragraph: without the link the workout could be written about,
  // and paid for, a second time.
  "WorkoutInsightGenerationClaim.workoutId": {
    table: "workout_insight_generation_claims",
    link: "workout_id",
    parent: "workouts",
    onlyUnchanged: true,
    relinkOnly: true,
  },
  // Not for a document deleted since: a copy that brings it back must not put
  // it back in front of whoever holds the link.
  "ClinicianShareLinkDocument.documentId": {
    table: "clinician_share_link_documents",
    link: "document_id",
    parent: "documents",
    onlyIf: "p.deleted_at IS NULL",
  },
  "RecommendationFeedback.coachMessageId": {
    table: "recommendation_feedback",
    link: "coach_message_id",
    parent: "coachMessages",
  },
  // When the running snooze was set. The copy may bring back another snooze,
  // which this instant says nothing about.
  "MedicationSnooze.medicationId": {
    table: "medication_snoozes",
    link: "medication_id",
    parent: "medications",
    onlyUnchanged: true,
  },
  // A removed dose step stays removed for the phone that still holds it as a
  // pending upload, unless the copy brings that step back on purpose.
  "MedicationDoseChangeTombstone.medicationId": {
    table: "medication_dose_change_tombstones",
    link: "medication_id",
    parent: "medications",
    unless:
      "EXISTS (SELECT 1 FROM medication_dose_changes d WHERE d.medication_id = c.medication_id AND d.client_id = c.client_id)",
  },
};

/** Reached by the deletes, in no copy, and not kept, with the reason. */
export const LET_GO_BY_RESTORE: Readonly<Record<string, string>> = {
  "User.environmentActiveHomeId":
    "The restore sets it to the home the copy marks as active.",
  "MedicationIntakeReplacedOutcome.intakeEventId":
    "Answers requests already on their way about a dose as it was; the restore replaces the dose, and a request repeated later is judged as a new one.",
  "TelegramReminderMessage.medicationId":
    "Message ids for tidying up a sent reminder, which speaks of doses the restore replaces.",
  "TelegramReminderMessage.scheduleId":
    "Message ids for tidying up a sent reminder, which speaks of a schedule the restore replaces.",
  "MedicationIntakeImportJob.medicationId":
    "A dose import in progress or its counts; going on with it would add doses to the restored record.",
  "DocumentSourceAlias.documentId":
    "Written again when the next import run meets the same bytes.",
  "DocumentThumbnail.documentId":
    "Rendered again from the document when it is next shown.",
  "DocumentThumbnailFailure.documentId":
    "Written again if the restored document cannot be rendered either.",
  "DocumentAiRun.documentId":
    "A ticket for a background read of the document as it was, deleted an hour after it finishes.",
};

const kept = Object.values(KEPT_THROUGH_RESTORE);
const parentKeys = Object.keys(PARENTS) as ParentKey[];
const keptTable = (rows: KeptRows) => `restore_kept_${rows.table}`;
const stateTable = (parent: Parent) => `restore_state_${parent.table}`;

// Every name spliced below is a literal of this file; the values are bound.

/** Before the first delete. */
export async function setAsideKeptRows(tx: Tx, ownerId: string): Promise<void> {
  for (const key of parentKeys) {
    const parent: Parent = PARENTS[key];
    // Nothing can be added under a locked parent, so a route a phone sends
    // now waits for the restore instead of going down with the delete.
    // Counted, so the answer is one row however many parents there are.
    await tx.$executeRawUnsafe(
      `SELECT count(*) FROM (SELECT 1 FROM ${parent.table} p WHERE ${parent.owned} FOR UPDATE) l`,
      ownerId,
    );
    if (parent.state === undefined) continue;
    await tx.$executeRawUnsafe(
      `CREATE TEMP TABLE ${stateTable(parent)} (id text, state jsonb) ON COMMIT DROP`,
    );
    await tx.$executeRawUnsafe(
      `INSERT INTO ${stateTable(parent)} SELECT p.id, ${parent.state} FROM ${parent.table} p WHERE ${parent.owned}`,
      ownerId,
    );
  }
  await tx.$executeRawUnsafe(
    "CREATE TEMP TABLE restore_workout_keys (id text, source text, external_id text) ON COMMIT DROP",
  );
  await tx.$executeRaw`
    INSERT INTO restore_workout_keys
    SELECT id, source::text, external_id FROM workouts WHERE user_id = ${ownerId}`;
  for (const rows of kept) {
    const parent = PARENTS[rows.parent];
    await tx.$executeRawUnsafe(
      `CREATE TEMP TABLE ${keptTable(rows)} (LIKE ${rows.table}) ON COMMIT DROP`,
    );
    await tx.$executeRawUnsafe(
      `INSERT INTO ${keptTable(rows)} SELECT c.* FROM ${rows.table} c JOIN ${parent.table} p ON p.id = c.${rows.link} WHERE ${parent.owned} AND ${rows.onlyIf ?? "true"} FOR UPDATE OF c`,
      ownerId,
    );
  }
}

/**
 * Where a parent came back under another id. A person's own export names no
 * workout ids and gives medications new ones; a workout is then the one with
 * the same source key, a medication the one written for the same entry.
 */
async function followParents(
  tx: Tx,
  ownerId: string,
  medicationIds: ReadonlyMap<string, string>,
): Promise<void> {
  await tx.$executeRawUnsafe(
    "CREATE TEMP TABLE restore_moved (parent text, old_id text, new_id text) ON COMMIT DROP",
  );
  await tx.$executeRaw`
    INSERT INTO restore_moved
    SELECT 'workouts', k.id, w.id
      FROM restore_workout_keys k
      JOIN workouts w ON w.user_id = ${ownerId}
       AND w.source::text = k.source AND w.external_id = k.external_id
     WHERE NOT EXISTS (SELECT 1 FROM workouts s WHERE s.id = k.id)
       AND NOT EXISTS (SELECT 1 FROM restore_workout_keys o WHERE o.id = w.id)`;
  const moved = [...medicationIds].filter(([from, to]) => from !== to);
  if (moved.length > 0) {
    await tx.$executeRaw`
      INSERT INTO restore_moved
      SELECT 'medications', m.old_id, m.new_id
        FROM unnest(${moved.map(([from]) => from)}::text[], ${moved.map(([, to]) => to)}::text[]) AS m(old_id, new_id)`;
  }
  const follow = (table: string, column: string, parent: Parent) =>
    tx.$executeRawUnsafe(
      `UPDATE ${table} c SET ${column} = m.new_id FROM restore_moved m WHERE m.parent = $1 AND m.old_id = c.${column}`,
      parent.table,
    );
  for (const rows of kept) {
    await follow(keptTable(rows), rows.link, PARENTS[rows.parent]);
  }
  for (const key of parentKeys) {
    const parent: Parent = PARENTS[key];
    if (parent.state !== undefined) {
      await follow(stateTable(parent), "id", parent);
    }
  }
}

/** After the copy is written. */
export async function putBackKeptRows(
  tx: Tx,
  ownerId: string,
  medicationIds: ReadonlyMap<string, string>,
): Promise<void> {
  await followParents(tx, ownerId, medicationIds);
  for (const rows of kept) {
    const parent: Parent = PARENTS[rows.parent];
    const where = [`p.id = c.${rows.link}`, parent.owned];
    if (rows.onlyUnchanged) {
      where.push(
        `EXISTS (SELECT 1 FROM ${stateTable(parent)} s WHERE s.id = p.id AND s.state = ${parent.state})`,
      );
    }
    if (rows.unless) where.push(`NOT ${rows.unless}`);
    const from = `FROM ${keptTable(rows)} c, ${parent.table} p WHERE ${where.join(" AND ")}`;
    await tx.$executeRawUnsafe(
      rows.relinkOnly
        ? `UPDATE ${rows.table} t SET ${rows.link} = c.${rows.link} ${from} AND t.id = c.id`
        : `INSERT INTO ${rows.table} SELECT c.* ${from} ON CONFLICT DO NOTHING`,
      ownerId,
    );
  }
}
