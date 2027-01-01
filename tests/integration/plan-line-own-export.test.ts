/**
 * A person's own file back into the account it came from, seen by the line
 * each dose was for (`scheduling/plan-line.ts`). The medication keeps its id
 * there and a deleted dose stays deleted, so the lines have to stay the ones
 * the deleted doses name: a fresh id would leave those pointing at nothing.
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";

process.env.API_TOKEN_HMAC_KEY ??=
  "test-hmac-key-plan-line-own-export-32-bytes-min-123456789";

vi.mock("@/lib/notifications/medication-intake-sync", () => ({
  queueMedicationIntakeSync: () => {},
}));

import { GET as download } from "@/app/api/export/full-backup/route";
import { encrypt } from "@/lib/crypto";
import { restoreBackup } from "@/lib/export/restore-backup";
import { STORED_BACKUP_SELECT } from "@/lib/export/stored-backup";

import { callRoute } from "../kit/call-route";
import {
  at,
  clockOf,
  daily,
  run,
  start,
  type Journey,
} from "../kit/dose-journey";
import { makeSession } from "../kit/factories";
import { getPrismaClient, truncateAllTables } from "./setup";

const prisma = getPrismaClient();
const FACT = {
  planLineId: false,
  plannedAt: false,
  plannedZone: false,
  outsidePlan: false,
} as const;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  await truncateAllTables(prisma);
});
afterEach(() => {
  vi.useRealTimers();
});

/** Every dose from the 8th on, deleted ones too, and the lines there are. */
async function stored() {
  const doses = await prisma.medicationIntakeEvent.findMany({
    where: { scheduledFor: { gte: at("8 00:00") } },
    orderBy: [{ scheduledFor: "asc" }, { id: "asc" }],
    omit: FACT,
  });
  const plans = await prisma.medicationSchedule.findMany({
    omit: { lineId: false },
  });
  const archived = await prisma.medicationScheduleRevision.findMany({
    orderBy: { validFrom: "asc" },
  });
  return {
    doses: doses.map((d) => ({
      id: d.id,
      medicationId: d.medicationId,
      at: clockOf(d.scheduledFor),
      deleted: d.deletedAt !== null,
      line: d.planLineId,
      planned: clockOf(d.plannedAt),
      zone: d.plannedZone,
      outside: d.outsidePlan,
    })),
    lines: Object.fromEntries(
      plans.map((p) => [p.timesOfDay.join(), p.lineId ?? p.id]),
    ),
    archived: archived.map(({ payload }) =>
      (payload as Array<{ timesOfDay: string[]; lineId?: string }>).map(
        ({ timesOfDay, lineId }) => [timesOfDay.join(), lineId],
      ),
    ),
  };
}

async function fileOf(j: Journey): Promise<unknown> {
  const answer = await callRoute(download, {
    method: "GET",
    route: "/api/export/full-backup",
    // The download asks for a sign-in of the last minutes.
    auth: await makeSession(j.user),
    contract: { skip: "the file is no envelope" },
  });
  expect(answer.status).toBe(200);
  return answer.body;
}

async function restore(j: Journey, file: unknown) {
  await prisma.dataBackup.deleteMany();
  const { id } = await prisma.dataBackup.create({
    data: {
      userId: j.user.id,
      type: "MANUAL_UPLOAD_LINES",
      data: encrypt(JSON.stringify(file)),
    },
  });
  await restoreBackup({
    backup: await prisma.dataBackup.findUniqueOrThrow({
      where: { id },
      select: STORED_BACKUP_SELECT,
    }),
    actorUserId: j.user.id,
    ipAddress: null,
    restoreInstanceSettings: false,
  });
}

/** Two lines, an edit, an extra dose, one not known and two deleted. */
async function recorded(): Promise<Journey> {
  const j = await start(
    [daily("08:00"), daily("20:00")],
    [...run("08:00", 1, 7), ...run("20:00", 1, 7)],
  );
  await j.take("page", "8 08:05", "8 08:00");
  await j.extra("8 11:00");
  await j.extra("8 11:30");
  await prisma.medicationIntakeEvent.updateMany({
    where: { scheduledFor: at("8 11:30") },
    data: { outsidePlan: null },
  });
  await j.take("page", "8 20:05", "8 20:00");
  await j.change("9 12:00", [daily("09:00"), daily("20:00")]);
  await j.take("page", "10 09:05", "10 09:00");
  await j.take("page", "10 20:05", "10 20:00");
  await j.take("page", "11 09:05", "11 09:00");
  await j.undo("11 09:30", "8 20:05");
  await j.undo("11 09:31", "10 09:05");
  return j;
}

it("keeps the line of every dose, of the deleted ones too", async () => {
  const j = await recorded();
  const before = await stored();
  const named = before.doses.filter((d) => d.line !== null);
  const known = new Set(Object.values(before.lines));
  expect(named.length).toBeGreaterThan(3);
  expect(named.filter((d) => d.deleted)).toHaveLength(2);
  for (const dose of named) expect(known).toContain(dose.line);

  await restore(j, await fileOf(j));
  expect(await stored()).toEqual(before);
  // And once more, from the file of the restored account.
  await restore(j, await fileOf(j));
  expect(await stored()).toEqual(before);
});

it("keeps the line of a dose deleted after the download", async () => {
  const j = await recorded();
  const file = await fileOf(j);
  await j.take("page", "12 09:05", "12 09:00");
  await j.undo("12 10:00", "12 09:05");
  const before = await stored();
  await restore(j, file);
  expect(await stored()).toEqual(before);
});

it("keeps the line when the plan was edited after the download", async () => {
  const j = await recorded();
  const file = await fileOf(j);
  const { lines } = await stored();
  await j.change("12 06:00", [daily("10:00"), daily("20:00")]);
  await j.take("page", "12 10:05", "12 10:00");
  await j.undo("12 10:30", "12 10:05");
  await restore(j, file);
  const after = await stored();
  expect(after.lines).toEqual(lines);
  expect(after.doses.at(-1)).toMatchObject({
    at: "12 10:00",
    deleted: true,
    line: lines["09:00"],
  });
});
