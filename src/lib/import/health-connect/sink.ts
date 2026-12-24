/**
 * The Health Connect write path: what happens to a mapped row between the
 * mapper and the table. Shared by the export import (`import.ts`) and the
 * live sync (`/api/health-connect/batch`): the same row either way.
 *
 * Every function answers one outcome per input row, index-aligned. The export
 * import folds them into its per-type counters; the batch route turns them
 * into per-item results. No outcome carries a value.
 */
import {
  importRevives,
  REVIVED_ROW,
  type RecordWriteOrigin,
} from "@/lib/sync/tombstone-repost";
import {
  WORKOUT_DELETED_IN_HEALTHLOG_REASON,
  withoutDeletedWorkouts,
} from "@/lib/workouts/tombstones";
import { withSettledSports } from "@/lib/workouts/stored-sport";
import {
  SYNC_EXCLUDED_REASON,
  withoutExcludedReadings,
} from "@/lib/sync-exclusions/filter";
import type {
  MeasurementType,
  Prisma,
  PrismaClient,
  RecordingMethod,
} from "@/generated/prisma/client";
import { encryptNote } from "@/lib/crypto/note-cipher";
import { insertNewMeasurementRows } from "@/lib/export/measurement-bulk-insert";
import { underMeasurementLock } from "@/lib/export/restore-lock";
import {
  measuredAtMatch,
  MEASURED_AT_TOLERANCE_MS,
  valuesMatch,
} from "@/lib/measurements/cross-source-merge";
import type { ExternalMeasurementWrite } from "@/lib/measurements/reconcile-contract";
import { reconcileExternalMeasurementsInChunks } from "@/lib/measurements/reconcile-in-chunks";
import {
  FOLDED_WINDOW_REASON,
  findFoldedWindowDuplicates,
  isFoldedWindowCandidate,
  loadFoldTimezone,
} from "@/lib/measurements/folded-window";
import { canonicalDailyTimestamp } from "@/lib/measurements/consolidation-tz";
import {
  classifyRangeRejection,
  recordRangeRejections,
  type MeasurementRangeRejection,
} from "@/lib/measurements/plausibility-gate";
import { noteRefusedValues } from "./refused-values";
import type { PendingRow, PendingWorkout, RowOutcome } from "./pending";

import {
  WORKOUT_NOTES_MAX,
  WORKOUT_TITLE_MAX,
  clipText,
  updateWorkoutText,
} from "./workout-text";
import { OriginCompletions } from "./origin-completions";
import {
  keepsRoutes,
  workoutTotalsColumns,
  writeWorkoutDetails,
} from "./workout-detail";
import {
  HC_EXERCISE_TYPE_SCHEME_KEY,
  mapHealthConnectSportType,
  type HcExerciseTypeScheme,
} from "./exercise-types";
import { hcDailyStatsExternalId, hcUnit } from "./mapper";
import { settleResentExerciseTypes } from "./exercise-type-resend";

export const HC_SOURCE = "HEALTH_CONNECT" as const;
const HOUR_MS = 3_600_000;

export {
  roundPendingRow,
  type PendingRow,
  type PendingWorkout,
  type RowOutcome,
} from "./pending";

/** One account's writer. Holds the fold zone once it was needed. */
export class HealthConnectSink {
  private foldTz: string | undefined;

  constructor(
    private readonly prisma: PrismaClient,
    private readonly userId: string,
    /**
     * `file-import` for a Health Connect export the person uploaded: it lifts
     * the deletions of what it holds (`personDeletionHolds`); `sync` for the
     * phone's, and for an export a folder read fetched. No default, so every writer says which it is.
     */
    private readonly origin: RecordWriteOrigin,
  ) {}

  /** The zone the nightly fold keys its hours in, read once. */
  async foldTimezone(): Promise<string> {
    this.foldTz ??= await loadFoldTimezone(this.prisma, this.userId);
    return this.foldTz;
  }

