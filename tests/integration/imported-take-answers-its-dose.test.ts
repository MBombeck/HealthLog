/**
 * A take imported from a list stands on its own minute, beside the row Today
 * put down for the planned time. The dose is taken, and no list offers it
 * again: Today kept "due" for a tablet the import had just brought in.
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("@/lib/notifications/medication-intake-sync", () => ({
  queueMedicationIntakeSync: () => {},
}));

import { GET as todayGET } from "@/app/api/medications/intake/route";
import { buildMedsTodayBlock } from "@/lib/dashboard/meds-today";
import { processMedicationIntakeImportJob } from "@/lib/jobs/medication-intake-import";
import { openRowIsLeftover } from "@/lib/medications/dose-state/today";
import { medicationImportIdempotencyKey } from "@/lib/medications/intake-import-payload";

import { callRoute } from "../kit/call-route";
import {
  at,
  daily,
  fromLast,
  onDays,
  run,
  start,
  type Journey,
  type Plan,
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

async function importTake(j: Journey, when: string) {
  const takenAt = at(when);
  const { id } = await prisma.medicationIntakeImportJob.create({
    data: {
      recordUserId: j.user.id,
      actorUserId: j.user.id,
      medicationId: j.medicationId,
      progress: {
        processed: 0,
        total: 1,
        imported: 0,
        skippedByReason: {},
        touchedDays: [],
        rollupProcessed: 0,
      },
      payload: {
        origin: "file-import",
        entries: [
          {
            scheduledFor: takenAt.toISOString(),
            takenAt: takenAt.toISOString(),
            idempotencyKey: medicationImportIdempotencyKey(
              j.medicationId,
              takenAt,
            ),
            sourceLine: 1,
          },
        ],
      },
    },
  });
  expect((await processMedicationIntakeImportJob(id))?.imported).toBe(1);
}

async function read(j: Journey, when: string) {
  vi.setSystemTime(at(when));
  const res = await callRoute(todayGET, {
    method: "GET",
    route: "/api/medications/intake",
    auth: j.auth,
    query: { scope: "today" },
  });
  const block = await buildMedsTodayBlock(
    prisma,
    j.user.id,
    "Europe/Berlin",
    at(when),
  );
  return {
    today: (res.data as Array<{ status: string }>).map((r) => r.status),
    dashboard: [block.takenToday, block.scheduledToday],
  };
}

const PLANS: Array<[string, Plan, string[]]> = [
  ["daily", daily("08:00"), run("08:00", 1, 7)],
  ["on a weekday", onDays("WE", "08:00"), ["1 08:00"]],
  ["every 3 days", fromLast(3, "08:00"), ["5 08:00"]],
];

it.each(PLANS)("%s", async (_name, plan, taken) => {
  for (const when of ["8 07:25", "8 08:02", "8 08:40"]) {
    await truncateAllTables(prisma);
    const j = await start([plan], taken);
    await j.asked("8 07:10");
    vi.setSystemTime(at(when));
    await importTake(j, when);
    expect(await read(j, "8 08:45"), when).toEqual({
      today: ["taken"],
      dashboard: [1, 1],
    });
    const leftover = {
      userId: j.user.id,
      medicationId: j.medicationId,
      slot: at("8 08:00"),
      now: at("8 08:45"),
    };
    expect(await openRowIsLeftover(leftover), when).toBe(true);
    const { list, today, reminders, slots } = await j.asked("8 08:46");
    const asked = [list ?? "", ...today, ...reminders, ...slots];
    expect(
      asked.filter((dose) => dose.startsWith("8 ")),
      when,
    ).toEqual([]);
  }
});

it("the other dose of the day stays open", async () => {
  const j = await start(
    [daily("08:00", "20:00")],
    [...run("08:00", 1, 7), ...run("20:00", 1, 7)],
  );
  await j.asked("8 07:10");
  vi.setSystemTime(at("8 07:25"));
  await importTake(j, "8 07:25");
  expect((await read(j, "8 08:45")).today.sort()).toEqual(["pending", "taken"]);
  expect((await j.asked("8 20:05")).today).toEqual(["8 20:00"]);
});
