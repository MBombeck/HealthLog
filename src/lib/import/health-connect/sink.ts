/**
 * The Health Connect write path: what happens to a mapped row between the
 * mapper and the table. Shared by the export import (`import.ts`) and the
 * live sync (`/api/health-connect/batch`), so a record reaches the same row
 * whichever way it arrives.
 *
 * Every function answers one outcome per input row, index-aligned. The export
 * import folds them into its per-type counters; the batch route turns them
 * into per-item results. No outcome carries a value.
 */
import {
  WORKOUT_DELETED_IN_HEALTHLOG_REASON,
  withoutDeletedWorkouts,
} from "@/lib/workouts/tombstones";
import {
  SYNC_EXCLUDED_REASON,
  withoutExcludedReadings,
} from "@/lib/sync-exclusions/filter";
import { importValue } from "@/lib/integrations/import-value";
import type {
  GlucoseContext,
  MeasurementType,
  Prisma,
  PrismaClient,
  RecordingMethod,
  SleepStage,
} from "@/generated/prisma/client";
import { encryptNote, readNote } from "@/lib/crypto/note-cipher";
import { insertNewMeasurementRows } from "@/lib/export/measurement-bulk-insert";
import {
  measuredAtMatch,
  MEASURED_AT_TOLERANCE_MS,
  valuesMatch,
} from "@/lib/measurements/cross-source-merge";
import {
  reconcileExternalMeasurementsInChunks,
  type ExternalMeasurementWrite,
} from "@/lib/measurements/reconcile-external-measurement";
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
import { completedHealthConnectOrigin } from "@/lib/measurements/reading-origin";

import {
  hcDailyStatsExternalId,
  hcUnit,
  mapHealthConnectSportType,
} from "./mapper";

export const HC_SOURCE = "HEALTH_CONNECT" as const;
const HOUR_MS = 3_600_000;

/** One measurement on its way to the table. */
export interface PendingRow {
  type: MeasurementType;
  value: number;
  valueMin?: number | null;
  valueMax?: number | null;
  measuredAt: Date;
  externalId: string;
  sleepStage: SleepStage | null;
  glucoseContext?: GlucoseContext | null;
  deviceType: string | null;
  /**
   * The app and device behind the record (`buildHealthConnectOrigin`),
   * stored as `externalSourceVersion`. Absent on aggregates, which Health
   * Connect folds from several apps.
   */
  origin?: string | null;
  /**
   * How the record came about (`hcRecordingMethod`). Absent when the app
   * did not say; a row stored without one learns it when its record comes
   * again.
   */
  recordingMethod?: RecordingMethod | null;
  /**
   * The free text a session carried (its title and note), stored encrypted
   * on the row. Absent when the app sent none; a changed text updates it.
   */
  note?: string | null;
}

/** What became of one row. */
export type RowOutcome =
  | { status: "inserted" | "updated" | "unchanged" }
  | { status: "skipped"; reason: string };

/**
 * The one import rounding every value takes: a mapper's unit factor (grams
 * to kilograms, millis to minutes) leaves binary noise that would otherwise
 * be stored and compared as is.
 */
export function roundPendingRow(row: PendingRow): PendingRow {
  return {
    ...row,
    value: importValue(row.value),
    valueMin: row.valueMin == null ? row.valueMin : importValue(row.valueMin),
    valueMax: row.valueMax == null ? row.valueMax : importValue(row.valueMax),
  };
}

/** A workout session on its way to the table. */
export interface PendingWorkout {
  uuid: string;
  start: number;
  end: number;
  exerciseType: number | null;
  externalId: string;
  /** The app and device behind the session, as on {@link PendingRow}. */
  origin?: string | null;
  /**
   * The session's title and note, stored encrypted. `undefined` when the app
   * did not send them (an app before `record-detail`), so nothing stored is
   * cleared; `null` when the session has none.
   */
  title?: string | null;
  notes?: string | null;
}

/** One account's writer. Holds the fold zone once it was needed. */
export class HealthConnectSink {
  private foldTz: string | undefined;

  constructor(
    private readonly prisma: PrismaClient,
    private readonly userId: string,
  ) {}

  /** The zone the nightly fold keys its hours in, read once. */
  async foldTimezone(): Promise<string> {
    this.foldTz ??= await loadFoldTimezone(this.prisma, this.userId);
    return this.foldTz;
  }

