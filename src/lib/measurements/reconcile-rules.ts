/**
 * The comparisons the measurement reconciler decides by, beside it so it
 * stays readable: which of two `stats:` aggregates is the authority, whether
 * a row already holds an entry's natural identity, and whether an incoming
 * `stats:` total was computed before the stored one.
 */
import { hasOwnKey, ownValue } from "@/lib/own-key";
import { EXTERNAL_SOURCE } from "@/lib/measurements/external-source";
import { computedLater } from "@/lib/measurements/computed-at";
import { annotate } from "@/lib/logging/context";
import { isTokenExpired } from "@/lib/auth/token-state";
import { isStatsExternalId } from "@/lib/measurements/batch-ingest/entries";
import { keptAppleHealthOrigin } from "@/lib/measurements/reading-origin";
import type {
  Prisma,
  Measurement,
  MeasurementAggregationProvenance,
} from "@/generated/prisma/client";
import type {
  ExactExternalMatch,
  ExternalMeasurementWrite,
  MeasurementReconciliationOptions,
  MeasurementReconciliationVerdict,
  ReconciledMeasurementRow,
} from "@/lib/measurements/reconcile-contract";

/** The exact-match rule for one entry: a batch may mix re-scores and samples. */
export function exactMatchFor(
  options: MeasurementReconciliationOptions,
  desired: ExternalMeasurementWrite,
): ExactExternalMatch | undefined {
  const rule = options.exactExternalMatch;
  return typeof rule === "function" ? rule(desired) : rule;
}

const AGGREGATION_AUTHORITY: Readonly<
  Record<MeasurementAggregationProvenance, number>
> = {
  LEGACY_UNKNOWN: 1,
  EXPORT_XML_SOURCE_MAX: 2,
  HEALTHKIT_STATISTICS: 3,
};

export function aggregationAuthority(
  value: MeasurementAggregationProvenance | null | undefined,
): number {
  return value === null || value === undefined
    ? 0
    : AGGREGATION_AUTHORITY[value];
}

export function sameNaturalIdentity(
  row: Pick<Measurement, "measuredAt" | "sleepStage">,
  desired: ExternalMeasurementWrite,
): boolean {
  return (
    row.measuredAt.getTime() === desired.measuredAt.getTime() &&
    row.sleepStage === (desired.sleepStage ?? null)
  );
}

/** The advisory-lock keys of an entry's two identities, in lock order. */
export function lockKeys(desired: ExternalMeasurementWrite): string[] {
  const prefix = [desired.userId, desired.type, desired.source];
  return [
    JSON.stringify([...prefix, "external", desired.externalId]),
    JSON.stringify([
      ...prefix,
      "natural",
      desired.measuredAt.toISOString(),
      desired.sleepStage ?? null,
    ]),
  ].sort();
}

/** Whether the token that wrote a row can still write (`heldByAnotherToken`). */
export const TOKEN_HOLDER_SELECT = {
  ingestToken: {
    select: {
      revoked: true,
      permissions: true,
      expiresAt: true,
      lastUsedAt: true,
      name: true,
    },
  },
} satisfies Prisma.MeasurementSelect;

/**
 * The stored `EXTERNAL` row belongs to another bridge: it was written through
 * a different access token, and that token can still write. Such a row is
 * that bridge's reading, so another token's write never overwrites, moves or
 * retires it; the write is answered as a duplicate instead. A row without a
 * token (written before the column existed) and a row whose token was revoked,
 * has expired or has written nothing for `SILENT_TOKEN_MS` have no other
 * writer left to protect and reconcile as before, as does a deleted row. The
 * last case is a bridge reinstalled under a new token while the old one was
 * left in place: without it, the new token's corrections would be refused for
 * good.
 *
 * A `stats:` day total is the one exception that takes effect at once: a
 * reinstalled bridge sends the same day under the same id from a new token,
 * and refusing it froze the day at the old token's last total. It applies
 * only to a row holding that same `stats:` id, and only when the new token
 * belongs to the same client. A measurement token records no client or
 * device of its own (`Device` pairs only the app's sign-in), so the client
 * is the name the person gave the token: a new token under the old one's
 * name is that bridge again. Under any other name it is another bridge, and
 * its write waits for the 7-day rule like any other reading. The order of
 * two totals is kept by `statsComputedAt` (`isStaleStatsWrite`).
 */
