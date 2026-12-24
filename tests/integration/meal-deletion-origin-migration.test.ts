/**
 * Migration 0727 stamps a meal's tombstone as the source's own deletion only
 * where the audit log proves it: it lies in the window of one
 * `nutrition.meals.batch` of its source, and that window holds exactly as many
 * unstamped tombstones as the batch deleted, leaving out every meal a
 * `nutrition.meals.delete` row names. All else stays refused.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";

import { makeUser } from "../kit/factories";
import { getPrismaClient, truncateAllTables } from "./setup";

const prisma = getPrismaClient();
beforeEach(() => truncateAllTables(prisma));

const MIGRATION = readFileSync(
  resolve(
    process.cwd(),
    "prisma/migrations/0727_source_deletions_and_computed_totals/migration.sql",
  ),
  "utf8",
);

async function runMigration(): Promise<void> {
  const block = /DO \$migration\$[\s\S]*?\$migration\$;/.exec(MIGRATION);
  await prisma.$executeRawUnsafe(block![0]);
}

const T = new Date("2026-12-10T10:00:00.000Z");
const at = (ms: number) => new Date(T.getTime() + ms);

let seq = 0;
async function tombstone(
  userId: string,
  deletedAt: Date,
  source = "APPLE_HEALTH",
) {
  return prisma.mealEntry.create({
    data: {
      userId,
      source,
      externalId: `meal-${++seq}`,
      occurredAt: at(-3_600_000),
      nutrients: { energy: 500 },
      deletedAt,
    },
  });
}

const batch = (
  userId: string,
  deleted: number,
  createdAt: Date,
  source = "APPLE_HEALTH",
) =>
  prisma.auditLog.create({
    data: {
      userId,
      action: "nutrition.meals.batch",
      // As the route writes it, a skipped re-post counted after the deletes.
      details: JSON.stringify({
        source,
        processed: 0,
        skipped: 7,
        deletes: deleted,
        deleted,
        skippedByReason: { deleted: 7 },
      }),
      createdAt,
    },
  });

const byPerson = (userId: string, mealId: string, createdAt: Date) =>
  prisma.auditLog.create({
    data: {
      userId,
      action: "nutrition.meals.delete",
      details: JSON.stringify({ mealId, source: "APPLE_HEALTH" }),
      createdAt,
    },
  });

const stamped = async (id: string) => {
  const m = await prisma.mealEntry.findUniqueOrThrow({ where: { id } });
  return m.sourceDeletedAt?.getTime() === m.deletedAt!.getTime();
};

describe("migration 0727: who deleted a meal", () => {
  it("stamps what one batch deleted, beside a meal the person deleted", async () => {
    const user = await makeUser({ timezone: "UTC" });
    const a = await tombstone(user.id, at(-40));
    const b = await tombstone(user.id, at(-40));
    const own = await tombstone(user.id, at(-20_000));
    await byPerson(user.id, own.id, at(-19_990));
    await batch(user.id, 2, T);

    await runMigration();
    expect(await Promise.all([a, b, own].map((m) => stamped(m.id)))).toEqual([
      true,
      true,
      false,
    ]);
    const row = await prisma.mealEntry.findUniqueOrThrow({
      where: { id: a.id },
    });
    expect(row.updatedAt.getTime()).toBe(a.updatedAt.getTime());
    await runMigration();
    expect(await stamped(own.id)).toBe(false);
  });

  it("leaves what the log does not prove refused", async () => {
    const user = await makeUser({ timezone: "UTC" });
    // The person's deletion lost its audit row: the count no longer fits.
    const a = await tombstone(user.id, at(-40));
    const b = await tombstone(user.id, at(-5_000));
    await batch(user.id, 1, T);
    // No audit row at all, as for the Health Connect sync.
    const hc = await tombstone(user.id, at(-40), "HEALTH_CONNECT");
    // Another source's batch proves nothing for this one.
    const bridge = await tombstone(user.id, at(7_200_000 - 40), "EXTERNAL");
    await batch(user.id, 1, at(7_200_000));
    // Nor does another account's.
    const other = await makeUser({ timezone: "UTC" });
    const foreign = await tombstone(other.id, at(-40));

    await runMigration();
    for (const m of [a, b, hc, bridge, foreign]) {
      expect(await stamped(m.id)).toBe(false);
    }
  });
});