  /**
   * Write one batch of rows. `sameReadingCheck` leaves out a reading another
   * source already holds; `hourlyPulse` marks hourly means (heart rate,
   * SpO2), which stay out of an hour that holds raw samples.
   */
  async writeRows(
    rows: readonly PendingRow[],
    opts: { sameReadingCheck: boolean; hourlyPulse: boolean },
  ): Promise<RowOutcome[]> {
    const outcomes: RowOutcome[] = new Array(rows.length);
    // A reading the person keeps out of the sync is answered `excluded` and
    // touches nothing, neither a new row nor a stored one.
    const { excluded } = await withoutExcludedReadings(
      this.prisma,
      rows,
      (row) => ({
        userId: this.userId,
        source: HC_SOURCE,
        type: row.type,
        measuredAt: row.measuredAt,
      }),
    );
    let batch: number[] = [];
    // A refused reading is tallied on the request's log line by type, with
    // the lowest and highest refused value, so a skip says what came in.
    const refused: MeasurementRangeRejection[] = [];
    const refusedValues: Array<{ type: string; value: number }> = [];
    rows.forEach((row, i) => {
      const rejection = excluded.has(i)
        ? null
        : classifyRangeRejection(row.type, row.value);
      if (excluded.has(i)) {
        outcomes[i] = { status: "skipped", reason: SYNC_EXCLUDED_REASON };
      } else if (rejection) {
        refused.push(rejection);
        refusedValues.push({ type: row.type, value: row.value });
        outcomes[i] = { status: "skipped", reason: "out_of_range" };
      } else {
        batch.push(i);
      }
    });
    recordRangeRejections(HC_SOURCE, refused);
    noteRefusedValues(refusedValues);
    if (opts.sameReadingCheck) {
      batch = await this.withoutOtherSourceTwins(rows, batch, outcomes);
    }
    if (opts.hourlyPulse) {
      batch = await this.withoutRawPulseHours(rows, batch, outcomes);
    } else {
      batch = await this.withoutFoldedHours(rows, batch, outcomes);
    }
    if (batch.length === 0) return outcomes;

    const fresh = batch.map((i) => {
      const row = rows[i]!;
      return {
        userId: this.userId,
        type: row.type,
        value: row.value,
        valueMin: row.valueMin ?? null,
        valueMax: row.valueMax ?? null,
        unit: hcUnit(row.type),
        source: HC_SOURCE,
        measuredAt: row.measuredAt,
        externalId: row.externalId,
        externalSourceVersion: row.origin ?? null,
        glucoseContext: row.glucoseContext ?? null,
        sleepStage: row.sleepStage,
        deviceType: row.deviceType,
        recordingMethod: row.recordingMethod ?? null,
        notesEncrypted: encryptNote(row.note),
      };
    });
    const inserted = await underMeasurementLock(
      this.prisma,
      this.userId,
      (tx) => insertNewMeasurementRows(tx, fresh, { exclusionsApplied: true }),
    );
    const landed = new Set(inserted.map((r) => `${r.type}|${r.externalId}`));
    const rest: number[] = [];
    for (const i of batch) {
      const row = rows[i]!;
      if (landed.has(`${row.type}|${row.externalId}`)) {
        outcomes[i] = { status: "inserted" };
      } else {
        rest.push(i);
      }
    }
    if (rest.length > 0) await this.reconcileExisting(rows, rest, outcomes);
    return outcomes;
  }

