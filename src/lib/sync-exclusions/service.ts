/**
 * The person's sync exclusions (#1814): list, add and remove them.
 *
 * Adding a date range also deletes, as the person's own deletion
 * (`personDeletion`), the readings of that metric already stored from that
 * source in the range: they are hidden for good, and no later correction from
 * the provider writes them back. Switching a metric off keeps what is stored
 * and only stops what comes next; "Delete all matching" on the measurement
 * list removes the rest when wanted. A record stored beside a hidden reading
 * (`SYNC_EXCLUSION_COMPANIONS`) goes with it, so a hidden range of screen
 * time takes its day rows, categories and app names included, and a hidden
 * range of steps the hourly profile of the days it touches.
 *
 * The rule speaks about its source only. Where a hidden reading had replaced
 * its Apple Health copy, the copy comes back with it
 * (`measurements/relayed-copies.ts`), and it stays the one that counts when
 * the rule goes: what a range hid stays deleted. An Android phone's record of
 * a hidden reading was never kept, so the phone is asked for it again.
 *
 * An account holds at most `MAX_SYNC_EXCLUSIONS` rules, and one rule per
 * source, metric and range (a unique index, migration 0703).
 */
import type {
  MeasurementSource,
  MeasurementType,
} from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { underMeasurementLock } from "@/lib/export/restore-lock";
import { isP2002 } from "@/lib/prisma-errors";
import { canonicalDailyTimestamp } from "@/lib/measurements/consolidation-tz";
import { askAfterExclusion, askForLeftOut } from "@/lib/health-connect/rereads";
import { reviveRelayedCopies } from "@/lib/measurements/relayed-copies";
import { listLiveMeasurementTypes } from "@/lib/measurements/live-types";
import { collapseToTypeDayKeys } from "@/lib/rollups/measurement-rollups";
import {
  MAX_SYNC_EXCLUSIONS,
  SYNC_EXCLUSION_COMPANIONS,
} from "@/lib/sync-exclusions/filter";
import { personDeletion } from "@/lib/sync/tombstone-repost";
import { dateOnlyKey } from "@/lib/tz/date-only";
import { shiftDateKey } from "@/lib/tz/format";
import { startOfLocalDayKey } from "@/lib/tz/local-day";

/** The sources the settings offer exclusions for: the measurement syncs. */
export const SYNC_EXCLUSION_SOURCES = [
  "APPLE_HEALTH",
  "HEALTH_CONNECT",
  "WITHINGS",
  "WHOOP",
  "GOOGLE_HEALTH",
  "GARMIN",
  "OURA",
  "POLAR",
  "NIGHTSCOUT",
] as const satisfies readonly MeasurementSource[];
export type SyncExclusionSource = (typeof SYNC_EXCLUSION_SOURCES)[number];

/** Readings tombstoned per transaction when a range is saved. */
const HIDE_CHUNK = 1000;

export interface SyncExclusionView {
  source: SyncExclusionSource;
  /** The metrics this source wrote or a rule names, in enum order. */
  types: MeasurementType[];
  rules: Array<{
    id: string;
    type: MeasurementType;
    fromAt: Date | null;
    toAt: Date | null;
  }>;
}

export async function listSyncExclusions(
  userId: string,
  source: SyncExclusionSource,
): Promise<SyncExclusionView> {
  const [live, rules] = await Promise.all([
    listLiveMeasurementTypes(userId, { source }),
    prisma.syncExclusion.findMany({
      where: { userId, source },
      orderBy: [{ type: "asc" }, { fromAt: "asc" }, { createdAt: "asc" }],
      select: { id: true, type: true, fromAt: true, toAt: true },
    }),
  ]);
  const types = [...new Set([...live, ...rules.map((r) => r.type)])].sort();
  return { source, types, rules };
}

export type AddSyncExclusionOutcome =
  | {
      kind: "added" | "exists";
      id: string;
      hidden: number;
      /** The distinct `(type, day)` keys the hidden readings dirtied. */
      touched: Array<{ type: MeasurementType; measuredAt: Date }>;
    }
  | { kind: "limit" };

/**
 * Switch a metric off (`fromAt` and `toAt` both absent), or ignore a range of
 * it. A rule saved twice, at once or later, keeps its one row. Saving a range
 * again hides what it holds again, so a save whose hiding was cut off
 * finishes on the next try.
 */