export function heldByAnotherToken(
  stored: Pick<Measurement, "deletedAt" | "ingestTokenId" | "externalId"> & {
    ingestToken?: {
      revoked: boolean;
      permissions: readonly string[];
      expiresAt: Date | null;
      lastUsedAt: Date | null;
      name?: string;
    } | null;
  },
  desired: Pick<
    ExternalMeasurementWrite,
    "source" | "ingestTokenId" | "externalId"
  >,
  /** The writing token's name, read only for a `stats:` day total. */
  writerName: string | null = null,
  now: Date = new Date(),
): boolean {
  if (desired.source !== EXTERNAL_SOURCE) return false;
  if (stored.deletedAt != null || stored.ingestTokenId == null) return false;
  if (stored.ingestTokenId === (desired.ingestTokenId ?? null)) return false;
  const token = stored.ingestToken;
  if (
    sameDayTotal(stored, desired) &&
    sameClientName(token?.name, writerName)
  ) {
    return false;
  }
  if (token?.revoked) return false;
  if (token && isTokenExpired(token, now)) return false;
  const lastUsed = token?.lastUsedAt?.getTime();
  if (lastUsed !== undefined && now.getTime() - lastUsed > SILENT_TOKEN_MS) {
    return false;
  }
  return true;
}

/** The stored row is the `stats:` day total the entry names. */
function sameDayTotal(
  stored: Pick<Measurement, "externalId">,
  desired: Pick<ExternalMeasurementWrite, "externalId">,
): boolean {
  return (
    isStatsExternalId(desired.externalId) &&
    stored.externalId === desired.externalId
  );
}

function sameClientName(
  a: string | null | undefined,
  b: string | null | undefined,
): boolean {
  const norm = (n: string | null | undefined) => (n ?? "").trim().toLowerCase();
  return norm(a) !== "" && norm(a) === norm(b);
}

/** How long a token may write nothing before its rows stop being its own. */
export const SILENT_TOKEN_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * The first of an entry's identity hits that another token still holds, or
 * undefined. A hit is logged (`measurement.external.foreign_token_refused`),
 * because the bridge is answered `duplicate` and would not say so itself.
 * The writing token's name is read only when a hit is the `stats:` day total
 * the entry names, the one case it decides.
 */
export async function foreignTokenRow<
  T extends Parameters<typeof heldByAnotherToken>[0],
>(
  tx: Pick<Prisma.TransactionClient, "apiToken">,
  desired: ExternalMeasurementWrite,
  ...hits: Array<T | undefined>
) {
  const present = hits.filter((hit): hit is T => hit !== undefined);
  const writerName =
    desired.ingestTokenId && present.some((hit) => sameDayTotal(hit, desired))
      ? ((
          await tx.apiToken.findUnique({
            where: { id: desired.ingestTokenId },
            select: { name: true },
          })
        )?.name ?? null)
      : null;
  const row = present.find((hit) =>
    heldByAnotherToken(hit, desired, writerName),
  );
  if (row) {
    annotate({
      action: { name: "measurement.external.foreign_token_refused" },
      meta: { type: desired.type, sleep_stage: desired.sleepStage ?? null },
    });
  }
  return row;
}

/**
 * The stored `stats:` total was computed after the incoming one, so the
 * incoming write is an out-of-order replay. Compared only when both carry
 * `statsComputedAt`. A tombstone counts like a live row: it holds when its day
 * was found empty (`computedAt` on the by-external-ids delete, an emptied
 * Health Connect day), or when its last total was computed, and a total from
 * before that does not bring it back.
 */
export function isStaleStatsWrite(
  stored: Pick<Measurement, "statsComputedAt">,
  desired: ExternalMeasurementWrite,
): boolean {
  const incoming = desired.statsComputedAt;
  return (
    incoming instanceof Date && computedLater(stored.statsComputedAt, incoming)
  );
}

/**
 * The columns an overwrite writes besides the identity, read with the stored
 * row so `measurementWriteUnchanged` can compare them.
 */