  /**
   * Rows the insert skipped: either this record was written before (update
   * it when its value changed, leave it when the person deleted it), or
   * another row already holds the same instant.
   */
  private async reconcileExisting(
    rows: readonly PendingRow[],
    indexes: readonly number[],
    outcomes: RowOutcome[],
  ): Promise<void> {
    const subset = indexes.map((i) => rows[i]!);
    const found = await this.prisma.measurement.findMany({
      where: {
        userId: this.userId,
        source: HC_SOURCE,
        type: { in: [...new Set(subset.map((r) => r.type))] },
        externalId: { in: [...new Set(subset.map((r) => r.externalId))] },
      },
      select: {
        id: true,
        type: true,
        externalId: true,
        value: true,
        valueMin: true,
        valueMax: true,
        deletedAt: true,
        externalSourceVersion: true,
        recordingMethod: true,
        notes: true,
        notesEncrypted: true,
      },
    });
    const byKey = new Map(found.map((r) => [`${r.type}|${r.externalId}`, r]));
    // Rows written before the origin was kept, or before the app sent the
    // device, learn it when their record arrives again. It says nothing
    // about the reading, so the row's verdict and its sync version stay as
    // they are.
    const completions = new OriginCompletions();
    const methods: Array<{ id: string; method: RecordingMethod }> = [];
    const notes = new Map<string, string>();
    // Changed values, by row id: a record sent twice in one batch updates
    // its row once, with the later value, as two updates in turn would.
    const changes = new Map<string, ValueChange>();
    const revivals = new Map<string, ValueChange>();
    for (const i of indexes) {
      const row = rows[i]!;
      const prior = byKey.get(`${row.type}|${row.externalId}`);
      if (!prior) {
        outcomes[i] = { status: "skipped", reason: "same_instant_exists" };
        continue;
      }
      if (prior.deletedAt !== null) {
        // The person's own export brings the reading back; the phone's sync
        // never does (`personDeletionHolds`).
        if (importRevives(prior, this.origin)) {
          revivals.set(prior.id, {
            id: prior.id,
            value: row.value,
            valueMin: row.valueMin ?? null,
            valueMax: row.valueMax ?? null,
          });
          outcomes[i] = { status: "updated" };
        } else {
          outcomes[i] = { status: "skipped", reason: "deleted_in_healthlog" };
        }
        continue;
      }
      completions.add(prior.id, prior.externalSourceVersion, row.origin);
      // How the reading came about says nothing new about its value: a row
      // stored before the app sent it learns it, like the origin above.
      if (row.recordingMethod && prior.recordingMethod === null) {
        methods.push({ id: prior.id, method: row.recordingMethod });
      }
      // A session's text fills a row without a note and never replaces
      // one: the row's note may be the person's own, written in HealthLog.
      const fillNote =
        Boolean(row.note) &&
        prior.notesEncrypted === null &&
        prior.notes === null;
      if (fillNote) notes.set(prior.id, row.note!);
      const same =
        valuesMatch(prior.value, row.value) &&
        (prior.valueMin ?? null) === (row.valueMin ?? null) &&
        (prior.valueMax ?? null) === (row.valueMax ?? null);
      if (same) {
        outcomes[i] = { status: fillNote ? "updated" : "unchanged" };
        continue;
      }
      changes.set(prior.id, {
        id: prior.id,
        value: row.value,
        valueMin: row.valueMin ?? null,
        valueMax: row.valueMax ?? null,
      });
      outcomes[i] = { status: "updated" };
    }
    // The notes, in their own statement beside the values, and only onto a
    // row that still has none.
    if (notes.size > 0) {
      await underMeasurementLock(this.prisma, this.userId, async (tx) => {
        for (const [id, note] of notes) {
          await tx.measurement.updateMany({
            where: { id, notes: null, notesEncrypted: null },
            data: {
              notesEncrypted: encryptNote(note),
              syncVersion: { increment: 1 },
            },
          });
        }
      });
    }
    await updateValues(this.prisma, this.userId, [...changes.values()]);
    if (revivals.size > 0) {
      await underMeasurementLock(this.prisma, this.userId, async (tx) => {
        for (const revival of revivals.values()) {
          await tx.measurement.updateMany({
            where: { id: revival.id, userId: this.userId },
            data: {
              value: revival.value,
              valueMin: revival.valueMin,
              valueMax: revival.valueMax,
              ...REVIVED_ROW,
              syncVersion: { increment: 1 },
            },
          });
        }
      });
    }
    for (const [origin, { ids, from }] of completions) {
      await underMeasurementLock(this.prisma, this.userId, (tx) =>
        tx.measurement.updateMany({
          where: {
            id: { in: ids },
            OR: [
              { externalSourceVersion: null },
              { externalSourceVersion: { in: from } },
            ],
          },
          data: { externalSourceVersion: origin },
        }),
      );
    }
    for (const method of ["ACTIVE", "AUTOMATIC", "MANUAL"] as const) {
      const ids = methods.filter((m) => m.method === method).map((m) => m.id);
      if (ids.length === 0) continue;
      await underMeasurementLock(this.prisma, this.userId, (tx) =>
        tx.measurement.updateMany({
          where: { id: { in: ids }, recordingMethod: null },
          data: { recordingMethod: method },
        }),
      );
    }
  }