export async function addSyncExclusion(
  userId: string,
  rule: {
    source: SyncExclusionSource;
    type: MeasurementType;
    fromAt?: Date;
    toAt?: Date;
  },
): Promise<AddSyncExclusionOutcome> {
  const fromAt = rule.fromAt ?? null;
  const toAt = rule.toAt ?? null;
  const key = { userId, source: rule.source, type: rule.type, fromAt, toAt };
  const saved = await saveRule(key);
  if (saved.kind === "limit") return saved;
  if (!fromAt && !toAt) {
    return { kind: saved.kind, id: saved.id, hidden: 0, touched: [] };
  }
  const { hidden, touched } = await hideStoredReadings(
    userId,
    rule.source,
    rule.type,
    fromAt,
    toAt,
  );
  for (const [model, leads] of Object.entries(SYNC_EXCLUSION_COMPANIONS)) {
    if (!(leads as readonly MeasurementType[]).includes(rule.type)) continue;
    await HIDE_COMPANION[model as keyof typeof SYNC_EXCLUSION_COMPANIONS](
      userId,
      rule.source,
      rule.type,
      fromAt,
      toAt,
    );
  }
  return { kind: saved.kind, id: saved.id, hidden, touched };
}

const DAY_MS = 86_400_000;

/**
 * Per companion record, how a hidden range of its lead reading takes the
 * companion's rows with it. Keyed by the companion map, so a companion
 * without one fails the typecheck.
 */
const HIDE_COMPANION: {
  [model in keyof typeof SYNC_EXCLUSION_COMPANIONS]: (
    userId: string,
    source: SyncExclusionSource,
    type: MeasurementType,
    fromAt: Date | null,
    toAt: Date | null,
  ) => Promise<void>;
} = {
  // The day row of each day whose figure the range covers: the figure's
  // instant is local noon in the account's zone, as the sync anchors it.
  screenTimeDay: async (userId, source, _type, fromAt, toAt) => {
    if (source !== "HEALTH_CONNECT") return;
    const { timezone } = await prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: { timezone: true },
    });
    const rows = await prisma.screenTimeDay.findMany({
      where: {
        userId,
        day: {
          ...(fromAt && { gte: new Date(fromAt.getTime() - DAY_MS) }),
          ...(toAt && { lte: new Date(toAt.getTime() + DAY_MS) }),
        },
      },
      select: { id: true, day: true },
    });
    const covered = rows.filter((row) => {
      const at = canonicalDailyTimestamp(dateOnlyKey(row.day), timezone);
      return (!fromAt || at >= fromAt) && (!toAt || at <= toAt);
    });
    if (covered.length === 0) return;
    await prisma.screenTimeDay.deleteMany({
      where: { userId, id: { in: covered.map((row) => row.id) } },
    });
  },
  // Every day of the metric's intraday profile the range touches, in the
  // zone the day was cut in. A profile is one day's 24 running totals and
  // cannot lose a part of its day, so a day the range covers in part goes
  // whole; the profile is built from Apple Health alone. A later post of
  // that day's hours rebuilds it from the hours outside the range only.
  intradayCumulativeProfile: async (userId, source, type, fromAt, toAt) => {
    if (source !== "APPLE_HEALTH") return;
    const rows = await prisma.intradayCumulativeProfile.findMany({
      where: {
        userId,
        type,
        dateKey: {
          ...(fromAt && { gte: utcDayKey(fromAt, -1) }),
          ...(toAt && { lte: utcDayKey(toAt, 1) }),
        },
      },
      select: { id: true, dateKey: true, timezone: true },
    });
    const touched = rows.filter((row) => {
      const start = startOfLocalDayKey(row.dateKey, row.timezone);
      const end = startOfLocalDayKey(
        shiftDateKey(row.dateKey, 1),
        row.timezone,
      );
      return (!toAt || start <= toAt) && (!fromAt || end > fromAt);
    });
    if (touched.length === 0) return;
    await prisma.intradayCumulativeProfile.deleteMany({
      where: { userId, id: { in: touched.map((row) => row.id) } },
    });
  },
};

/** The UTC calendar day of `at`, moved by `days`: a bound wide of any zone. */
function utcDayKey(at: Date, days: number): string {
  // eslint-disable-next-line healthlog/no-utc-day-key -- UTC by design: a coarse bound over every zone a profile row may carry; each row is then read in its own zone
  return shiftDateKey(at.toISOString().slice(0, 10), days);
}