  /**
   * Write one batch of rows. `sameReadingCheck` leaves out a reading another
   * source already holds; `hourlyPulse` marks hourly heart-rate means, which
   * stay out of an hour that holds raw samples.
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

    const inserted = await insertNewMeasurementRows(
      this.prisma,
      batch.map((i) => {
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
      }),
      { exclusionsApplied: true },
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
    for (const i of indexes) {
      const row = rows[i]!;
      const prior = byKey.get(`${row.type}|${row.externalId}`);
      if (!prior) {
        outcomes[i] = { status: "skipped", reason: "same_instant_exists" };
        continue;
      }
      if (prior.deletedAt !== null) {
        outcomes[i] = { status: "skipped", reason: "deleted_in_healthlog" };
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
    for (const [id, note] of notes) {
      await this.prisma.measurement.updateMany({
        where: { id, notes: null, notesEncrypted: null },
        data: {
          notesEncrypted: encryptNote(note),
          syncVersion: { increment: 1 },
        },
      });
    }
    await updateValues(this.prisma, this.userId, [...changes.values()]);
    for (const [origin, { ids, from }] of completions) {
      await this.prisma.measurement.updateMany({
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
    for (const method of ["ACTIVE", "AUTOMATIC", "MANUAL"] as const) {
      const ids = methods.filter((m) => m.method === method).map((m) => m.id);
      if (ids.length === 0) continue;
      await this.prisma.measurement.updateMany({
        where: { id: { in: ids }, recordingMethod: null },
        data: { recordingMethod: method },
      });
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
   * An hourly mean is left out for an hour that already holds raw samples of
   * this source. A sample written raw while it was recent falls past the
   * 90-day window by the next import; folding it then would put the mean
   * beside the samples it summarises.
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
    const hours = await this.prisma.$queryRaw<Array<{ h: bigint }>>`
      SELECT DISTINCT floor(extract(epoch FROM measured_at) / 3600)::bigint AS h
      FROM measurements
      WHERE user_id = ${this.userId}
        AND type = 'PULSE'::measurement_type
        AND source = 'HEALTH_CONNECT'::measurement_source
        AND external_id LIKE 'hc:%'
        AND deleted_at IS NULL
        AND measured_at >= ${new Date(from - HOUR_MS)}
        AND measured_at < ${new Date(to + HOUR_MS)}`;
    if (hours.length === 0) return indexes;
    const taken = new Set(hours.map((r) => Number(r.h)));
    return indexes.filter((i) => {
      // The mean sits mid-hour; its hour spans half an hour either side.
      const start = rows[i]!.measuredAt.getTime() - HOUR_MS / 2;
      const clash =
        taken.has(Math.floor(start / HOUR_MS)) ||
        taken.has(Math.floor((start + HOUR_MS - 1) / HOUR_MS));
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
          select: { externalId: true, value: true, deletedAt: true },
        })
      ).map((row) => [row.externalId, row]),
    );
    const writes: ExternalMeasurementWrite[] = [];
    const writeIndex: number[] = [];
    const refused: MeasurementRangeRejection[] = [];
    const refusedValues: Array<{ type: string; value: number }> = [];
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
      if (
        prior &&
        prior.deletedAt === null &&
        valuesMatch(prior.value, value)
      ) {
        outcomes[i] = { status: "unchanged" };
        continue;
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
    recordRangeRejections(HC_SOURCE, refused);
    noteRefusedValues(refusedValues);
    const verdicts = await reconcileExternalMeasurementsInChunks(
      this.prisma,
      writes,
      { exactExternalMatch: "update" },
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
   * Workouts, first write wins: a session written before is `unchanged`.
   * The raw Health Connect type rides the metadata, so the sport mapping
   * stays reversible. A session the person deleted in HealthLog is
   * `skipped` with `deleted_in_healthlog` and never written again.
   */
  async writeWorkouts(all: readonly PendingWorkout[]): Promise<RowOutcome[]> {
    if (all.length === 0) return [];
    const { deleted } = await withoutDeletedWorkouts(
      this.userId,
      all,
      (s) => ({ source: HC_SOURCE, externalId: s.externalId }),
      this.prisma,
    );
    const refused = new Set(deleted);
    const sessions = all.filter((s) => !refused.has(s));
    const written = await this.writeLiveWorkouts(sessions);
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
  ): Promise<RowOutcome[]> {
    if (sessions.length === 0) return [];
    const data: Prisma.WorkoutCreateManyInput[] = sessions.map((s) => ({
      userId: this.userId,
      sportType: mapHealthConnectSportType(s.exerciseType),
      startedAt: new Date(s.start),
      endedAt: new Date(s.end),
      durationSec: Math.round((s.end - s.start) / 1000),
      source: HC_SOURCE,
      externalId: s.externalId,
      externalSourceVersion: s.origin ?? null,
      metadata: { healthConnectExerciseType: s.exerciseType },
      titleEncrypted: encryptNote(clipText(s.title, WORKOUT_TITLE_MAX)),
      notesEncrypted: encryptNote(clipText(s.notes, WORKOUT_NOTES_MAX)),
    }));
    const created = await this.prisma.workout.createManyAndReturn({
      data,
      skipDuplicates: true,
      select: { externalId: true },
    });
    const landed = new Set(created.map((w) => w.externalId));
    const retitled = await this.updateWorkoutText(
      sessions.filter((s) => !landed.has(s.externalId)),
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
        : retitled.has(s.externalId)
          ? { status: "updated" as const }
          : { status: "unchanged" as const },
    );
  }