  /**
   * The same reading already stored under another source (same type and
   * value within two seconds) is left out. The connected-integration skip
   * removes the known duplicates by app; this catches what it cannot name,
   * such as a reading typed into HealthLog and into a phone app alike.
   */
  private async withoutOtherSourceTwins(
    rows: readonly PendingRow[],
    indexes: number[],
    outcomes: RowOutcome[],
  ): Promise<number[]> {
    if (indexes.length === 0) return indexes;
    let from = Infinity;
    let to = -Infinity;
    for (const i of indexes) {
      const t = rows[i]!.measuredAt.getTime();
      if (t < from) from = t;
      if (t > to) to = t;
    }
    // Spot types only: the dense types (heart rate, sleep) never take this
    // check, so the read is bounded by one batch's window of sparse readings.
    const spotTypes = [...new Set(indexes.map((i) => rows[i]!.type))];
    const others = await this.prisma.measurement.findMany({
      where: {
        userId: this.userId,
        source: { not: HC_SOURCE },
        deletedAt: null,
        type: { in: spotTypes },
        measuredAt: {
          gte: new Date(from - MEASURED_AT_TOLERANCE_MS),
          lte: new Date(to + MEASURED_AT_TOLERANCE_MS),
        },
      },
      select: { type: true, value: true, measuredAt: true },
      orderBy: { measuredAt: "asc" },
    });
    if (others.length === 0) return indexes;
    const byType = new Map<string, typeof others>();
    for (const o of others) {
      const list = byType.get(o.type);
      if (list) list.push(o);
      else byType.set(o.type, [o]);
    }
    return indexes.filter((i) => {
      const row = rows[i]!;
      const list = byType.get(row.type);
      if (!list) return true;
      const twin = list.some(
        (o) =>
          measuredAtMatch(o.measuredAt, row.measuredAt) &&
          valuesMatch(o.value, row.value),
      );
      if (twin) {
        outcomes[i] = {
          status: "skipped",
          reason: "same_reading_other_source",
        };
      }
      return !twin;
    });
  }

  /**
   * An hourly mean (heart rate, SpO2) is left out for an hour that already
   * holds raw samples of its type from this source. A sample written raw
   * while it was recent falls past the 90-day window by the next import;
   * folding it then would put the mean beside the samples it summarises.
   */
  private async withoutRawPulseHours(
    rows: readonly PendingRow[],
    indexes: number[],
    outcomes: RowOutcome[],
  ): Promise<number[]> {
    if (indexes.length === 0) return indexes;
    let from = Infinity;
    let to = -Infinity;
    for (const i of indexes) {
      const t = rows[i]!.measuredAt.getTime();
      if (t < from) from = t;
      if (t > to) to = t;
    }
    const types = [...new Set(indexes.map((i) => rows[i]!.type))];
    const hours = await this.prisma.$queryRaw<Array<{ t: string; h: bigint }>>`
      SELECT DISTINCT type::text AS t,
             floor(extract(epoch FROM measured_at) / 3600)::bigint AS h
      FROM measurements
      WHERE user_id = ${this.userId}
        AND type = ANY(${types}::text[]::measurement_type[])
        AND source = 'HEALTH_CONNECT'::measurement_source
        AND external_id LIKE 'hc:%'
        AND deleted_at IS NULL
        AND measured_at >= ${new Date(from - HOUR_MS)}
        AND measured_at < ${new Date(to + HOUR_MS)}`;
    if (hours.length === 0) return indexes;
    const taken = new Set(hours.map((r) => `${r.t}|${Number(r.h)}`));
    return indexes.filter((i) => {
      // The mean sits mid-hour; its hour spans half an hour either side.
      const start = rows[i]!.measuredAt.getTime() - HOUR_MS / 2;
      const type = rows[i]!.type;
      const clash =
        taken.has(`${type}|${Math.floor(start / HOUR_MS)}`) ||
        taken.has(`${type}|${Math.floor((start + HOUR_MS - 1) / HOUR_MS)}`);
      if (clash)
        outcomes[i] = { status: "skipped", reason: "hour_already_raw" };
      return !clash;
    });
  }