/**
 * The rule's row: the one that exists, or a new one while the account is
 * under the bound. One account's saves take turns, so two at once can
 * neither both create nor both pass the bound; the unique index backs that.
 */
async function saveRule(key: {
  userId: string;
  source: SyncExclusionSource;
  type: MeasurementType;
  fromAt: Date | null;
  toAt: Date | null;
}): Promise<{ kind: "added" | "exists"; id: string } | { kind: "limit" }> {
  const find = (db: Pick<typeof prisma, "syncExclusion">) =>
    db.syncExclusion.findFirst({ where: key, select: { id: true } });
  try {
    return await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 AS "locked" FROM (SELECT pg_advisory_xact_lock(hashtextextended(${`sync-exclusions:${key.userId}`}, 0))) AS lock`;
      const existing = await find(tx);
      if (existing) return { kind: "exists" as const, id: existing.id };
      const held = await tx.syncExclusion.count({
        where: { userId: key.userId },
      });
      if (held >= MAX_SYNC_EXCLUSIONS) return { kind: "limit" as const };
      const created = await tx.syncExclusion.create({
        data: key,
        select: { id: true },
      });
      return { kind: "added" as const, id: created.id };
    });
  } catch (err) {
    // A restore wrote the same rule between the lookup and the insert.
    if (!isP2002(err)) throw err;
    const existing = await find(prisma);
    if (!existing) throw err;
    return { kind: "exists", id: existing.id };
  }
}

/** Tombstone, as the person's deletion, what the range already holds. */
async function hideStoredReadings(
  userId: string,
  source: SyncExclusionSource,
  type: MeasurementType,
  fromAt: Date | null,
  toAt: Date | null,
): Promise<{
  hidden: number;
  touched: Array<{ type: MeasurementType; measuredAt: Date }>;
}> {
  const where = {
    userId,
    source,
    type,
    deletedAt: null,
    measuredAt: {
      ...(fromAt && { gte: fromAt }),
      ...(toAt && { lte: toAt }),
    },
  };
  const deletion = personDeletion();
  const touched = new Map<
    string,
    { type: MeasurementType; measuredAt: Date }
  >();
  let hidden = 0;
  for (;;) {
    const batch = await prisma.measurement.findMany({
      where,
      select: { id: true },
      orderBy: { id: "asc" },
      // dense-take: one chunk of the delete; each pass tombstones what it
      // read, and the loop reads the next chunk until none is left.
      take: HIDE_CHUNK,
    });
    if (batch.length === 0) break;
    const { readings, back } = await underMeasurementLock(
      prisma,
      userId,
      async (tx) => {
        // Only what this pass hid: a row may have gone since it was read.
        const readings = await tx.measurement.updateManyAndReturn({
          where: {
            id: { in: batch.map((r) => r.id) },
            userId,
            deletedAt: null,
          },
          data: { ...deletion, syncVersion: { increment: 1 } },
          select: { type: true, measuredAt: true },
        });
        const back = await reviveRelayedCopies(tx, userId, source, readings);
        await askForLeftOut(tx, userId, source, readings);
        return { readings, back };
      },
    );
    for (const key of collapseToTypeDayKeys([...readings, ...back])) {
      touched.set(key.measuredAt.toISOString(), key);
    }
    hidden += readings.length;
    if (readings.length === 0) break;
  }
  return { hidden, touched: [...touched.values()] };
}

/** The rule's own source and type, or null when it is not the caller's. */
export async function removeSyncExclusion(
  userId: string,
  id: string,
): Promise<{ source: MeasurementSource; type: MeasurementType } | null> {
  const rule = await prisma.syncExclusion.findFirst({
    where: { id, userId },
    select: {
      id: true,
      source: true,
      type: true,
      fromAt: true,
      toAt: true,
      createdAt: true,
    },
  });
  if (!rule) return null;
  await prisma.$transaction(async (tx) => {
    await tx.syncExclusion.delete({ where: { id: rule.id } });
    // The phone counts what it was refused as settled; it has to be asked,
    // and nothing asks later if the rule went without it.
    if (rule.source === "HEALTH_CONNECT") {
      await askAfterExclusion(tx, userId, rule);
    }
  });
  return { source: rule.source, type: rule.type };
}
