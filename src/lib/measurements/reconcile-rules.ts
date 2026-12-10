/**
 * The comparisons the measurement reconciler decides by, beside it so it
 * stays readable: which of two `stats:` aggregates is the authority, whether
 * a row already holds an entry's natural identity, and whether an incoming
 * `stats:` total was computed before the stored one.
 */
import { hasOwnKey, ownValue } from "@/lib/own-key";
import { EXTERNAL_SOURCE } from "@/lib/measurements/external-source";
import { annotate } from "@/lib/logging/context";
import { isStatsExternalId } from "@/lib/measurements/batch-ingest/entries";
import type {
  Prisma,
  Measurement,
  MeasurementAggregationProvenance,
} from "@/generated/prisma/client";
import type {
  ExternalMeasurementWrite,
  MeasurementReconciliationVerdict,
  ReconciledMeasurementRow,
} from "@/lib/measurements/reconcile-external-measurement";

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
  ingestToken: { select: { revoked: true, expiresAt: true, lastUsedAt: true } },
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
 * A `stats:` row is never held. It is the day total under the id the phone
 * names the day by, one row whoever sends it, so a new token after a
 * reinstall is the same writer and its total replaces the old one at once;
 * refusing it froze the day at the old token's last total. Its order is kept
 * by `statsComputedAt` (`isStaleStatsWrite`), not by the token.
 */
export function heldByAnotherToken(
  stored: Pick<Measurement, "deletedAt" | "ingestTokenId"> & {
    ingestToken?: {
      revoked: boolean;
      expiresAt: Date | null;
      lastUsedAt: Date | null;
    } | null;
  },
  desired: ExternalMeasurementWrite,
  now: Date = new Date(),
): boolean {
  if (desired.source !== EXTERNAL_SOURCE) return false;
  if (isStatsExternalId(desired.externalId)) return false;
  if (stored.deletedAt != null || stored.ingestTokenId == null) return false;
  if (stored.ingestTokenId === (desired.ingestTokenId ?? null)) return false;
  const token = stored.ingestToken;
  if (token?.revoked) return false;
  if (token?.expiresAt && token.expiresAt.getTime() <= now.getTime()) {
    return false;
  }
  const lastUsed = token?.lastUsedAt?.getTime();
  if (lastUsed !== undefined && now.getTime() - lastUsed > SILENT_TOKEN_MS) {
    return false;
  }
  return true;
}

/** How long a token may write nothing before its rows stop being its own. */
export const SILENT_TOKEN_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * The first of an entry's identity hits that another token still holds, or
 * undefined. A hit is logged (`measurement.external.foreign_token_refused`),
 * because the bridge is answered `duplicate` and would not say so itself.
 */
export function foreignTokenRow<
  T extends Parameters<typeof heldByAnotherToken>[0],
>(hits: ReadonlyArray<T | undefined>, desired: ExternalMeasurementWrite) {
  const row = hits.find(
    (hit): hit is T => hit !== undefined && heldByAnotherToken(hit, desired),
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
 * incoming write is an out-of-order replay. Only a live row and an entry that
 * both carry `statsComputedAt` are compared.
 */
export function isStaleStatsWrite(
  stored: Pick<Measurement, "deletedAt" | "statsComputedAt">,
  desired: ExternalMeasurementWrite,
): boolean {
  const incoming = desired.statsComputedAt;
  return (
    stored.deletedAt == null &&
    stored.statsComputedAt != null &&
    incoming instanceof Date &&
    stored.statsComputedAt.getTime() > incoming.getTime()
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
  ingestTokenId: true,
} satisfies Prisma.MeasurementSelect;

/**
 * Whether the overwrite of a live row would write nothing new: every column
 * the entry carries already holds the entry's value. A provider re-reading an
 * overlap window sends the same readings every run; writing them again bumps
 * `updatedAt` and `syncVersion` and wakes everything downstream (rollups,
 * status cards, the devices' delta sync) for no change.
 *
 * A column the entry leaves undefined is not written, so it is not compared.
 * `statsComputedAt` is bookkeeping and not compared either, as in the batch
 * route's own check (`statsWriteUnchanged`). A field `stored` does not carry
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
  { status: "failed" | "rejected_range" }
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