  /**
   * A raw sample of a folded type is left out when the nightly fold has
   * already turned its hour into a `stats:` mean under this source. The fold
   * deletes the samples it summarises, so without this a later write of the
   * same samples would put them back beside their own mean. Same rule as the
   * Apple Health batch route and ZIP import (`folded-window.ts`); rows too
   * young to have been folded cost no query.
   */
  private async withoutFoldedHours(
    rows: readonly PendingRow[],
    indexes: number[],
    outcomes: RowOutcome[],
  ): Promise<number[]> {
    if (indexes.length === 0) return indexes;
    const candidates = indexes.map((i) => ({
      type: rows[i]!.type,
      source: HC_SOURCE,
      externalId: rows[i]!.externalId,
      measuredAt: rows[i]!.measuredAt,
    }));
    if (!candidates.some((row) => isFoldedWindowCandidate(row))) {
      return indexes;
    }
    const folded = await findFoldedWindowDuplicates(
      this.prisma,
      this.userId,
      candidates,
      { tz: await this.foldTimezone() },
    );
    if (folded.size === 0) return indexes;
    return indexes.filter((i, at) => {
      if (!folded.has(at)) return true;
      outcomes[i] = { status: "skipped", reason: FOLDED_WINDOW_REASON };
      return false;
    });
  }

  /**
   * Write day totals as `stats:<id>:<day>` rows, overwriting a stored total
   * of another value. `tz` anchors the day's instant. A total carrying
   * `computedAt` is refused (`stale`) when the stored one was computed later.
   *
   * An export's total carries none: it is one app's sum as of the moment the
   * file was written, while the phone's is Health Connect's own over every
   * app. So a total the phone computed is only ever raised by an export, never
   * lowered to the part of the day the file knew.
   */
  async writeDayTotals(
    type: MeasurementType,
    days: ReadonlyArray<{ dayKey: string; value: number; computedAt?: Date }>,
    tz: string,
  ): Promise<{ outcomes: RowOutcome[]; measuredAt: Date[] }> {
    const outcomes: RowOutcome[] = new Array(days.length);
    const measuredAt = days.map((d) => canonicalDailyTimestamp(d.dayKey, tz));
    if (days.length === 0) return { outcomes, measuredAt };
    const ids = days.map((d) => hcDailyStatsExternalId(type, d.dayKey));
    const existing = new Map(
      (
        await this.prisma.measurement.findMany({
          where: {
            userId: this.userId,
            type,
            source: HC_SOURCE,
            externalId: { in: ids },
          },
          select: {
            id: true,
            externalId: true,
            value: true,
            deletedAt: true,
            statsComputedAt: true,
          },
        })
      ).map((row) => [row.externalId, row]),
    );
    const writes: ExternalMeasurementWrite[] = [];
    const writeIndex: number[] = [];
    const refused: MeasurementRangeRejection[] = [];
    const refusedValues: Array<{ type: string; value: number }> = [];
    // Totals an export wrote and the phone confirms, by the phone's instant.
    const confirmed = new Map<number, string[]>();
    for (let i = 0; i < days.length; i++) {
      const { value, computedAt } = days[i]!;
      const rejection = classifyRangeRejection(type, value);
      if (rejection) {
        refused.push(rejection);
        refusedValues.push({ type, value });
        outcomes[i] = { status: "skipped", reason: "out_of_range" };
        continue;
      }
      const prior = existing.get(ids[i]);
      if (prior && prior.deletedAt === null) {
        const same = valuesMatch(prior.value, value);
        if (same && computedAt && prior.statsComputedAt === null) {
          const ids = confirmed.get(computedAt.getTime()) ?? [];
          confirmed.set(computedAt.getTime(), [...ids, prior.id]);
        }
        const lowers =
          !computedAt && prior.statsComputedAt !== null && value < prior.value;
        if (same || lowers) {
          outcomes[i] = { status: "unchanged" };
          continue;
        }
      }
      writes.push({
        userId: this.userId,
        type,
        value,
        unit: hcUnit(type),
        source: HC_SOURCE,
        measuredAt: measuredAt[i]!,
        externalId: ids[i],
        externalSourceVersion: null,
        sleepStage: null,
        deviceType: null,
        ...(computedAt ? { statsComputedAt: computedAt } : {}),
      });
      writeIndex.push(i);
    }
    if (confirmed.size > 0) {
      // From now on they are the phone's, and an older export may not lower
      // them. One transaction for the page: one for each total outlasted the
      // phone's request when a page held hundreds.
      await underMeasurementLock(this.prisma, this.userId, async (tx) => {
        for (const [at, ids] of confirmed) {
          await tx.measurement.updateMany({
            where: { id: { in: ids }, statsComputedAt: null },
            data: { statsComputedAt: new Date(at) },
          });
        }
      });
    }
    recordRangeRejections(HC_SOURCE, refused);
    noteRefusedValues(refusedValues);
    const verdicts = await reconcileExternalMeasurementsInChunks(
      this.prisma,
      writes,
      { exactExternalMatch: "update", origin: this.origin },
    );
    verdicts.forEach((verdict, at) => {
      const i = writeIndex[at]!;
      if (verdict.status === "duplicate") {
        outcomes[i] =
          "stale" in verdict && verdict.stale
            ? { status: "skipped", reason: "stale" }
            : { status: "unchanged" };
        return;
      }
      if (verdict.status === "excluded") {
        outcomes[i] = { status: "skipped", reason: SYNC_EXCLUDED_REASON };
        return;
      }
      if (verdict.status === "failed" || verdict.status === "rejected_range") {
        const refused = verdict.status === "rejected_range";
        outcomes[i] = {
          status: "skipped",
          reason: refused ? "out_of_range" : "write_failed",
        };
        return;
      }
      outcomes[i] = {
        status: verdict.status === "inserted" ? "inserted" : "updated",
      };
    });
    return { outcomes, measuredAt };
  }