  /**
   * Stored sessions whose title or note the app changed: the text is
   * rewritten, and the session answers `updated`. A session the app sent
   * without text (`undefined`, an app before `record-detail`) keeps what is
   * stored. Answers the external ids it rewrote.
   */
  private async updateWorkoutText(
    sessions: readonly PendingWorkout[],
  ): Promise<Set<string>> {
    const out = new Set<string>();
    const sent = sessions.filter(
      (s) => s.title !== undefined || s.notes !== undefined,
    );
    if (sent.length === 0) return out;
    const stored = await this.prisma.workout.findMany({
      where: {
        userId: this.userId,
        source: HC_SOURCE,
        externalId: { in: sent.map((s) => s.externalId) },
      },
      select: {
        id: true,
        externalId: true,
        titleEncrypted: true,
        notesEncrypted: true,
      },
    });
    const byId = new Map(stored.map((w) => [w.externalId, w]));
    for (const s of sent) {
      const prior = byId.get(s.externalId);
      if (!prior) continue;
      const data: Prisma.WorkoutUpdateInput = {};
      const text = (v: Uint8Array | null) => {
        try {
          return readNote(v, null) || null;
        } catch {
          // An unreadable stored text is left as it is, not overwritten.
          return undefined;
        }
      };
      const title = clipText(s.title, WORKOUT_TITLE_MAX);
      const notes = clipText(s.notes, WORKOUT_NOTES_MAX);
      const storedTitle = text(prior.titleEncrypted);
      const storedNotes = text(prior.notesEncrypted);
      if (
        title !== undefined &&
        storedTitle !== undefined &&
        (title || null) !== storedTitle
      ) {
        data.titleEncrypted = encryptNote(title);
      }
      if (
        notes !== undefined &&
        storedNotes !== undefined &&
        (notes || null) !== storedNotes
      ) {
        data.notesEncrypted = encryptNote(notes);
      }
      if (Object.keys(data).length === 0) continue;
      await this.prisma.workout.update({ where: { id: prior.id }, data });
      out.add(s.externalId);
    }
    return out;
  }
}

/** A workout's title and note caps, the sync's and the backup's. */
export const WORKOUT_TITLE_MAX = 400;
export const WORKOUT_NOTES_MAX = 4000;

/**
 * Free text cut to `max` UTF-16 units, the way the schemas count it, never
 * through a surrogate pair. `undefined` and `null` pass through.
 */
export function clipText<T extends string | null | undefined>(
  text: T,
  max: number,
): T {
  if (typeof text !== "string" || text.length <= max) return text;
  const cut = text.slice(0, max);
  const last = cut.charCodeAt(cut.length - 1);
  return (last >= 0xd800 && last <= 0xdbff ? cut.slice(0, -1) : cut) as T;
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
 * the statement text is fixed.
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
    await prisma.$executeRawUnsafe(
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
    );
  }
}

/**
 * Stored rows whose origin a record arriving again completes
 * (`completedHealthConnectOrigin`), grouped by the origin they take. `from`
 * holds the stored values being completed, so the write only touches a row
 * still holding one of them (or none).
 */
class OriginCompletions implements Iterable<
  [string, { ids: string[]; from: string[] }]
> {
  private readonly byOrigin = new Map<
    string,
    { ids: string[]; from: string[] }
  >();

  add(
    id: string,
    stored: string | null,
    incoming: string | null | undefined,
  ): void {
    const origin = completedHealthConnectOrigin(stored, incoming);
    if (origin === null) return;
    const group = this.byOrigin.get(origin) ?? { ids: [], from: [] };
    group.ids.push(id);
    if (stored !== null && !group.from.includes(stored))
      group.from.push(stored);
    this.byOrigin.set(origin, group);
  }

  [Symbol.iterator]() {
    return this.byOrigin[Symbol.iterator]();
  }
}
