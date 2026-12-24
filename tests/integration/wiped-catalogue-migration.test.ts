/**
 * Integration coverage for `0586_restore_wiped_catalogues`.
 *
 * "Delete all data" for the whole server took the built-in mood tags, their
 * groups and the cycle symptoms with it. This empties the three tables the way
 * that wipe did, applies the exact migration SQL from disk, and compares the
 * result with what a fresh install holds, row for row; a second run and a run
 * over an install that never wiped change nothing.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";

import { getPrismaClient, truncateAllTables } from "./setup";

const MIGRATION_SQL = readFileSync(
  resolve(
    process.cwd(),
    "prisma/migrations/0586_restore_wiped_catalogues/migration.sql",
  ),
  "utf8",
);

const prisma = getPrismaClient();

/** Every column of the three catalogues, in a stable order. */
async function catalogues() {
  const byId = { orderBy: { id: "asc" } } as const;
  return {
    categories: await prisma.moodTagCategory.findMany(byId),
    tags: await prisma.moodTag.findMany(byId),
    symptoms: await prisma.cycleSymptom.findMany(byId),
  };
}

beforeEach(async () => {
  // Puts the rows back as the migrations seed them on a fresh install.
  await truncateAllTables(prisma);
});

describe("0586: the built-in catalogues after a wipe", () => {
  it("puts back exactly what a fresh install holds, and only once", async () => {
    const fresh = await catalogues();
    expect(fresh.categories).toHaveLength(8);
    expect(fresh.tags).toHaveLength(48);
    expect(fresh.symptoms).toHaveLength(15);

    await prisma.moodTag.deleteMany({});
    await prisma.moodTagCategory.deleteMany({});
    await prisma.cycleSymptom.deleteMany({});

    await prisma.$executeRawUnsafe(MIGRATION_SQL);
    expect(await catalogues()).toEqual(fresh);

    await prisma.$executeRawUnsafe(MIGRATION_SQL);
    expect(await catalogues()).toEqual(fresh);
  });

  it("leaves rows that exist as they are", async () => {
    await prisma.user.create({ data: { id: "owner", username: "owner" } });
    await prisma.moodTag.create({
      data: {
        id: "own-tag",
        key: "custom:own-tag",
        labelKey: "custom:own-tag",
        categoryId: "mtc_custom",
        userId: "owner",
      },
    });
    await prisma.moodTag.update({
      where: { key: "party" },
      data: { isActive: false },
    });
    const before = await catalogues();

    await prisma.$executeRawUnsafe(MIGRATION_SQL);

    expect(await catalogues()).toEqual(before);
  });
});