  /**
   * Workouts, first write wins: a session written before is `unchanged`,
   * unless its text or its detail changed (`updated`).
   * The raw Health Connect type rides the metadata with the numbering it
   * came in (`scheme`: the export's platform codes, the sync's Jetpack
   * constants), so the sport mapping stays reversible. A session the person
   * deleted in HealthLog is `skipped` with `deleted_in_healthlog` and never
   * written again.
   */
  async writeWorkouts(
    all: readonly PendingWorkout[],
    scheme: HcExerciseTypeScheme,
  ): Promise<RowOutcome[]> {
    if (all.length === 0) return [];
    const { deleted } = await withoutDeletedWorkouts(
      this.userId,
      all,
      (s) => ({ source: HC_SOURCE, externalId: s.externalId }),
      this.prisma,
      this.origin,
    );
    const refused = new Set(deleted);
    const sessions = all.filter((s) => !refused.has(s));
    const written = await withSettledSports(
      this.userId,
      () => this.writeLiveWorkouts(sessions, scheme),
      this.prisma,
    );
    const outcomeOf = new Map(sessions.map((s, i) => [s, written[i]!]));
    return all.map(
      (s) =>
        outcomeOf.get(s) ?? {
          status: "skipped" as const,
          reason: WORKOUT_DELETED_IN_HEALTHLOG_REASON,
        },
    );
  }

