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
 * nothing left for it to belong to. The restore dialog says so before, and the
 * result counts each kind afterwards ({@link KeptRows.lost}).
 *
 * Every other table the deletes reach is in {@link LET_GO_BY_RESTORE} with
 * its reason. `restore-keeps-what-it-replaces-guard.test.ts` derives the
 * tables from the schema and fails on one that is in neither.
 */
import type { MeasurementSource, Prisma } from "@/generated/prisma/client";
import {
  recordLost,
  type LostKind,
  type RestoreSkipLog,
} from "@/lib/export/restore-skips";
import { workoutSessionKey } from "@/lib/measurements/pick-canonical-workout-rows";
import {
  readAppleHealthSessionRows,
  type WorkoutSession,
} from "@/lib/workouts/export-healthkit-twins";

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
  /**
   * How the result names the ones that could not be put back. Absent only
   * where the row itself survives.
   */
  lost?: LostKind;
  /**
   * Count only the ones without a parent: for the others the copy itself says
   * something newer about the same thing.
   */
  lostWithoutParentOnly?: true;
}

/** By `Model.field`, the way the schema names the reference. */
export const KEPT_THROUGH_RESTORE: Readonly<Record<string, KeptRows>> = {
  "WorkoutRoute.workoutId": {
    table: "workout_routes",
    lost: "workoutRoute",
    link: "workout_id",
    parent: "workouts",
  },
  "WorkoutSamples.workoutId": {
    table: "workout_samples",
    lost: "workoutSamples",
    link: "workout_id",
    parent: "workouts",
  },
  // Writing it again costs a model call. About other figures than the copy
  // brings back it would be wrong, so then it goes, as on an edit.
  "WorkoutInsight.workoutId": {
    table: "workout_insights",
    lost: "workoutInsight",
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
    lost: "sharedDocument",
    link: "document_id",
    parent: "documents",
    onlyIf: "p.deleted_at IS NULL",
  },
  "RecommendationFeedback.coachMessageId": {
    table: "recommendation_feedback",
    lost: "coachRating",
    link: "coach_message_id",
    parent: "coachMessages",
  },
  // When the running snooze was set. The copy may bring back another snooze,
  // which this instant says nothing about.
  "MedicationSnooze.medicationId": {
    table: "medication_snoozes",
    lost: "medicationSnooze",
    lostWithoutParentOnly: true,
    link: "medication_id",
    parent: "medications",
    onlyUnchanged: true,
  },
  // A removed dose step stays removed for the phone that still holds it as a
  // pending upload, unless the copy brings that step back on purpose.
  "MedicationDoseChangeTombstone.medicationId": {
    table: "medication_dose_change_tombstones",
    lost: "removedDoseStep",
    lostWithoutParentOnly: true,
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
    "CREATE TEMP TABLE restore_workout_keys (id text, source text, external_id text, sport_type text, started_at timestamp(3), duration_sec int, metadata jsonb) ON COMMIT DROP",
  );
  await tx.$executeRaw`
    INSERT INTO restore_workout_keys
    SELECT id, source::text, external_id, sport_type, started_at, duration_sec, metadata FROM workouts WHERE user_id = ${ownerId}`;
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
 * workout ids and gives medications and lab results new ones; a workout is then
 * the one with the same source key, the others (`idsByTable`) the ones written
 * for the same entry.
 */
export async function followParents(
  tx: Tx,
  ownerId: string,
  idsByTable: Readonly<Record<string, ReadonlyMap<string, string>>>,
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
  for (const [table, ids] of Object.entries(idsByTable)) {
    const moved = [...ids].filter(([from, to]) => from !== to);
    if (moved.length === 0) continue;
    await tx.$executeRaw`
      INSERT INTO restore_moved
      SELECT ${table}, m.old_id, m.new_id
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

/** The rows put back, all of them or only those of the parents in `$2`. */
async function putBack(
  tx: Tx,
  ownerId: string,
  rows: KeptRows,
  onlyUnder?: readonly string[],
): Promise<number> {
  const parent: Parent = PARENTS[rows.parent];
  const where = [`p.id = c.${rows.link}`, parent.owned];
  if (rows.onlyUnchanged) {
    where.push(
      `EXISTS (SELECT 1 FROM ${stateTable(parent)} s WHERE s.id = p.id AND s.state = ${parent.state})`,
    );
  }
  if (rows.unless) where.push(`NOT ${rows.unless}`);
  // An UPDATE has no ON CONFLICT: the parent may have a row of its own.
  if (rows.relinkOnly) {
    where.push(
      `NOT EXISTS (SELECT 1 FROM ${rows.table} o WHERE o.${rows.link} = c.${rows.link})`,
    );
  }
  if (onlyUnder) where.push(`c.${rows.link} = ANY($2::text[])`);
  const from = `FROM ${keptTable(rows)} c, ${parent.table} p WHERE ${where.join(" AND ")}`;
  return tx.$executeRawUnsafe(
    rows.relinkOnly
      ? `UPDATE ${rows.table} t SET ${rows.link} = c.${rows.link} ${from} AND t.id = c.id`
      : `INSERT INTO ${rows.table} SELECT c.* ${from} ON CONFLICT DO NOTHING`,
    ownerId,
    ...(onlyUnder ? [onlyUnder] : []),
  );
}

interface LiveWorkout {
  id: string;
  source: string;
  sport_type: string;
  started_at: Date;
  duration_sec: number;
  metadata: unknown;
}

/**
 * What belonged to a workout that did not come back, to the workout that did
 * for the same session. An export's copy of a session folds into the iPhone's
 * row of it, so the copy may hold the one row and the account the other. The
 * session is matched by the rule the fold itself uses, and only when exactly
 * one workout fits. Runs after the rows that found their own parent, so a
 * workout keeps its own route.
 */
async function followSessions(tx: Tx, ownerId: string): Promise<string[]> {
  const orphaned = kept
    .filter((rows) => rows.parent === "workouts" && !rows.relinkOnly)
    .map((rows) => `SELECT ${rows.link} FROM ${keptTable(rows)}`)
    .join(" UNION ");
  const lost = await tx.$queryRawUnsafe<LiveWorkout[]>(
    `SELECT k.id, k.source, k.sport_type, k.started_at, k.duration_sec, k.metadata
       FROM restore_workout_keys k
      WHERE k.source = 'APPLE_HEALTH' AND k.id IN (${orphaned})
        AND NOT EXISTS (SELECT 1 FROM workouts w WHERE w.id = k.id)`,
  );
  if (lost.length === 0) return [];
  const sessions = lost.map((row) => ({
    id: row.id,
    session: {
      source: row.source as MeasurementSource,
      sportType: row.sport_type,
      startedAt: row.started_at,
      durationSec: row.duration_sec,
      metadata: row.metadata,
    } satisfies WorkoutSession,
  }));
  const found = await readAppleHealthSessionRows(
    tx,
    ownerId,
    sessions.map(({ session }) => session),
  );
  const pairs = sessions.flatMap(({ id, session }) => {
    const fits = found.get(workoutSessionKey(session) ?? "") ?? [];
    return fits.length === 1 ? [{ from: id, to: fits[0]!.id }] : [];
  });
  // Two workouts of the account for one of the copy: not guessed either.
  const once = pairs.filter(
    ({ to }) => pairs.filter((pair) => pair.to === to).length === 1,
  );
  if (once.length === 0) return [];
  // What a paragraph is held against is the workout it was written about.
  await tx.$executeRawUnsafe(
    `DELETE FROM ${stateTable(PARENTS.workouts)} WHERE id = ANY($1::text[])`,
    once.map(({ to }) => to),
  );
  for (const table of [
    ...kept
      .filter((rows) => rows.parent === "workouts")
      .map((rows) => ({
        name: keptTable(rows),
        column: rows.link,
      })),
    { name: stateTable(PARENTS.workouts), column: "id" },
  ]) {
    await tx.$executeRawUnsafe(
      `UPDATE ${table.name} c SET ${table.column} = m.new_id FROM unnest($1::text[], $2::text[]) AS m(old_id, new_id) WHERE m.old_id = c.${table.column}`,
      once.map(({ from }) => from),
      once.map(({ to }) => to),
    );
  }
  return once.map(({ to }) => to);
}

/** How many of the rows set aside did not come back, by the row's own rule. */
async function countLost(
  tx: Tx,
  ownerId: string,
  rows: KeptRows,
  back: number,
): Promise<number> {
  const parent: Parent = PARENTS[rows.parent];
  const orphans = rows.lostWithoutParentOnly
    ? ` WHERE NOT EXISTS (SELECT 1 FROM ${parent.table} p WHERE p.id = c.${rows.link} AND ${parent.owned})`
    : "";
  const [row] = await tx.$queryRawUnsafe<Array<{ n: number }>>(
    `SELECT count(*)::int AS n FROM ${keptTable(rows)} c${orphans}`,
    ...(orphans ? [ownerId] : []),
  );
  return orphans ? row!.n : row!.n - back;
}

/**
 * After the copy is written and {@link followParents}. What finds no place is
 * counted in `log`. Under a parent table in `untouched`, which the restore did
 * not empty, every row is still there.
 */
export async function putBackKeptRows(
  tx: Tx,
  ownerId: string,
  log: RestoreSkipLog,
  untouched: ReadonlySet<string>,
): Promise<void> {
  const back = new Map<KeptRows, number>();
  for (const rows of kept) back.set(rows, await putBack(tx, ownerId, rows));
  const sessions = await followSessions(tx, ownerId);
  for (const rows of kept) {
    if (rows.parent === "workouts" && sessions.length > 0) {
      const more = await putBack(tx, ownerId, rows, sessions);
      back.set(rows, back.get(rows)! + more);
    }
    if (rows.lost && !untouched.has(PARENTS[rows.parent].table)) {
      const lost = await countLost(tx, ownerId, rows, back.get(rows)!);
      recordLost(log, rows.lost, lost);
    }
  }
}
