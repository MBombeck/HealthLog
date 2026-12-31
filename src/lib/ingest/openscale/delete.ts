/**
 * A deletion from openScale, held against a cleared user.
 *
 * openScale-sync posts `clear` once. When that post fails it turns into one
 * `delete` per weigh-in at the next start, and nothing in a `delete` tells the
 * two apart (`dirtyMark` and `drainQueue` in its `ServiceInterface.kt`). So a
 * few deletions a day are followed, and more than that, or one that would
 * leave nothing of several, is read as a cleared user: it is not followed, and
 * what the ones before it hid comes back.
 */
import type { MeasurementType, Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import {
  OPENSCALE_ID_PREFIX,
  sameOpenscaleValue,
} from "@/lib/import/openscale-reading";
import { EXTERNAL_SOURCE } from "@/lib/measurements/external-source";
import { checkRateLimit } from "@/lib/rate-limit";

import { openscaleUserMark } from "./user";
import {
  removeWeighIns,
  writeWeighIns,
  type OpenscaleBridge,
  type TouchedReading,
} from "./write";

/** Deleted weigh-ins followed per openScale user and day. */
export const FOLLOWED_DELETIONS = 3;
const DAY_MS = 24 * 60 * 60 * 1000;
/** How far back a cleared user's first deletions are taken back. */
const RESTORE_MS = 7 * DAY_MS;
/** A changed time is a delete and an insert, sent right after each other. */
const MOVE_MS = 5 * 60 * 1000;

const ROW = {
  type: true,
  value: true,
  measuredAt: true,
  externalId: true,
  deletedAt: true,
  createdAt: true,
} as const;

interface Row {
  type: MeasurementType;
  value: number;
  measuredAt: Date;
  externalId: string | null;
  deletedAt: Date | null;
  createdAt: Date;
}

export interface DeletedWeighIn {
  removed: TouchedReading[];
  /** Readings openScale deleted and HealthLog keeps. */
  kept: number;
  restored: TouchedReading[];
  failed: number;
}

export async function deleteWeighIn(
  bridge: OpenscaleBridge,
  measuredAt: Date,
  now: Date,
): Promise<DeletedWeighIn> {
  const own = {
    userId: bridge.userId,
    source: EXTERNAL_SOURCE,
    externalSourceVersion: openscaleUserMark(bridge.openscaleUser),
    externalId: { startsWith: OPENSCALE_ID_PREFIX },
    // One the person corrected stays anyway, so it does not count as left.
    OR: [{ recordingMethod: null }, { recordingMethod: { not: "MANUAL" } }],
  } satisfies Prisma.MeasurementWhereInput;
  const named = await prisma.measurement.count({
    where: { ...own, deletedAt: null, measuredAt },
  });
  if (named > 0) {
    const other = await prisma.measurement.findFirst({
      where: { ...own, deletedAt: null, measuredAt: { not: measuredAt } },
      select: { id: true },
    });
    const hidden = await hiddenWeighIns(own, now);
    const nothingLeft = other === null && hidden.length > 0;
    const { allowed } = await checkRateLimit(
      `ingest:openscale:delete:${bridge.userId}:${bridge.openscaleUser}`,
      FOLLOWED_DELETIONS,
      DAY_MS,
    );
    if (nothingLeft || !allowed) {
      const back = await writeWeighIns(
        bridge,
        hidden.map((rows) => ({
          measuredAt: rows[0]!.measuredAt,
          values: rows.map((row) => ({
            type: row.type,
            value: row.value,
            measuredAt: row.measuredAt,
            externalId: row.externalId!,
          })),
          named: new Set(rows.map((row) => row.type)),
          skipped: {},
        })),
      );
      return {
        removed: [],
        kept: named,
        restored: back.touched,
        failed: back.failed,
      };
    }
  }
  const removed = await removeWeighIns(bridge, [{ measuredAt }]);
  return { removed, kept: 0, restored: [], failed: 0 };
}

/**
 * The weigh-ins openScale's deletions hid lately, each as its rows. Not one
 * the person deleted, one that lost a single value, or one that moved.
 */
async function hiddenWeighIns(
  own: Prisma.MeasurementWhereInput,
  now: Date,
): Promise<Row[][]> {
  const since = new Date(now.getTime() - RESTORE_MS);
  const gone: Row[] = await prisma.measurement.findMany({
    where: { ...own, deletedAt: { gte: since }, deletedByPersonAt: null },
    select: ROW,
  });
  if (gone.length === 0) return [];
  const times = [...new Set(gone.map((row) => row.measuredAt.getTime()))];
  const [live, later]: [Array<{ measuredAt: Date }>, Row[]] = await Promise.all(
    [
      prisma.measurement.findMany({
        where: {
          ...own,
          deletedAt: null,
          measuredAt: { in: times.map((t) => new Date(t)) },
        },
        select: { measuredAt: true },
      }),
      prisma.measurement.findMany({
        where: { ...own, createdAt: { gte: since } },
        select: ROW,
      }),
    ],
  );
  const standing = new Set(live.map((row) => row.measuredAt.getTime()));
  return times
    .filter((t) => !standing.has(t))
    .map((t) => gone.filter((row) => row.measuredAt.getTime() === t))
    .filter((rows) => !moved(rows, later));
}

/** Whether the same values were stored for another time right after. */
function moved(rows: readonly Row[], later: readonly Row[]): boolean {
  return rows.every((row) =>
    later.some((next) => {
      const after = next.createdAt.getTime() - row.deletedAt!.getTime();
      return (
        next.type === row.type &&
        next.measuredAt.getTime() !== row.measuredAt.getTime() &&
        after >= 0 &&
        after <= MOVE_MS &&
        sameOpenscaleValue(next.value, row.value)
      );
    }),
  );
}