  private async writeLiveWorkouts(
    sessions: readonly PendingWorkout[],
    scheme: HcExerciseTypeScheme,
  ): Promise<RowOutcome[]> {
    if (sessions.length === 0) return [];
    const keepRoutes = await keepsRoutes(this.prisma, this.userId, sessions);
    const data: Prisma.WorkoutCreateManyInput[] = sessions.map((s) => ({
      ...workoutTotalsColumns(s.detail, keepRoutes),
      userId: this.userId,
      sportType: mapHealthConnectSportType(s.exerciseType, scheme),
      startedAt: new Date(s.start),
      endedAt: new Date(s.end),
      durationSec: Math.round((s.end - s.start) / 1000),
      source: HC_SOURCE,
      externalId: s.externalId,
      externalSourceVersion: s.origin ?? null,
      metadata: {
        healthConnectExerciseType: s.exerciseType,
        [HC_EXERCISE_TYPE_SCHEME_KEY]: scheme,
      },
      titleEncrypted: encryptNote(clipText(s.title, WORKOUT_TITLE_MAX)),
      notesEncrypted: encryptNote(clipText(s.notes, WORKOUT_NOTES_MAX)),
    }));
    const created = await this.prisma.workout.createManyAndReturn({
      data,
      skipDuplicates: true,
      select: { externalId: true },
    });
    const landed = new Set(created.map((w) => w.externalId));
    const retitled = await updateWorkoutText(
      this.prisma,
      this.userId,
      sessions.filter((s) => !landed.has(s.externalId)),
    );
    const detailed = await writeWorkoutDetails(
      this.prisma,
      this.userId,
      sessions,
      landed,
      keepRoutes,
    );
    const resported = await settleResentExerciseTypes(
      this.prisma,
      this.userId,
      sessions.filter((s) => !landed.has(s.externalId)),
      scheme,
    );
    // A session stored before the origin was kept, or before the app sent
    // the device, learns it now.
    const again = sessions.filter((s) => s.origin && !landed.has(s.externalId));
    if (again.length > 0) {
      const stored = new Map(
        (
          await this.prisma.workout.findMany({
            where: {
              userId: this.userId,
              source: HC_SOURCE,
              externalId: { in: again.map((s) => s.externalId) },
            },
            select: { id: true, externalId: true, externalSourceVersion: true },
          })
        ).map((w) => [w.externalId, w]),
      );
      const completions = new OriginCompletions();
      for (const s of again) {
        const prior = stored.get(s.externalId);
        if (prior) {
          completions.add(prior.id, prior.externalSourceVersion, s.origin);
        }
      }
      for (const [origin, { ids, from }] of completions) {
        await this.prisma.workout.updateMany({
          where: {
            id: { in: ids },
            OR: [
              { externalSourceVersion: null },
              { externalSourceVersion: { in: from } },
            ],
          },
          data: { externalSourceVersion: origin },
        });
      }
    }
    return sessions.map((s) =>
      landed.has(s.externalId)
        ? { status: "inserted" as const }
        : retitled.has(s.externalId) ||
            detailed.has(s.externalId) ||
            resported.has(s.externalId)
          ? { status: "updated" as const }
          : { status: "unchanged" as const },
    );
  }
}

/** A stored row's new value, for {@link updateValues}. */
interface ValueChange {
  id: string;
  value: number;
  valueMin: number | null;
  valueMax: number | null;
}

/** Rows per value-update statement. */
const VALUE_UPDATE_ROWS = 500;

/**
 * Move every changed row to its new value in one statement per
 * {@link VALUE_UPDATE_ROWS}, as column arrays, rather than one round trip per
 * row: a re-sent week of hourly means whose values moved took about four
 * milliseconds a row that way, seconds for one batch. Each row's
 * `sync_version` moves by one, and `updated_at` is stamped from the client
 * clock as Prisma's `@updatedAt` stamps it (raw SQL bypasses it), since the
 * phone's delta feed pages on both. Every value travels as a bound parameter;
 * the statement text is fixed. Each statement runs under the account's
 * measurement lock.
 */
async function updateValues(
  prisma: PrismaClient,
  userId: string,
  changes: readonly ValueChange[],
): Promise<void> {
  if (changes.length === 0) return;
  const now = new Date().toISOString();
  for (let at = 0; at < changes.length; at += VALUE_UPDATE_ROWS) {
    const chunk = changes.slice(at, at + VALUE_UPDATE_ROWS);
    await underMeasurementLock(prisma, userId, (tx) =>
      tx.$executeRawUnsafe(
        `UPDATE measurements AS m
            SET value = u.value,
                value_min = u.value_min,
                value_max = u.value_max,
                sync_version = m.sync_version + 1,
                updated_at = $6::timestamp(3)
           FROM unnest($2::text[], $3::float8[], $4::float8[], $5::float8[])
                AS u(id, value, value_min, value_max)
          WHERE m.id = u.id
            AND m.user_id = $1`,
        userId,
        chunk.map((c) => c.id),
        chunk.map((c) => c.value),
        chunk.map((c) => c.valueMin),
        chunk.map((c) => c.valueMax),
        now,
      ),
    );
  }
}

export { WORKOUT_NOTES_MAX, WORKOUT_TITLE_MAX, clipText };
