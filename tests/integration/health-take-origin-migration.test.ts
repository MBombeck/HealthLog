/**
 * Migration 0726 leaves `taken_via = APPLE_HEALTH` only on the older rows that
 * prove it. A Health record used to overwrite a take recorded in HealthLog
 * together with its origin, so on any other row the stamp may hide a dose the
 * person ticked off, and deleting the dose in Apple Health must leave it.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";

import { makeMedication, makeUser } from "../kit/factories";
import { getPrismaClient, truncateAllTables } from "./setup";

const prisma = getPrismaClient();

const MIGRATION = readFileSync(
  resolve(
    process.cwd(),
    "prisma/migrations/0726_health_take_origin/migration.sql",
  ),
  "utf8",
);

async function runMigration(): Promise<void> {
  const blocks = MIGRATION.match(/DO \$migration\$[\s\S]*?\$migration\$;/g);
  expect(blocks).toHaveLength(1);
  await prisma.$executeRawUnsafe(blocks![0]);
}

beforeEach(async () => {
  await truncateAllTables(prisma);
});

describe("migration 0726", () => {
  it("keeps the origin where it is proven and clears it elsewhere", async () => {
    const user = await makeUser({ timezone: "UTC" });
    const medication = await makeMedication(user);
    let hour = 0;
    const row = (
      name: string,
      data: {
        source: "APPLE_HEALTH" | "REMINDER" | "WEB";
        takenVia: "APPLE_HEALTH" | "WEB" | null;
        syncVersion: number;
        idempotencyKey?: string;
        externalId?: null;
        skipped?: boolean;
        /** Hours the row was created after the dose; before it when absent. */
        createdAfter?: number;
      },
    ) => {
      const at = new Date(Date.UTC(2026, 5, 1, ++hour));
      const { createdAfter = -1, ...columns } = data;
      return prisma.medicationIntakeEvent.create({
        data: {
          id: name,
          userId: user.id,
          medicationId: medication.id,
          scheduledFor: at,
          takenAt: data.skipped ? null : at,
          externalId: `hk-${name}`,
          createdAt: new Date(at.getTime() + createdAfter * 3_600_000),
          ...columns,
        },
      });
    };
    const HEALTH = { takenVia: "APPLE_HEALTH" } as const;
    // Written by Health alone.
    await row("created", { source: "APPLE_HEALTH", ...HEALTH, syncVersion: 0 });
    await row("onSlot", { source: "REMINDER", ...HEALTH, syncVersion: 1 });
    await row("unstamped", {
      source: "APPLE_HEALTH",
      takenVia: null,
      syncVersion: 0,
    });
    // A take was there before, or may have been.
    // Moved to another slot in HealthLog: a new row under the source of the
    // old one, already taken, which Health then joined.
    await row("movedReminder", {
      source: "REMINDER",
      ...HEALTH,
      syncVersion: 1,
      createdAfter: 2,
    });
    await row("movedHealthSkip", {
      source: "APPLE_HEALTH",
      ...HEALTH,
      syncVersion: 1,
      createdAfter: 2,
    });
    await row("webFirst", { source: "WEB", ...HEALTH, syncVersion: 1 });
    await row("tickedOnSlot", {
      source: "REMINDER",
      ...HEALTH,
      syncVersion: 2,
    });
    await row("telegramFirst", {
      source: "REMINDER",
      ...HEALTH,
      syncVersion: 1,
      idempotencyKey: "telegram-1",
    });
    await row("skipThenTick", {
      source: "APPLE_HEALTH",
      ...HEALTH,
      syncVersion: 2,
    });
    await row("unstampedEdited", {
      source: "APPLE_HEALTH",
      takenVia: null,
      syncVersion: 1,
    });
    // Not a Health take at all.
    await row("web", { source: "WEB", takenVia: "WEB", syncVersion: 1 });
    await row("healthSkip", {
      source: "APPLE_HEALTH",
      takenVia: null,
      syncVersion: 0,
      skipped: true,
    });
    const before = await prisma.medicationIntakeEvent.findMany({
      select: { id: true, updatedAt: true, syncVersion: true },
      orderBy: { id: "asc" },
    });

    const expected = {
      created: "APPLE_HEALTH",
      onSlot: "APPLE_HEALTH",
      unstamped: "APPLE_HEALTH",
      movedReminder: null,
      movedHealthSkip: null,
      webFirst: null,
      tickedOnSlot: null,
      telegramFirst: null,
      skipThenTick: null,
      unstampedEdited: null,
      web: "WEB",
      healthSkip: null,
    };
    // A second run changes nothing.
    for (let run = 0; run < 2; run += 1) {
      await runMigration();
      const rows = await prisma.medicationIntakeEvent.findMany({
        select: { id: true, takenVia: true },
      });
      expect(Object.fromEntries(rows.map((r) => [r.id, r.takenVia]))).toEqual(
        expected,
      );
    }

    // The sync feed does not see it.
    expect(
      await prisma.medicationIntakeEvent.findMany({
        select: { id: true, updatedAt: true, syncVersion: true },
        orderBy: { id: "asc" },
      }),
    ).toEqual(before);
  });
});
