/**
 * Migrations 0703 and 0704, against a real Postgres.
 *
 * 0704 removes the screen-time day rows the person kept out of the Health
 * Connect sync: a row a rule covers that has no SCREEN_TIME figure for its
 * day, and a row a range covers whose figure is not live (the range hid it
 * for good). A row whose figure was stored before a switch-off stays, and so
 * does a day outside a range.
 *
 * 0703 keeps the oldest of equal rules before its unique index, so an account
 * that saved one rule twice upgrades.
 *
 * The container applies every migration before any row exists, so the test
 * seeds the rows and runs the shipped block again, read from the migration
 * file itself rather than copied.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";

import { getPrismaClient, truncateAllTables } from "./setup";
import { makeUser } from "../kit/factories";

const prisma = getPrismaClient();

function shipped(name: string): string {
  return readFileSync(
    join(process.cwd(), `prisma/migrations/${name}/migration.sql`),
    "utf8",
  );
}

beforeEach(() => truncateAllTables(prisma));

async function dayRow(userId: string, day: string) {
  await prisma.screenTimeDay.create({
    data: {
      userId,
      day: new Date(`${day}T00:00:00.000Z`),
      computedAt: new Date(`${day}T22:00:00.000Z`),
      categories: { social: 30 },
      appsEncrypted: Buffer.from("sealed"),
    },
  });
}

async function figure(userId: string, day: string, deleted = false) {
  await prisma.measurement.create({
    data: {
      userId,
      type: "SCREEN_TIME",
      value: 30,
      unit: "min",
      source: "HEALTH_CONNECT",
      // Local noon in Berlin, summer time.
      measuredAt: new Date(`${day}T10:00:00.000Z`),
      externalId: `stats:screen-time:${day}`,
      ...(deleted && {
        deletedAt: new Date("2026-07-10T00:00:00.000Z"),
        deletedByPersonAt: new Date("2026-07-10T00:00:00.000Z"),
      }),
    },
  });
}

describe("0704: screen-time day rows kept out", () => {
  it("removes a covered row without a figure, and keeps the rest", async () => {
    const off = await makeUser({ timezone: "Europe/Berlin" });
    const ranged = await makeUser({ timezone: "Europe/Berlin" });
    const free = await makeUser({ timezone: "Europe/Berlin" });

    await prisma.syncExclusion.createMany({
      data: [
        { userId: off.id, source: "HEALTH_CONNECT", type: "SCREEN_TIME" },
        {
          userId: ranged.id,
          source: "HEALTH_CONNECT",
          type: "SCREEN_TIME",
          fromAt: new Date("2026-07-02T00:00:00.000Z"),
          toAt: new Date("2026-07-04T23:59:59.999Z"),
        },
        // Another source's rule covers nothing here.
        { userId: free.id, source: "GARMIN", type: "SCREEN_TIME" },
      ],
    });

    // Switched off: a row without its figure goes, one stored before stays.
    await dayRow(off.id, "2026-07-01");
    await dayRow(off.id, "2026-07-02");
    await figure(off.id, "2026-07-02");
    // Switched off with the figure deleted by the person: kept, the
    // deletion can be undone and the row comes back with it.
    await dayRow(off.id, "2026-07-03");
    await figure(off.id, "2026-07-03", true);
    // A range: a covered day without a figure goes, and so does one whose
    // figure the range hid (deleted for good); a live figure keeps its row,
    // and the day after the range stays.
    await dayRow(ranged.id, "2026-07-02");
    await dayRow(ranged.id, "2026-07-03");
    await figure(ranged.id, "2026-07-03", true);
    await dayRow(ranged.id, "2026-07-04");
    await figure(ranged.id, "2026-07-04");
    await dayRow(ranged.id, "2026-07-05");
    // No Health Connect rule: kept.
    await dayRow(free.id, "2026-07-01");

    await prisma.$executeRawUnsafe(shipped("0704_screen_time_days_kept_out"));

    const left = await prisma.screenTimeDay.findMany({
      select: { userId: true, day: true },
      orderBy: [{ userId: "asc" }, { day: "asc" }],
    });
    const byUser = (id: string) =>
      left
        .filter((r) => r.userId === id)
        .map((r) => r.day.toISOString().slice(0, 10));
    expect(byUser(off.id)).toEqual(["2026-07-02", "2026-07-03"]);
    expect(byUser(ranged.id)).toEqual(["2026-07-04", "2026-07-05"]);
    expect(byUser(free.id)).toEqual(["2026-07-01"]);
  });
});

describe("0703: one rule per source, metric and range", () => {
  it("keeps the oldest of equal rules and refuses another", async () => {
    const user = await makeUser();
    await prisma.$executeRawUnsafe(
      `DROP INDEX "sync_exclusions_user_id_source_type_from_at_to_at_key"`,
    );
    const rule = {
      userId: user.id,
      source: "GARMIN",
      type: "VO2_MAX",
    } as const;
    await prisma.syncExclusion.create({
      data: { ...rule, id: "old", createdAt: new Date("2026-07-01") },
    });
    await prisma.syncExclusion.create({
      data: { ...rule, id: "new", createdAt: new Date("2026-07-02") },
    });

    await prisma.$executeRawUnsafe(shipped("0703_sync_exclusions_unique"));

    const ids = (await prisma.syncExclusion.findMany()).map((r) => r.id);
    expect(ids).toEqual(["old"]);
    await expect(
      prisma.syncExclusion.create({ data: rule }),
    ).rejects.toMatchObject({ code: "P2002" });
  });
});