export const WRITTEN_COLUMNS = {
  value: true,
  valueMin: true,
  valueMax: true,
  unit: true,
  timeZone: true,
  notes: true,
  notesEncrypted: true,
  externalSourceVersion: true,
  glucoseContext: true,
  rhythmClassification: true,
  deviceType: true,
  recordingMethod: true,
  ingestTokenId: true,
} satisfies Prisma.MeasurementSelect;

/**
 * An Apple Health sample's write, with what the stored row already knows about
 * where it came from left standing: its origin, how it came about, and a
 * glucose reading's context, which the person may have set. Only the value
 * and the instant are the sample's to correct. A `stats:` total describes no
 * single sample and is written as sent.
 */
export function keepingSampleDetail(
  stored: Pick<
    Measurement,
    "externalSourceVersion" | "recordingMethod" | "glucoseContext"
  >,
  desired: ExternalMeasurementWrite,
): ExternalMeasurementWrite {
  if (
    desired.source !== "APPLE_HEALTH" ||
    isStatsExternalId(desired.externalId)
  ) {
    return desired;
  }
  return {
    ...desired,
    externalSourceVersion: keptAppleHealthOrigin(
      stored.externalSourceVersion,
      desired.externalSourceVersion,
    ),
    ...(stored.recordingMethod !== null
      ? { recordingMethod: stored.recordingMethod }
      : {}),
    ...(stored.glucoseContext !== null
      ? { glucoseContext: stored.glucoseContext }
      : {}),
  };
}

/**
 * Whether the overwrite of a live row would write nothing new: every column
 * the entry carries already holds the entry's value. A provider re-reading an
 * overlap window sends the same readings every run; writing them again bumps
 * `updatedAt` and `syncVersion` and wakes everything downstream (rollups,
 * status cards, the devices' delta sync) for no change.
 *
 * A column the entry leaves undefined is not written, so it is not compared.
 * `statsComputedAt` is bookkeeping and not compared either, as in the batch
 * route's own check (`statsWriteUnchanged`); a later one is stored by itself
 * (`confirm-computed-at.ts`). A field `stored` does not carry
 * counts as changed, so a write column added later fails towards writing.
 */
export function measurementWriteUnchanged(
  stored: Readonly<Record<string, unknown>>,
  desired: ExternalMeasurementWrite,
): boolean {
  if (stored.deletedAt != null || stored.appleHealthDeletedAt != null) {
    return false;
  }
  const written: Record<string, unknown> = {
    ...desired,
    sleepStage: desired.sleepStage ?? null,
  };
  return Object.entries(written).every(([field, value]) => {
    if (value === undefined || field === "statsComputedAt") return true;
    if (!hasOwnKey(stored, field)) return false;
    return sameColumnValue(ownValue(stored, field), value);
  });
}

function sameColumnValue(stored: unknown, incoming: unknown): boolean {
  if (stored instanceof Date && incoming instanceof Date) {
    return stored.getTime() === incoming.getTime();
  }
  if (stored instanceof Uint8Array && incoming instanceof Uint8Array) {
    return Buffer.from(stored).equals(incoming);
  }
  return (stored ?? null) === (incoming ?? null);
}

/**
 * Whether a verdict changed any stored row: a write, a resurrection, or a
 * duplicate that retired a colliding row. A caller counts, refolds and
 * announces only these; an unchanged re-read (`duplicate`) and a refused
 * value (`rejected_range`) touched nothing.
 */
export function verdictChangedRows(
  verdict: MeasurementReconciliationVerdict,
): verdict is Exclude<
  MeasurementReconciliationVerdict,
  { status: "failed" | "rejected_range" | "excluded" }
> {
  switch (verdict.status) {
    case "inserted":
    case "updated":
    case "resurrected":
      return true;
    case "duplicate":
      return verdict.retiredCollisionId !== undefined;
    default:
      return false;
  }
}

/** The identity a verdict reports, without the columns the read carried. */
export function reconciledRow(
  row: ReconciledMeasurementRow,
): ReconciledMeasurementRow {
  return {
    id: row.id,
    type: row.type,
    measuredAt: row.measuredAt,
    externalId: row.externalId,
  };
}
