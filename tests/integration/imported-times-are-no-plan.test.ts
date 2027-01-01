/**
 * A list imported from another app holds the times each dose was taken at. Two
 * of them at one time of day, beside no time of the plan, looked like a plan
 * kept in another time zone: the next daily tablet then answered the weekly
 * dose, and nobody was asked for that one any more.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/notifications/medication-intake-sync", () => ({
  queueMedicationIntakeSync: () => {},
}));

import { processMedicationIntakeImportJob } from "@/lib/jobs/medication-intake-import";
import { medicationImportIdempotencyKey } from "@/lib/medications/intake-import-payload";
import {
  at,
  daily,
  fromLast,
  naming,
  run,
  start,
  type Journey,
} from "../kit/dose-journey";
import { getPrismaClient, truncateAllTables } from "./setup";

const prisma = getPrismaClient();

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  await truncateAllTables(prisma);
});
afterEach(() => {
  vi.useRealTimers();
});

async function importList(j: Journey, now: string, clocks: string[]) {
  vi.setSystemTime(at(now));
  const { id } = await prisma.medicationIntakeImportJob.create({
    data: {
      recordUserId: j.user.id,
      actorUserId: j.user.id,
      medicationId: j.medicationId,
      progress: {
        processed: 0,
        total: clocks.length,
        imported: 0,
        skippedByReason: {},
        touchedDays: [],
        rollupProcessed: 0,
      },
      payload: {
        origin: "file-import",
        entries: clocks.map((clock, i) => ({
          scheduledFor: at(clock).toISOString(),
          takenAt: at(clock).toISOString(),
          idempotencyKey: medicationImportIdempotencyKey(
            j.medicationId,
            at(clock),
          ),
          sourceLine: i + 1,
        })),
      },
    },
  });
  expect((await processMedicationIntakeImportJob(id))?.imported).toBe(
    clocks.length,
  );
}

describe("after a list with one time of day", () => {
  it.each(["page", "batch"] as const)(
    "the daily tablet leaves the weekly dose open, %s",
    async (way) => {
      const j = await start(
        [daily("08:00"), fromLast(7, "09:00")],
        [...run("08:00", 1, 6), "1 09:00"],
      );
      await importList(j, "8 08:25", ["7 08:25", "8 08:25"]);
      expect((await j.take(way, "8 09:55", "8 08:00")).stored).toBe("8 08:00");
      const asked = naming(await j.asked("8 09:56"), "8 09:00");
      expect(asked).toEqual(
        expect.arrayContaining(["list", "card", "dashboard", "reminders"]),
      );
      expect((await j.asked("9 07:00")).list).toBe("8 09:00");
    },
  );

  it("so does an evening tablet beside one every three days", async () => {
    const j = await start(
      [daily("08:00", "20:00"), fromLast(3, "13:00")],
      [...run("08:00", 1, 8), ...run("20:00", 1, 6), "2 13:00", "5 13:00"],
    );
    await importList(j, "8 21:15", ["7 21:15", "8 21:15"]);
    await j.take("page", "8 21:40", "8 20:00");
    expect((await j.asked("8 21:41")).list).toBe("8 13:00");
  });

  it("and one of 21:00 beside the weekly one", async () => {
    const j = await start(
      [daily("21:00"), fromLast(7, "09:00")],
      [...run("21:00", 1, 6), "1 09:00"],
    );
    await importList(j, "8 22:25", ["7 22:25", "8 22:25"]);
    await j.take("page", "8 22:40", "8 21:00");
    expect((await j.asked("8 22:41")).list).toBe("8 09:00");
  });

  it("and a weekly dose taken and undone is due again", async () => {
    const j = await start(
      [daily("08:00"), fromLast(7, "22:00")],
      [...run("08:00", 1, 8), "1 22:00"],
    );
    await importList(j, "8 21:15", ["6 21:15", "7 21:15"]);
    await j.take("page", "8 22:10", "8 22:00");
    expect(naming(await j.asked("8 22:11"), "8 22:00")).toEqual([]);
    await j.undo("8 22:12", "8 22:10");
    expect(await j.asked("8 22:13")).toMatchObject({
      list: "8 22:00",
      today: ["8 22:00"],
      reminders: ["8 22:00"],
    });
  });
});
