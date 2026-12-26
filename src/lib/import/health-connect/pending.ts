/**
 * The rows and workouts on their way through the Health Connect writer
 * (`sink.ts`), and the answer it gives for each.
 */
import { UNWRITABLE_REASON } from "@/lib/prisma-errors";
import type {
  GlucoseContext,
  MeasurementType,
  RecordingMethod,
  SleepStage,
} from "@/generated/prisma/client";
import { importValue } from "@/lib/integrations/import-value";

import type { HcWorkoutDetail } from "./workout-detail";

export const HC_SOURCE = "HEALTH_CONNECT" as const;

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

/** Of an item of several rows: how many were not usable, and why the first. */
export interface RefusedRows {
  count: number;
  reason: string;
}

/**
 * The skips that say a row was not usable, not that it was left out on
 * purpose. No other send of it lands.
 */
const NOT_USABLE = new Set(["out_of_range", "malformed", UNWRITABLE_REASON]);

/** The field an item's answer carries beside a status that hides them. */
export function refusedRowsOf(reasons: readonly string[]): {
  refusedRows?: RefusedRows;
} {
  const refused = reasons.filter((r) => NOT_USABLE.has(r));
  if (refused.length === 0) return {};
  return { refusedRows: { count: refused.length, reason: refused[0]! } };
}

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
  /** Totals, curve and route (`workout-detail`); absent when not sent. */
  detail?: HcWorkoutDetail;
}
