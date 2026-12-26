/**
 * Asking the account's Android phones to read a type again.
 *
 * An answer in a 200 is final for the phone: it moves its change token past a
 * record the server turned away, and Health Connect hands an unchanged record
 * over only once. So when the server wants what it turned away or lost, it has
 * to ask. It asks in `GET /api/health-connect/state` (`rereads`), per record
 * type or day total, with a key that changes with each request and, where it
 * is known, the instant to read from. The phone reads the type again once per
 * key and keeps its change token, so nothing deleted since is missed. A record
 * sent again lands on its own row.
 *
 * Asked for:
 *   - after a sync exclusion is removed, what was answered `excluded`;
 *   - after a restore, what arrived since the backup was made;
 *   - after a reading of another source is hidden or withdrawn, the phone's
 *     own record of it, left out beside that one and never kept;
 *   - in migration 0711, the nutrients of meals sent before the server took
 *     them.
 *
 * A request reaches no further back than it has to. A reading the person
 * deleted is remembered for good and never comes back this way, but a deleted
 * meal is forgotten after `TOMBSTONE_RETENTION_DAYS`, so old meals are asked
 * for no further back than that.
 */
import { TOMBSTONE_RETENTION_DAYS } from "@/lib/auth/native-client";
import type {
  MeasurementSource,
  MeasurementType,
  PrismaClient,
} from "@/generated/prisma/client";
import { DAILY_METRIC_TYPE } from "@/lib/import/health-connect/records";
import { MEASURED_AT_TOLERANCE_MS } from "@/lib/measurements/cross-source-merge";
import {
  HC_DAILY_METRICS,
  HC_INSTANT_RECORD_TABLES,
  HC_SYNC_RECORD_TYPES,
} from "@/lib/validations/health-connect-sync";
import { SCREEN_TIME_DAY_METRIC } from "@/lib/screen-time/categories";
import { SCREEN_TIME_FIGURES } from "@/lib/screen-time/day-rule";

import { HC_DEVICE_BUNDLE_ID } from "./pairing";
import { RECORD_MEASUREMENT_TYPES } from "./record-types";

const DAY_MS = 86_400_000;

/** Everything a phone can be asked for. */
const ALL_KINDS: readonly string[] = [
  ...HC_SYNC_RECORD_TYPES,
  ...HC_DAILY_METRICS,
  SCREEN_TIME_DAY_METRIC,
];

/** The record types and day totals a measurement type arrives as. */
export function rereadKindsOf(type: MeasurementType): string[] {
  return [
    ...Object.entries(RECORD_MEASUREMENT_TYPES)
      .filter(([, types]) => types.includes(type))
      .map(([record]) => record),
    ...Object.entries(DAILY_METRIC_TYPE)
      .filter(([, metric]) => metric.type === type)
      .map(([metric]) => metric),
    ...((SCREEN_TIME_FIGURES as readonly string[]).includes(type)
      ? [SCREEN_TIME_DAY_METRIC]
      : []),
  ];
}

type Db = Pick<PrismaClient, "device" | "measurement" | "$executeRawUnsafe">;

/** How long a phone's first read of its history may take. */
const FIRST_READ_MS = 7 * DAY_MS;

/**
 * Ask for `kinds` from `from` on (null for the whole history). A request a
 * phone may not have seen yet is widened, never narrowed. An account without
 * a paired phone has nobody to ask.
 */
async function ask(
  db: Db,
  userId: string,
  kinds: readonly string[],
  from: Date | null,
): Promise<void> {
  if (kinds.length === 0) return;
  await db.$executeRawUnsafe(
    `INSERT INTO "health_connect_rereads" AS r ("user_id", "kind", "asked_at", "from_at")
     SELECT $1, k.kind, $3::timestamp(3), $4::timestamp(3)
       FROM unnest($2::text[]) AS k(kind)
      WHERE EXISTS (
        SELECT 1 FROM "devices" WHERE "user_id" = $1 AND "bundle_id" = $5)
     ON CONFLICT ("user_id", "kind") DO UPDATE
        SET "asked_at" = EXCLUDED."asked_at",
            "from_at" = CASE
              WHEN r."from_at" IS NULL OR EXCLUDED."from_at" IS NULL THEN NULL
              ELSE LEAST(r."from_at", EXCLUDED."from_at")
            END`,
    userId,
    [...kinds],
    utcWall(new Date()),
    from && utcWall(from),
    HC_DEVICE_BUNDLE_ID,
  );
}

