/**
 * How long the nightly cleanup keeps a deleted dose.
 *
 * The duplicate cleanup of 1.50.2 and earlier could delete one of two real
 * doses, and the purge then removed what was left of it on the sync feed's
 * horizon, before anything could put it back. A taken or skipped dose now
 * keeps its tombstone longer; an open entry still goes on the feed's horizon,
 * and no tombstone is kept for good.
 */
import { beforeEach, describe, expect, it } from "vitest";

import { TOMBSTONE_RETENTION_DAYS } from "@/lib/auth/native-client";
import {
  LOGGED_DOSE_TOMBSTONE_DAYS,
  cleanupExpiredIntakeTombstones,
  cleanupExpiredReplacedOutcomes,
} from "@/lib/jobs/measurement-tombstone-cleanup";

import { getPrismaClient, truncateAllTables } from "./setup";

const prisma = getPrismaClient();
const USER = "intake-tombstone-user";
const NOW = new Date("2026-12-26T03:00:00.000Z");
const daysAgo = (days: number) => new Date(NOW.getTime() - days * 86_400_000);

beforeEach(async () => {
  await truncateAllTables(prisma);
  await prisma.user.create({ data: { id: USER, username: USER } });
  await prisma.medication.create({
    data: { id: "med", userId: USER, name: "Med", dose: "1" },
  });
});

describe("the purge of deleted doses", () => {
  it("keeps a taken or skipped dose past the feed's horizon, not for good", async () => {
    const past = daysAgo(TOMBSTONE_RETENTION_DAYS + 5);
    const longPast = daysAgo(LOGGED_DOSE_TOMBSTONE_DAYS + 5);
    const doses = [
      { id: "open", deletedAt: past },
      { id: "taken", deletedAt: past, takenAt: daysAgo(100) },
      { id: "skipped", deletedAt: past, skipped: true },
      { id: "taken-long-past", deletedAt: longPast, takenAt: daysAgo(300) },
      { id: "live", deletedAt: null, takenAt: daysAgo(300) },
      { id: "open-recent", deletedAt: daysAgo(3) },
    ];
    await prisma.medicationIntakeEvent.createMany({
      data: doses.map((dose, i) => ({
        ...dose,
        userId: USER,
        medicationId: "med",
        scheduledFor: daysAgo(400 - i),
      })),
    });

    const outcome = await cleanupExpiredIntakeTombstones(prisma, NOW);

    expect(outcome).toMatchObject({ deleted: 2, drained: true });
    const left = await prisma.medicationIntakeEvent.findMany({
      select: { id: true },
      orderBy: { id: "asc" },
    });
    expect(left.map((row) => row.id)).toEqual([
      "live",
      "open-recent",
      "skipped",
      "taken",
    ]);
  });
});

describe("the keys of replaced outcomes", () => {
  it("go on the feed's horizon, an imported file's with its dose", async () => {
    const old = daysAgo(TOMBSTONE_RETENTION_DAYS + 5);
    await prisma.medicationIntakeEvent.create({
      data: {
        id: "dose",
        userId: USER,
        medicationId: "med",
        scheduledFor: daysAgo(100),
        skipped: true,
      },
    });
    await prisma.medicationIntakeReplacedOutcome.createMany({
      data: [
        { id: "old", idempotencyKey: "tap-key-1", createdAt: old },
        { id: "old-skip", idempotencyKey: null, createdAt: old },
        { id: "recent", idempotencyKey: "tap-key-2", createdAt: daysAgo(60) },
        { id: "file", idempotencyKey: "import-med-1", createdAt: old },
      ].map((outcome) => ({
        ...outcome,
        userId: USER,
        intakeEventId: "dose",
        skipped: outcome.idempotencyKey === null,
        syncVersion: 1,
      })),
    });

    expect(await cleanupExpiredReplacedOutcomes(prisma, NOW)).toMatchObject({
      deleted: 2,
      drained: true,
    });
    const left = await prisma.medicationIntakeReplacedOutcome.findMany({
      select: { id: true },
      orderBy: { id: "asc" },
    });
    expect(left.map((row) => row.id)).toEqual(["file", "recent"]);
  });
});
