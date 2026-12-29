/**
 * What a measurement reconciliation takes and answers: the external write,
 * the verdict per entry, the error a caller throws on a failed one, and the
 * options a source passes. The contract every sync and import writes
 * against; the reconciliation itself is `reconcile-external-measurement.ts`.
 */
import type {
  Measurement,
  Prisma as PrismaTypes,
} from "@/generated/prisma/client";
import type { MeasurementRangeRejection } from "@/lib/measurements/plausibility-gate";
import type { ReplacedTotal } from "@/lib/measurements/day-total-replaces";
import type { WriteFailureKind } from "@/lib/prisma-errors";
import type { RecordWriteOrigin } from "@/lib/sync/tombstone-repost";

export type ExternalMeasurementWrite = Omit<
  PrismaTypes.MeasurementUncheckedCreateInput,
  | "id"
  | "createdAt"
  | "updatedAt"
  | "syncVersion"
  | "deletedAt"
  | "appleHealthDeletedAt"
  | "replacedByDirectAt"
  | "externalId"
  | "measuredAt"
> & {
  externalId: string;
  measuredAt: Date;
};

export type ReconciledMeasurementRow = Pick<
  Measurement,
  "id" | "type" | "measuredAt" | "externalId"
>;

export type DirtyMeasurementIdentity = Pick<Measurement, "type" | "measuredAt">;

export type MeasurementReconciliationVerdict =
  | {
      status: "inserted" | "updated" | "resurrected" | "duplicate";
      row: ReconciledMeasurementRow;
      /**
       * On a `duplicate`: the row at the entry's external identity was
       * deleted in HealthLog, so the re-post was refused
       * (`tombstone-repost.ts`).
       */
      tombstoned?: boolean;
      /**
       * On a `duplicate`: the stored `stats:` total was computed later than
       * the entry's (`statsComputedAt`), so the newer one stays.
       */
      stale?: boolean;
      /**
       * On a `duplicate`: the entry's total is lower than the stored one and
       * does not name it (`day-total-replaces.ts`), so the stored one stays.
       */
      lower?: boolean;
      /** On a `duplicate`: the overwrite would have written nothing. */
      unchanged?: boolean;
      retiredCollisionId?: string;
      dirtyIdentities?: DirtyMeasurementIdentity[];
    }
  | {
      status: "failed";
      error: {
        message: string;
        code?: string;
        /** `writeFailureKind`; absent for `other`. */
        kind?: Exclude<WriteFailureKind, "other">;
      };
    }
  | {
      /**
       * The incoming value sits outside the metric's declared plausibility
       * band, so nothing was written and no existing row was touched. Not a
       * failure: the write was refused on purpose and the caller must carry
       * on with the rest of its batch. Every caller narrows on this status
       * because it carries no `row` — the compiler is what makes a future
       * provider handle it rather than dereference a row that does not exist.
       */
      status: "rejected_range";
      rejection: MeasurementRangeRejection;
    }
  | {
      /**
       * The person keeps this reading out of the integration's sync: the
       * metric is switched off for the source, or the reading falls in a date
       * range they ignore (`src/lib/sync-exclusions/filter.ts`). Nothing was
       * written and no row was touched.
       */
      status: "excluded";
    };

export type FailedMeasurementReconciliation = Extract<
  MeasurementReconciliationVerdict,
  { status: "failed" }
>;

export class MeasurementReconciliationError extends Error {
  readonly verdict: FailedMeasurementReconciliation;

  constructor(verdict: FailedMeasurementReconciliation) {
    super(verdict.error.message);
    this.name = "MeasurementReconciliationError";
    this.verdict = verdict;
  }
}

export interface MeasurementReconciliationOptions {
  /**
   * Provider re-scores overwrite an exact identity match. Immutable sample
   * uploads instead report an exact live match as a duplicate. Identity moves,
   * collision merges, and tombstone resurrection always reconcile. A batch
   * that mixes the two names the rule per entry.
   */
  exactExternalMatch?:
    | ExactExternalMatch
    | ((desired: ExternalMeasurementWrite) => ExactExternalMatch);
  /**
   * `file-import` for a file the person imports on purpose: a reading they
   * deleted is written again (`personDeletionHolds`). A sync by default.
   */
  origin?: RecordWriteOrigin;
  /**
   * What the device says it last sent for a day total, as the row stores it
   * (`day-total-replaces.ts`); undefined for every entry that does not say.
   */
  replaces?: (desired: ExternalMeasurementWrite) => ReplacedTotal;
}

export type ExactExternalMatch = "update" | "duplicate";
