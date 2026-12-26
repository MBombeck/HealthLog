/**
 * The counters one Apple Health export import reports, per type and per
 * reason, kept apart from the writer that bumps them.
 */
import type { MeasurementType } from "@/generated/prisma/client";
import { ownRecord, type OwnRecord } from "@/lib/own-key";

/** Per-type running stats accumulator. */
export interface MutableTypeStat {
  read: number;
  inserted: number;
  updated: number;
  durationMs: number;
}

/** Count one more `key` in a reason tally. */
export function tallyReason(map: OwnRecord<number>, key: string): void {
  map[key] = (map[key] ?? 0) + 1;
}

/** The counters one import run reports. */
export class ImportTally {
  readonly perType = ownRecord<MutableTypeStat>();
  readonly workouts = {
    read: 0,
    inserted: 0,
    updated: 0,
    duplicate: 0,
    mergedIntoHealthKit: 0,
    unknownActivityType: 0,
    routesAttached: 0,
    durationMs: 0,
  };
  readonly clinical = { skipped: 0 };
  readonly deferred = ownRecord<number>();
  readonly unknown = ownRecord<number>();
  readonly writtenByHealthLog = {
    byMarker: 0,
    byExternalId: 0,
    matchedManual: 0,
  };
  // An export can carry the same sample twice (a correlation's records also
  // stand on their own), so a left-out sample is counted by its sample key.
  private readonly countedOwn = new Set<string>();
  recordsRead = 0;
  rowsUpserted = 0;
  readonly cumulativeEstimatedDays = new Set<string>();
  cumulativeEstimatedRows = 0;
  // The instants this import wrote measurements at, oldest and newest. The
  // worker folds the rollup table over exactly this span afterwards.
  spanFrom: Date | null = null;
  spanTo: Date | null = null;

  bumpStat(type: MeasurementType): MutableTypeStat {
    const key = type as string;
    let stat = this.perType[key];
    if (!stat) {
      stat = { read: 0, inserted: 0, updated: 0, durationMs: 0 };
      this.perType[key] = stat;
    }
    return stat;
  }

  countOwn(
    reason: keyof ImportTally["writtenByHealthLog"],
    sampleKey: string,
  ): void {
    if (this.countedOwn.has(sampleKey)) return;
    this.countedOwn.add(sampleKey);
    this.writtenByHealthLog[reason] += 1;
  }

  widenSpan(at: Date): void {
    if (this.spanFrom === null || at < this.spanFrom) this.spanFrom = at;
    if (this.spanTo === null || at > this.spanTo) this.spanTo = at;
  }
}

/** The rows one import run queued, and the flushes that write them. */