/** An instant as UTC wall time, the way Prisma stores a DateTime. */
function utcWall(at: Date): string {
  return at.toISOString().replace("Z", "");
}

/**
 * After a restore: everything, from the day before the backup was made. What
 * the phones brought since then went with the restore.
 */
export async function askAfterRestore(
  db: Db,
  userId: string,
  exportedAt: Date,
): Promise<void> {
  await ask(db, userId, ALL_KINDS, new Date(exportedAt.getTime() - DAY_MS));
}

/**
 * After a Health Connect exclusion is gone: what it kept out. A rule kept out
 * what arrived while it stood, so for the phones that had read their history
 * before it, that begins the day before it was made. A phone paired under the
 * rule or in the week before it (its first read may not have been through)
 * had history turned away, so had a phone that was allowed to read the type
 * only while the rule stood, and so had a range that was over before the rule
 * was made.
 */
export async function askAfterExclusion(
  db: Db,
  userId: string,
  rule: {
    type: MeasurementType;
    fromAt: Date | null;
    toAt: Date | null;
    createdAt: Date;
  },
): Promise<void> {
  const readingHistory = await db.device.findFirst({
    where: {
      userId,
      bundleId: HC_DEVICE_BUNDLE_ID,
      createdAt: { gte: new Date(rule.createdAt.getTime() - FIRST_READ_MS) },
    },
    select: { id: true },
  });
  const readBefore = await db.measurement.findFirst({
    where: {
      userId,
      type: rule.type,
      source: "HEALTH_CONNECT",
      createdAt: { lt: rule.createdAt },
    },
    select: { id: true },
  });
  const pastRange = rule.toAt !== null && rule.toAt < rule.createdAt;
  const since = new Date(rule.createdAt.getTime() - DAY_MS);
  const from =
    readingHistory ||
    !readBefore ||
    pastRange ||
    (rule.fromAt && rule.fromAt > since)
      ? rule.fromAt
      : since;
  await ask(db, userId, rereadKindsOf(rule.type), from);
}

/**
 * After readings of `source` went, hidden by an ignored range or withdrawn by
 * the provider: the same readings, which the write path leaves out while
 * another source states them (`same_reading_other_source`). Only the single
 * readings take that check, from the oldest that went.
 */
export async function askForLeftOut(
  db: Db,
  userId: string,
  source: MeasurementSource,
  gone: ReadonlyArray<{ type: MeasurementType; measuredAt: Date }>,
): Promise<void> {
  if (source === "HEALTH_CONNECT") return;
  for (const [type, readings] of Map.groupBy(gone, (r) => r.type)) {
    const oldest = readings.reduce(
      (min, r) => Math.min(min, r.measuredAt.getTime()),
      Infinity,
    );
    await ask(
      db,
      userId,
      rereadKindsOf(type).filter((kind) => kind in HC_INSTANT_RECORD_TABLES),
      new Date(oldest - MEASURED_AT_TOLERANCE_MS),
    );
  }
}

/**
 * The requests `state` hands a phone: the kinds the server takes now, asked
 * for after the phone was paired. A phone paired later reads its whole
 * history anyway.
 */
export async function readRereads(
  prisma: Pick<PrismaClient, "healthConnectReread">,
  userId: string,
  pairedAt: Date,
  wanted: readonly string[],
): Promise<Record<string, { key: string; from: string | null }>> {
  const rows = await prisma.healthConnectReread.findMany({
    where: {
      userId,
      kind: { in: [...wanted] },
      askedAt: { gt: pairedAt },
    },
    orderBy: { kind: "asc" },
  });
  const mealsRemembered = new Date(
    Date.now() - TOMBSTONE_RETENTION_DAYS * DAY_MS,
  );
  return Object.fromEntries(
    rows.map((row) => {
      const from =
        row.fromAt ?? (row.kind === "NutritionRecord" ? mealsRemembered : null);
      return [
        row.kind,
        {
          key: row.askedAt.toISOString(),
          from: from?.toISOString() ?? null,
        },
      ];
    }),
  );
}
