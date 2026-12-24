/**
 * One sync exclusion per source, metric and range, for backups written before
 * the rule existed.
 *
 * Migration 0703 made a rule unique by `(user, source, type, from, to)` and
 * kept the oldest of equal ones in the database. A backup written before it
 * can still carry one rule twice (two quick saves); restoring it must keep
 * one, not fail the whole restore on the index.
 *
 * Mutation that must turn this red: drop `skipDuplicates` in
 * `restoreSyncExclusions`.
 */
import { beforeEach, describe, expect, it } from "vitest";

import { encrypt } from "@/lib/crypto";
import { restoreBackup } from "@/lib/export/restore-backup";
import { STORED_BACKUP_SELECT } from "@/lib/export/stored-backup";

import { getPrismaClient, truncateAllTables } from "./setup";

const prisma = getPrismaClient();

beforeEach(() => truncateAllTables(prisma));

describe("restore of a backup written before 0703", () => {
  it("keeps one of two equal rules", async () => {
    const owner = await prisma.user.create({
      data: {
        username: "rule-merge",
        email: "rule-merge@example.test",
        timezone: "UTC",
      },
    });
    const rule = {
      source: "GARMIN",
      type: "VO2_MAX",
      fromAt: null,
      toAt: null,
      createdAt: "2026-11-01T10:00:00.000Z",
    };
    const payload = {
      schemaVersion: "1",
      exportedAt: "2026-11-03T10:00:00.000Z",
      userId: owner.id,
      measurements: [],
      medications: [],
      intakeEvents: [],
      moodEntries: [],
      syncExclusions: [
        rule,
        { ...rule, createdAt: "2026-11-01T10:00:01.000Z" },
      ],
    };
    const row = await prisma.dataBackup.create({
      data: {
        userId: owner.id,
        type: "MANUAL_UPLOAD_RULE_MERGE_TEST",
        data: encrypt(JSON.stringify(payload)),
      },
    });
    await restoreBackup({
      backup: await prisma.dataBackup.findUniqueOrThrow({
        where: { id: row.id },
        select: STORED_BACKUP_SELECT,
      }),
      actorUserId: owner.id,
      ipAddress: null,
      restoreInstanceSettings: false,
    });

    const rules = await prisma.syncExclusion.findMany({
      where: { userId: owner.id },
      select: { source: true, type: true, fromAt: true, toAt: true },
    });
    expect(rules).toEqual([
      { source: "GARMIN", type: "VO2_MAX", fromAt: null, toAt: null },
    ]);
  });
});
