/**
 * A reading the person deleted stays deleted after the nightly purge (#1815).
 *
 * The purge hard-deletes measurement tombstones older than the retention
 * horizon. A reading the person deleted keeps its tombstone instead, because
 * that tombstone is the only memory of the deletion: purged, the next re-read
 * of the same reading (a provider's backfill, an export import, the phone's
 * history walk) would write it back. Against a real Postgres:
 *
 *   - the purge removes a housekeeping tombstone past the horizon and keeps
 *     the person's;
 *   - after the purge, a provider re-read (update mode, re-scored), the bulk
 *     insert under the imports and the phone's batch reconcile all leave the
 *     reading deleted;
 *   - the kept tombstone stays out of the list read;
 *   - the disaster-recovery backup carries it with its stamp.
 */
import { beforeEach, describe, expect, it } from "vitest";

import { GET } from "@/app/api/measurements/route";
import { buildFullBackupPayload } from "@/lib/export/full-backup-payload";
import { insertNewMeasurementRows } from "@/lib/export/measurement-bulk-insert";
import { cleanupExpiredMeasurementTombstones } from "@/lib/jobs/measurement-tombstone-cleanup";
import { reconcileExternalMeasurementsInChunks } from "@/lib/measurements/reconcile-external-measurement";
import { TOMBSTONE_RETENTION_DAYS } from "@/lib/auth/native-client";

import { callRoute } from "../kit/call-route";
import { makeMeasurement, makeSession, makeUser } from "../kit/factories";
import { getPrismaClient, truncateAllTables } from "./setup";

const prisma = getPrismaClient();
const DAY = 86_400_000;
const AT = new Date("2026-06-01T07:00:00.000Z");

beforeEach(() => truncateAllTables(prisma));

describe("a person's deletion outlives the tombstone purge", () => {
  it("keeps the person's tombstone, purges housekeeping, and no later write brings the reading back", async () => {
    const user = await makeUser();
    const now = new Date();
    const old = new Date(now.getTime() - (TOMBSTONE_RETENTION_DAYS + 30) * DAY);

    const byPerson = await makeMeasurement(user, {
      type: "WEIGHT",
      value: 80,
      unit: "kg",
      source: "GARMIN",
      externalId: "garmin-weight-old",
      measuredAt: AT,
      deletedAt: old,
      deletedByPersonAt: old,
    });
    const housekeeping = await makeMeasurement(user, {
      type: "WEIGHT",
      value: 81,
      unit: "kg",
      source: "GARMIN",
      externalId: "garmin-weight-retired",
      measuredAt: new Date(AT.getTime() + DAY),
      deletedAt: old,
    });

    await cleanupExpiredMeasurementTombstones(prisma, now);

    expect(
      await prisma.measurement.findUnique({ where: { id: housekeeping.id } }),
    ).toBeNull();
    const kept = await prisma.measurement.findUniqueOrThrow({
      where: { id: byPerson.id },
    });
    expect(kept.deletedAt?.getTime()).toBe(old.getTime());
    expect(kept.deletedByPersonAt?.getTime()).toBe(old.getTime());

    // A provider re-read, the same value and a re-score.
    for (const value of [80, 79.6]) {
      const [verdict] = await reconcileExternalMeasurementsInChunks(
        prisma,
        [
          {
            userId: user.id,
            type: "WEIGHT",
            value,
            unit: "kg",
            source: "GARMIN",
            measuredAt: AT,
            externalId: "garmin-weight-old",
            externalSourceVersion: null,
            sleepStage: null,
            deviceType: null,
          },
        ],
        { exactExternalMatch: "update" },
      );
      expect(verdict).toMatchObject({ status: "duplicate", tombstoned: true });
    }

    // The bulk insert under an import: the tombstone holds the key.
    const inserted = await insertNewMeasurementRows(prisma, [
      {
        userId: user.id,
        type: "WEIGHT",
        value: 80,
        unit: "kg",
        source: "GARMIN",
        measuredAt: AT,
        externalId: "garmin-weight-old",
        externalSourceVersion: null,
        sleepStage: null,
        deviceType: null,
      },
    ]);
    expect(inserted).toEqual([]);

    expect(
      await prisma.measurement.count({
        where: { userId: user.id, deletedAt: null },
      }),
    ).toBe(0);

    // Out of the list read.
    const list = await callRoute<{ measurements: unknown[] }>(GET, {
      method: "GET",
      route: "/api/measurements",
      query: { type: "WEIGHT" },
      auth: await makeSession(user),
    });
    expect(list.status).toBe(200);
    expect(list.data.measurements).toEqual([]);

    // Carried by the disaster-recovery backup, with its stamp.
    const { payload } = await buildFullBackupPayload(prisma, user.id, {
      purpose: "disaster-recovery",
    });
    const carried = (
      payload as unknown as {
        measurements: Array<{
          externalId: string | null;
          deletedAt: string | null;
          deletedByPersonAt?: string | null;
        }>;
      }
    ).measurements.find((m) => m.externalId === "garmin-weight-old");
    expect(carried).toMatchObject({
      deletedAt: old.toISOString(),
      deletedByPersonAt: old.toISOString(),
    });
  });
});
