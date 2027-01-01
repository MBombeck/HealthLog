/**
 * A dose taken in the morning, the plan changed at noon, and the dose entered
 * only then. It is asked for no more than it would be had it been entered
 * before the change: the dose the change moved to the evening is the one taken.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

process.env.API_TOKEN_HMAC_KEY ??=
  "test-hmac-key-entered-after-change-32-bytes-min-1234567";

vi.mock("@/lib/notifications/medication-intake-sync", () => ({
  queueMedicationIntakeSync: () => {},
}));

import { POST as ingestPOST } from "@/app/api/ingest/medication/route";
import { POST as intakePOST } from "@/app/api/medications/[id]/intake/route";
import { POST as bulkPOST } from "@/app/api/medications/intake/bulk/route";
import { callRoute } from "../kit/call-route";
import {
  at,
  clockOf,
  daily,
  fromLast,
  onDays,
  run,
  start,
  type Journey,
  type Plan,
} from "../kit/dose-journey";
import { makeToken } from "../kit/factories";
import { getPrismaClient, truncateAllTables } from "./setup";

const prisma = getPrismaClient();

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  await truncateAllTables(prisma);
});
afterEach(() => {
  vi.useRealTimers();
});

const ENTER: { [way: string]: (j: Journey, takenAt: Date) => Promise<number> } =
  {
    page: async (j, takenAt) =>
      (
        await callRoute(intakePOST, {
          method: "POST",
          route: "/api/medications/{id}/intake",
          params: { id: j.medicationId },
          auth: j.auth,
          body: { takenAt, skipped: false },
        })
      ).status,
    batch: async (j, takenAt) =>
      (
        await callRoute(bulkPOST, {
          method: "POST",
          route: "/api/medications/intake/bulk",
          auth: j.auth,
          body: {
            entries: [
              {
                medicationId: j.medicationId,
                skipped: false,
                idempotencyKey: "late-entry",
                takenAt,
                scheduledFor: takenAt,
              },
            ],
          },
        })
      ).status,
    token: async (j, takenAt) =>
      (
        await callRoute(ingestPOST, {
          method: "POST",
          route: "/api/ingest/medication",
          auth: await makeToken(j.user, {
            permissions: [
              "medication:ingest",
              `medication:${j.medicationId}:ingest`,
            ],
          }),
          body: {
            medicationName: "Tablet",
            idempotencyKey: "late-entry",
            takenAt,
          },
        })
      ).status,
  };

const CASES: Array<[string, Plan, string[], Plan]> = [
  ["every 2 days", fromLast(2, "08:00"), ["6 08:00"], daily("20:00")],
  ["every 3 days", fromLast(3, "08:00"), ["5 08:00"], daily("20:00")],
  ["every 7 days", fromLast(7, "08:00"), ["1 08:00"], daily("20:00")],
  ["daily", daily("08:00"), run("08:00", 1, 7), daily("20:00")],
  ["weekly", onDays("WE", "08:00"), ["1 08:00"], onDays("TH", "08:00")],
];

describe.each(Object.keys(ENTER))("%s", (way) => {
  describe.each(CASES)("%s", (_name, before, taken, after) => {
    it.each([
      ["alone", []],
      ["beside another plan", [daily("21:30")]],
    ] as Array<[string, Plan[]]>)("%s", async (_where, beside) => {
      const evenings = beside.length > 0 ? run("21:30", 1, 7) : [];
      const readings = [];
      for (const isEnteredFirst of [true, false]) {
        await truncateAllTables(prisma);
        const j = await start([before, ...beside], [...taken, ...evenings]);
        await j.asked("8 07:30");
        const enter = async (when: string) => {
          vi.setSystemTime(at(when));
          expect(await ENTER[way]!(j, at("8 08:10"))).toBeLessThan(300);
        };
        if (isEnteredFirst) await enter("8 11:30");
        await j.change("8 11:40", [after, ...beside]);
        if (!isEnteredFirst) await enter("8 11:50");
        const rows = await prisma.medicationIntakeEvent.count({
          where: {
            medicationId: j.medicationId,
            deletedAt: null,
            takenAt: { gte: at("8 00:00") },
          },
        });
        expect(rows).toBe(1);
        const asked = [];
        for (const now of ["8 12:00", "8 20:05", "9 08:05"]) {
          const { list, today, reminders } = await j.asked(now);
          asked.push({ now, list, today, reminders });
        }
        readings.push(asked);
      }
      const [first, second] = readings;
      expect(second).toEqual(first);
      const doses = second!
        .filter(({ now }) => now.startsWith("8 "))
        .flatMap(({ list, today, reminders }) => [
          list ?? "",
          ...today,
          ...reminders,
        ]);
      expect(
        doses.filter((d) => d.startsWith("8 ") && d !== "8 21:30"),
      ).toEqual([]);
    });
  });
});

it("Tuesday's tablet of a plan on Wednesdays stays Wednesday's", async () => {
  const j = await start(
    [onDays("WE", "08:00"), daily("21:00")],
    ["1 08:00", ...run("21:00", 1, 7)],
  );
  await j.asked("8 07:30");
  await j.change("8 11:40", [fromLast(7, "08:00"), daily("21:00")]);
  vi.setSystemTime(at("8 11:50"));
  await ENTER.page!(j, at("7 08:05"));
  expect((await j.asked("8 12:00")).today).toEqual(["8 21:00"]);
});

it("a second tablet of the day before takes nothing from today's", async () => {
  const j = await start([daily("08:00")], run("08:00", 1, 7));
  await j.asked("8 07:30");
  await j.change("8 11:40", [daily("20:00")]);
  vi.setSystemTime(at("8 11:50"));
  await ENTER.page!(j, at("7 10:45"));
  expect((await j.asked("8 20:05")).today).toEqual(["8 20:00"]);
});

it("taken back, the dose is due in the evening again", async () => {
  const j = await start([fromLast(3, "08:00")], ["5 08:00"]);
  await j.asked("8 07:30");
  await j.change("8 11:40", [daily("20:00")]);
  vi.setSystemTime(at("8 11:50"));
  await ENTER.page!(j, at("8 08:10"));
  expect((await j.asked("8 12:00")).today).toEqual([]);
  await j.undo("8 12:05", "8 08:10");
  expect((await j.asked("8 20:05")).today).toEqual(["8 20:00"]);
});

it("a second tablet of the morning stays a dose of its own", async () => {
  const j = await start([daily("08:00")], run("08:00", 1, 7));
  await j.change("8 11:40", [daily("20:00")]);
  vi.setSystemTime(at("8 11:50"));
  await ENTER.page!(j, at("8 08:10"));
  await ENTER.page!(j, at("8 10:45"));
  const rows = await prisma.medicationIntakeEvent.findMany({
    where: { medicationId: j.medicationId, takenAt: { gte: at("8 00:00") } },
    orderBy: { takenAt: "asc" },
  });
  expect(rows.map((row) => clockOf(row.scheduledFor))).toEqual([
    "8 20:00",
    "8 10:45",
  ]);
});
