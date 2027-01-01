/**
 * Store, correct and take back the weigh-ins openScale-sync posts.
 *
 * Rows are `EXTERNAL` under the CSV import's ids, written by the measurement
 * reconciler, so `insert`, `update` and every re-send are the same upsert.
 * Before it, each value is held against the record:
 *
 *   - the person corrected or deleted it in HealthLog: it stays (`kept`);
 *   - the CSV import or Health Connect brought the same weigh-in, or another
 *     source holds the same value within a minute: no second reading
 *     (`duplicates`).
 *
 * What openScale deletes is taken back only where this webhook wrote it and
 * nobody touched it since. The rows are hidden without the person's mark
 * (`deletedByPersonAt`), so openScale can bring them back.
 */
import type { MeasurementType, Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { underMeasurementLock } from "@/lib/export/restore-lock";
import {
  OPENSCALE_ID_PREFIX,
  SAME_READING_WINDOW_MS,
  sameOpenscaleValue,
} from "@/lib/import/openscale-reading";
import { OPENSCALE_TYPES } from "@/lib/import/openscale-layout";
import { MEASURED_AT_TOLERANCE_MS } from "@/lib/measurements/cross-source-merge";
import { EXTERNAL_SOURCE } from "@/lib/measurements/external-source";
import { originApp } from "@/lib/measurements/reading-origin";
import type { ExternalMeasurementWrite } from "@/lib/measurements/reconcile-contract";
import { reconcileExternalMeasurementsInChunks } from "@/lib/measurements/reconcile-in-chunks";
import {
  heldByAnotherToken,
  TOKEN_HOLDER_SELECT,
  verdictChangedRows,
} from "@/lib/measurements/reconcile-rules";
import { ownRecord } from "@/lib/own-key";
import { UNWRITABLE_REASON } from "@/lib/prisma-errors";
import { deletedByPerson } from "@/lib/sync/tombstone-repost";
import { getUnitForType } from "@/lib/validations/measurement";

import { openscaleUserMark } from "./user";
import type { ReadWeighIn, WeighInValue } from "./weigh-in";

/** The bridge a row is written for. */
export interface OpenscaleBridge {
  userId: string;
  tokenId: string;
  openscaleUser: number;
}

export type TouchedReading = { type: MeasurementType; measuredAt: Date };

export interface WrittenWeighIns {
  inserted: number;
  updated: number;
  unchanged: number;
  duplicates: number;
  kept: number;
  /** Values that failed for a reason that may pass; the app sends again. */
  failed: number;
  skipped: Record<string, number>;
  insertedRows: Array<TouchedReading & { id: string }>;
  touched: TouchedReading[];
}

const LOOKUP_CHUNK = 50;

/** openScale-sync's own writes in Health Connect, whichever build wrote them. */
const isOpenscaleApp = (app: string | null) =>
  app !== null && /^com\.health\.openscale\b/.test(app);

const STORED_SELECT = {
  type: true,
  value: true,
  measuredAt: true,
  source: true,
  externalId: true,
  externalSourceVersion: true,
  recordingMethod: true,
  deletedAt: true,
  deletedByPersonAt: true,
} satisfies Prisma.MeasurementSelect;
type Stored = Prisma.MeasurementGetPayload<{ select: typeof STORED_SELECT }>;

const isOwn = (row: Pick<Stored, "source" | "externalId">) =>
  row.source === EXTERNAL_SOURCE &&
  row.externalId?.startsWith(OPENSCALE_ID_PREFIX) === true;

/** The stored rows that decide about `values`, deleted ones included. */
async function storedAround(
  userId: string,
  values: readonly WeighInValue[],
): Promise<Stored[]> {
  const byId = await prisma.measurement.findMany({
    where: {
      userId,
      source: { in: [EXTERNAL_SOURCE, "IMPORT"] },
      externalId: { in: values.map((v) => v.externalId) },
    },
    select: STORED_SELECT,
  });
  const instants = [...new Set(values.map((v) => v.measuredAt.getTime()))];
  const near = await prisma.measurement.findMany({
    where: {
      userId,
      type: { in: [...OPENSCALE_TYPES] },
      OR: instants.map((t) => ({
        measuredAt: {
          gte: new Date(t - SAME_READING_WINDOW_MS),
          lte: new Date(t + SAME_READING_WINDOW_MS),
        },
      })),
    },
    select: STORED_SELECT,
    // dense-take: a window is two minutes; a pulse stream of one reading a
    // second fills 121 rows of it, the other types a handful.
    take: LOOKUP_CHUNK * 200,
  });
  return [...byId, ...near];
}

/** What the record says about a value before it is written. */
function verdictOf(
  v: WeighInValue,
  stored: readonly Stored[],
): "write" | "kept" | "duplicate" {
  const at = v.measuredAt.getTime();
  const same = stored.filter((row) => row.type === v.type);
  const apart = (row: Stored) => Math.abs(row.measuredAt.getTime() - at);
  const own = same.filter(
    (row) =>
      isOwn(row) && (row.externalId === v.externalId || apart(row) === 0),
  );
  const twins = same.filter(
    (row) =>
      (row.source === "IMPORT" && row.externalId === v.externalId) ||
      (apart(row) <= MEASURED_AT_TOLERANCE_MS &&
        isOpenscaleApp(originApp(row.externalSourceVersion))),
  );
  if (
    [...own, ...twins].some(deletedByPerson) ||
    own.some((r) => r.deletedAt === null && r.recordingMethod === "MANUAL")
  ) {
    return "kept";
  }
  if (own.some((row) => row.deletedAt === null)) return "write";
  const held = same.some(
    (row) =>
      row.deletedAt === null &&
      !isOwn(row) &&
      ((row.source === EXTERNAL_SOURCE && apart(row) === 0) ||
        (apart(row) <= SAME_READING_WINDOW_MS &&
          sameOpenscaleValue(row.value, v.value))),
  );
  return held || twins.some((row) => row.deletedAt === null)
    ? "duplicate"
    : "write";
}

/** Lets the first value per metric and time of a message through. */
function firstOfEach(): (v: WeighInValue) => boolean {
  const seen = new Set<string>();
  return (v) => {
    const keys = [v.externalId, `${v.type}@${v.measuredAt.getTime()}`];
    if (keys.some((key) => seen.has(key))) return false;
    keys.forEach((key) => seen.add(key));
    return true;
  };
}

export async function writeWeighIns(
  bridge: OpenscaleBridge,
  weighIns: readonly ReadWeighIn[],
): Promise<WrittenWeighIns> {
  const out: WrittenWeighIns = {
    inserted: 0,
    updated: 0,
    unchanged: 0,
    duplicates: 0,
    kept: 0,
    failed: 0,
    skipped: ownRecord<number>(),
    insertedRows: [],
    touched: [],
  };
  const leaveOut = (reason: string) => {
    out.skipped[reason] = (out.skipped[reason] ?? 0) + 1;
  };

  const batch: ExternalMeasurementWrite[] = [];
  const isFirst = firstOfEach();
  for (let i = 0; i < weighIns.length; i += LOOKUP_CHUNK) {
    const values = weighIns
      .slice(i, i + LOOKUP_CHUNK)
      .flatMap((weighIn) => weighIn.values)
      .filter(isFirst);
    if (values.length === 0) continue;
    const stored = await storedAround(bridge.userId, values);
    for (const v of values) {
      const verdict = verdictOf(v, stored);
      if (verdict === "kept") out.kept += 1;
      else if (verdict === "duplicate") out.duplicates += 1;
      else {
        batch.push({
          ...v,
          userId: bridge.userId,
          unit: getUnitForType(v.type),
          source: EXTERNAL_SOURCE,
          ingestTokenId: bridge.tokenId,
          externalSourceVersion: openscaleUserMark(bridge.openscaleUser),
        });
      }
    }
  }

  const verdicts = await reconcileExternalMeasurementsInChunks(
    prisma,
    batch,
    { exactExternalMatch: "update" },
    { onChunkFailure: "per-entry" },
  );
  for (const verdict of verdicts) {
    if (verdictChangedRows(verdict)) {
      out.touched.push(
        { type: verdict.row.type, measuredAt: verdict.row.measuredAt },
        ...(verdict.dirtyIdentities ?? []),
      );
    }
    switch (verdict.status) {
      case "inserted":
      case "resurrected":
        out.inserted += 1;
        out.insertedRows.push(verdict.row);
        break;
      case "updated":
        out.updated += 1;
        break;
      case "duplicate":
        if (verdict.unchanged) out.unchanged += 1;
        else if (verdict.tombstoned) out.kept += 1;
        else out.duplicates += 1;
        break;
      case "rejected_range":
        leaveOut("out_of_range");
        break;
      case "excluded":
        leaveOut("sync_excluded");
        break;
      case "failed":
        if (verdict.error.kind === "refused") leaveOut(UNWRITABLE_REASON);
        else out.failed += 1;
    }
  }
  return out;
}

/** A weigh-in to take back; `except` names the metrics that stay. */
export interface Removal {
  measuredAt: Date;
  except?: ReadonlySet<MeasurementType>;
}

const REMOVE_CHUNK = 200;

/**
 * Hide what this webhook wrote at the given instants. A row the person
 * corrected stays, and so does one another token still holds. Each chunk's
 * rows go into `removed` once they are gone, so a later failure does not
 * hide them from the caller.
 */
export async function removeWeighIns(
  bridge: OpenscaleBridge,
  removals: readonly Removal[],
  removed: TouchedReading[],
): Promise<void> {
  for (let i = 0; i < removals.length; i += REMOVE_CHUNK) {
    const chunk = new Map(
      removals
        .slice(i, i + REMOVE_CHUNK)
        .map((r) => [r.measuredAt.getTime(), r.except]),
    );
    removed.push(
      ...(await underMeasurementLock(prisma, bridge.userId, async (tx) => {
        const rows = await tx.measurement.findMany({
          where: {
            userId: bridge.userId,
            source: EXTERNAL_SOURCE,
            type: { in: [...OPENSCALE_TYPES] },
            externalId: { startsWith: OPENSCALE_ID_PREFIX },
            deletedAt: null,
            measuredAt: { in: [...chunk.keys()].map((t) => new Date(t)) },
          },
          select: {
            id: true,
            type: true,
            measuredAt: true,
            externalId: true,
            recordingMethod: true,
            deletedAt: true,
            ingestTokenId: true,
            ...TOKEN_HOLDER_SELECT,
          },
        });
        const gone = rows.filter(
          (row) =>
            row.recordingMethod !== "MANUAL" &&
            chunk.get(row.measuredAt.getTime())?.has(row.type) !== true &&
            !heldByAnotherToken(row, {
              source: EXTERNAL_SOURCE,
              ingestTokenId: bridge.tokenId,
              externalId: row.externalId!,
            }),
        );
        if (gone.length > 0) {
          await tx.measurement.updateMany({
            where: { id: { in: gone.map((row) => row.id) } },
            data: { deletedAt: new Date(), syncVersion: { increment: 1 } },
          });
        }
        return gone.map(({ type, measuredAt }) => ({ type, measuredAt }));
      })),
    );
  }
}
