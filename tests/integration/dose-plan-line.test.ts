/**
 * Which planned dose an intake row was for is stored with the row, on every way
 * a dose is recorded: the line of the plan, the instant it planned and the zone
 * it was read in (`scheduling/plan-line.ts`).
 *
 * The fact travels beside the decided slot and is lost without a sound when the
 * slot is copied on the way, so the ordinary take is pinned as filled for each
 * way, together with the ways that are right to stay empty.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

process.env.API_TOKEN_HMAC_KEY ??=
  "test-hmac-key-dose-plan-line-stays-32-bytes-min-123456789";

vi.mock("@/lib/notifications/medication-intake-sync", () => ({
  queueMedicationIntakeSync: () => {},
}));
vi.mock("@/lib/notifications/dispatcher", async (original) => ({
  ...(await original<typeof import("@/lib/notifications/dispatcher")>()),
  dispatchNotification: vi.fn(async () => ({
    dispatched: true,
    channelsAttempted: 1,
    channelsSucceeded: 1,
  })),
}));

import { PUT as eventPUT } from "@/app/api/medications/[id]/intake/[eventId]/route";
import { POST as ingestPOST } from "@/app/api/ingest/medication/route";
import {
  GET as todayGET,
  POST as statusPOST,
} from "@/app/api/medications/intake/route";
import { encrypt } from "@/lib/crypto";
import { buildFullBackupPayload } from "@/lib/export/full-backup-payload";
import { restoreBackup } from "@/lib/export/restore-backup";
import { STORED_BACKUP_SELECT } from "@/lib/export/stored-backup";
import { runIntakeAutoTakePass } from "@/lib/jobs/intake-auto-take";
import { handleReminderCheck } from "@/lib/jobs/reminder/medication-reminder-check";
import { markMedicationTaken } from "@/lib/telegram-dose-writes";
import { parseBackupPayload } from "@/lib/validations/backup";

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

/** The line of the plan with this clock time. */
async function lineAt(j: Journey, time: string): Promise<string> {
  const rows = await prisma.medicationSchedule.findMany({
    where: { medicationId: j.medicationId },
    omit: { lineId: false },
  });
  const row = rows.find((r) => r.timesOfDay.includes(time))!;
  return row.lineId ?? row.id;
}

/** The live rows recorded from `since` on, by planned or stored time. */
async function facts(since: string) {
  const rows = await prisma.medicationIntakeEvent.findMany({
    where: { deletedAt: null, scheduledFor: { gte: at(since) } },
    orderBy: { scheduledFor: "asc" },
    omit: FACT,
  });
  return rows.map((row) => ({
    stored: clockOf(row.scheduledFor),
    line: row.planLineId,
    planned: clockOf(row.plannedAt),
    zone: row.plannedZone,
    outside: row.outsidePlan,
  }));
}

const planned = (line: string, slot: string, stored = slot) => ({
  stored,
  line,
  planned: slot,
  zone: "Europe/Berlin",
  outside: null,
});
const noPlan = (stored: string) => ({
  stored,
  line: null,
  planned: "none",
  zone: null,
  outside: true,
});

/** The row the phone answers by its id, as the day's list hands it out. */
async function openRow(j: Journey, when: string): Promise<string> {
  vi.setSystemTime(at(when));
  const { data } = await callRoute(todayGET, {
    method: "GET",
    route: "/api/medications/intake",
    auth: j.auth,
    query: { scope: "today" },
  });
  return (data as Array<{ id: string; status: string }>).find(
    (row) => row.status === "pending",
  )!.id;
}

async function answer(j: Journey, body: Record<string, unknown>) {
  const res = await callRoute(statusPOST, {
    method: "POST",
    route: "/api/medications/intake",
    auth: j.auth,
    body,
  });
  expect(res.status).toBeLessThan(300);
}

const WAYS: Record<string, (j: Journey, when: string) => Promise<unknown>> = {
  page: (j, when) => j.take("page", when),
  batch: (j, when) => j.take("batch", when),
  "the phone, by the row's id": async (j, when) =>
    answer(j, { intakeId: await openRow(j, when), status: "taken" }),
  telegram: (j, when) => {
    vi.setSystemTime(at(when));
    return markMedicationTaken(
      j.user.id,
      j.medicationId,
      `tap-${when}`,
      "en",
      "Europe/Berlin",
    );
  },
  ingest: async (j, when) => {
    vi.setSystemTime(at(when));
    const res = await callRoute(ingestPOST, {
      method: "POST",
      route: "/api/ingest/medication",
      auth: await makeToken(j.user, {
        permissions: [
          "medication:ingest",
          `medication:${j.medicationId}:ingest`,
        ],
      }),
      body: { medicationName: "Tablet", idempotencyKey: `box-${when}` },
    });
    expect(res.status).toBeLessThan(300);
  },
};

const PLANS: [string, Plan[], string[]][] = [
  ["a daily dose", [daily("08:00")], run("08:00", 1, 7)],
  ["a weekly dose", [onDays("WE", "08:00")], ["1 08:00"]],
  [
    "the only plan, counted from the last dose",
    [fromLast(7, "08:00")],
    ["1 08:00"],
  ],
  [
    "a weekly dose beside a daily one",
    [daily("20:00"), fromLast(7, "08:00")],
    ["1 08:00", ...run("20:00", 1, 7)],
  ],
];

describe.each(Object.keys(WAYS))("taken by %s", (way) => {
  it.each(PLANS)("%s has its line", async (_name, plans, taken) => {
    const j = await start(plans, taken);
    await WAYS[way]!(j, "8 08:05");
    const line = await lineAt(j, "08:00");
    const [row] = await facts("8 00:00");
    expect(row).toMatchObject({
      line,
      planned: "8 08:00",
      zone: "Europe/Berlin",
      outside: null,
    });
  });
});

describe("rows nobody took yet", () => {
  it.each(PLANS)("%s: the day's open row", async (_name, plans, taken) => {
    const j = await start(plans, taken);
    await openRow(j, "8 07:55");
    const rows = await facts("8 00:00");
    expect(rows).toContainEqual(planned(await lineAt(j, "08:00"), "8 08:00"));
    expect(rows.filter((row) => row.line === null)).toEqual([]);
  });

  it("the row of a dose the reminder found missed", async () => {
    const j = await start([daily("08:00")], run("08:00", 1, 7));
    await prisma.medication.update({
      where: { id: j.medicationId },
      data: { notificationsEnabled: true },
    });
    for (const time of ["08:05", "10:00", "12:00", "14:00", "18:00"]) {
      vi.setSystemTime(at(`8 ${time}`));
      await handleReminderCheck([]);
    }
    expect(await facts("8 00:00")).toEqual([
      planned(await lineAt(j, "08:00"), "8 08:00"),
    ]);
  });

  it("a dose the server records as taken by itself", async () => {
    const j = await start([daily("08:00")], run("08:00", 1, 7));
    await prisma.medication.update({
      where: { id: j.medicationId },
      data: { autoMarkTaken: true, autoMarkTakenSince: at("7 12:00") },
    });
    vi.setSystemTime(at("8 08:30"));
    await runIntakeAutoTakePass(prisma, { nowMs: Date.now() });
    expect(await facts("8 00:00")).toEqual([
      planned(await lineAt(j, "08:00"), "8 08:00"),
    ]);
  });
});

describe("the one plan counted from the last dose", () => {
  it("keeps the planned day of a dose taken on another", async () => {
    const j = await start([fromLast(7, "08:00")], ["1 08:00"]);
    await j.take("page", "10 21:30");
    expect(await facts("9 00:00")).toEqual([
      planned(await lineAt(j, "08:00"), "8 08:00", "10 21:30"),
    ]);
  });
  it("has a take far ahead of the next dose as an extra one", async () => {
    const j = await start([fromLast(7, "08:00")], ["1 08:00"]);
    await j.take("page", "3 21:30");
    expect(await facts("3 00:00")).toEqual([noPlan("3 21:30")]);
  });
});

describe("doses no plan asked for", () => {
  it("an extra dose, on the minute of a slot too", async () => {
    const j = await start([daily("08:00")], run("08:00", 1, 7));
    await j.extra("8 03:00");
    await j.extra("8 08:00");
    const rows = await facts("8 00:00");
    expect(rows).toEqual([noPlan("8 03:00"), noPlan("8 08:00")]);
  });
  it("a dose taken as needed", async () => {
    const j = await start([{ times: ["08:00"], asNeeded: true }], []);
    await j.take("page", "8 11:00");
    expect(await facts("8 00:00")).toEqual([noPlan("8 11:00")]);
  });
});

it("is neither's where two lines plan the same minute", async () => {
  const j = await start(
    [daily("08:00"), fromLast(7, "08:00")],
    run("08:00", 1, 7),
  );
  await j.take("page", "8 08:05");
  const [row] = await facts("8 00:00");
  expect(row).toMatchObject({ stored: "8 08:00", line: null });
});

it.each([
  ["assigned to", "forceSlotInstant"],
  ["edited onto", "scheduledFor"],
])("a dose %s another slot takes that slot's line", async (_how, field) => {
  const j = await start(
    [daily("08:00"), onDays("WE", "12:00")],
    [...run("08:00", 1, 7), "1 12:00"],
  );
  await j.take("page", "8 08:05");
  const { id: eventId } = await prisma.medicationIntakeEvent.findFirstOrThrow({
    where: { takenAt: at("8 08:05"), deletedAt: null },
  });
  const moved = await callRoute(eventPUT, {
    method: "PUT",
    route: "/api/medications/{id}/intake/{eventId}",
    params: { id: j.medicationId, eventId },
    auth: j.auth,
    body: { [field]: at("8 12:00").toISOString() },
  });
  expect(moved.status).toBe(200);
  expect(await facts("8 00:00")).toContainEqual(
    planned(await lineAt(j, "12:00"), "8 12:00"),
  );
});

describe("an edit of the plan", () => {
  it("keeps the line, in the plan and in its archive", async () => {
    const j = await start([daily("08:00")], run("08:00", 1, 7));
    await j.take("page", "8 08:05");
    const line = await lineAt(j, "08:00");
    await j.change("8 12:00", [daily("20:00")]);
    await j.change("8 13:00", [daily("21:00")]);
    expect(await lineAt(j, "21:00")).toBe(line);
    const archive = await prisma.medicationScheduleRevision.findMany({
      where: { medicationId: j.medicationId },
    });
    expect(archive).toHaveLength(2);
    for (const { payload } of archive) {
      expect(payload).toEqual([expect.objectContaining({ lineId: line })]);
    }
    await j.take("page", "9 21:05");
    expect(await facts("9 00:00")).toContainEqual(planned(line, "9 21:00"));
  });
  it("moves the day's dose with its line, there and back", async () => {
    const j = await start([daily("08:00")], run("08:00", 1, 7));
    await j.take("page", "8 08:05");
    const line = await lineAt(j, "08:00");
    await j.change("8 12:00", [daily("20:00")]);
    expect(await facts("8 00:00")).toEqual([planned(line, "8 20:00")]);
    await j.change("8 12:05", [daily("08:00")]);
    expect(await facts("8 00:00")).toEqual([planned(line, "8 08:00")]);
  });
  it("gives an added line its own", async () => {
    const j = await start([daily("08:00")], run("08:00", 1, 7));
    const line = await lineAt(j, "08:00");
    await j.change("7 12:00", [daily("08:00"), onDays("WE", "12:00")]);
    expect(await lineAt(j, "08:00")).toBe(line);
    expect(await lineAt(j, "12:00")).not.toBe(line);
  });
});

it("is on no answer", async () => {
  const j = await start([daily("08:00")], run("08:00", 1, 7));
  await j.take("page", "8 08:05");
  const [dose, plan] = [
    await prisma.medicationIntakeEvent.findFirstOrThrow(),
    await prisma.medicationSchedule.findFirstOrThrow(),
  ];
  for (const column of [...Object.keys(FACT), "lineId"]) {
    expect({ ...dose, ...plan }).not.toHaveProperty(column);
  }
});

/** The account's file of this kind, deleted and restored from it. */
async function throughFile(
  j: Journey,
  purpose: "disaster-recovery" | "portable-export",
  {
    edit = (json) => json,
    intoEmpty = true,
  }: { edit?: (json: string) => string; intoEmpty?: boolean } = {},
): Promise<Journey> {
  const { payload } = await buildFullBackupPayload(prisma, j.user.id, {
    purpose,
  });
  const json = JSON.stringify(
    parseBackupPayload(edit(JSON.stringify(payload))),
  );
  const { id } = await prisma.dataBackup.create({
    data: { userId: j.user.id, type: "PLAN_LINES", data: encrypt(json) },
  });
  if (intoEmpty) {
    await prisma.medication.deleteMany({ where: { userId: j.user.id } });
  }
  await restoreBackup({
    backup: await prisma.dataBackup.findUniqueOrThrow({
      where: { id },
      select: STORED_BACKUP_SELECT,
    }),
    actorUserId: j.user.id,
    ipAddress: null,
    restoreInstanceSettings: false,
  });
  const { id: medicationId } = await prisma.medication.findFirstOrThrow();
  return { ...j, medicationId };
}

/** As a file of an earlier release holds it. */
const withoutTheFields = (json: string) =>
  JSON.stringify(
    JSON.parse(json, (key, value) =>
      [...Object.keys(FACT), "lineId"].includes(key) ? undefined : value,
    ),
  );

const notKnown = (stored: string) => ({
  ...noPlan(stored),
  outside: null,
});

describe.each(["disaster-recovery", "portable-export"] as const)(
  "a %s file",
  (purpose) => {
    /** A planned dose moved by an edit, an extra one and one not known. */
    async function recorded(): Promise<Journey> {
      const j = await start([daily("08:00")], run("08:00", 1, 7));
      await j.take("page", "8 08:05");
      await j.extra("8 11:00");
      await j.extra("8 11:30");
      await prisma.medicationIntakeEvent.updateMany({
        where: { scheduledFor: at("8 11:30") },
        data: { outsidePlan: null },
      });
      await j.change("8 12:00", [daily("20:00")]);
      return j;
    }

    it("brings the lines back together with their doses", async () => {
      const j = await recorded();
      const before = await lineAt(j, "20:00");
      const restored = await throughFile(j, purpose);

      const line = await lineAt(restored, "20:00");
      if (purpose === "disaster-recovery") expect(line).toBe(before);
      else expect(line).not.toBe(before);
      expect(await facts("8 00:00")).toEqual([
        noPlan("8 11:00"),
        notKnown("8 11:30"),
        planned(line, "8 20:00"),
      ]);
      const [archived] = await prisma.medicationScheduleRevision.findMany();
      expect(archived!.payload).toEqual([
        expect.objectContaining({ lineId: line }),
      ]);
    });

    it("goes back into the same account, a deleted dose too", async () => {
      const j = await recorded();
      await j.take("page", "9 20:05");
      await prisma.medicationIntakeEvent.updateMany({
        where: { scheduledFor: at("9 20:00") },
        data: { deletedAt: at("9 21:00") },
      });
      const restored = await throughFile(j, purpose, { intoEmpty: false });

      const line = await lineAt(restored, "20:00");
      expect(await facts("8 00:00")).toEqual([
        noPlan("8 11:00"),
        notKnown("8 11:30"),
        planned(line, "8 20:00"),
      ]);
      const gone = await prisma.medicationIntakeEvent.findMany({
        where: { deletedAt: { not: null } },
        omit: FACT,
      });
      // A file for another account leaves deleted doses out.
      for (const row of gone) expect(row.planLineId).toBe(line);
      if (purpose === "disaster-recovery") expect(gone).toHaveLength(1);
    });

    it("restores as before where it is older than the fields", async () => {
      const j = await recorded();
      const stored = (await facts("1 00:00")).map((row) => row.stored);
      const restored = await throughFile(j, purpose, {
        edit: withoutTheFields,
      });

      expect(await facts("1 00:00")).toEqual(stored.map(notKnown));
      const schedule = await prisma.medicationSchedule.findFirstOrThrow({
        where: { medicationId: restored.medicationId },
        omit: { lineId: false },
      });
      expect(schedule).toMatchObject({ timesOfDay: ["20:00"], lineId: null });
      const [archived] = await prisma.medicationScheduleRevision.findMany();
      expect(archived!.payload).toEqual([
        expect.objectContaining({ timesOfDay: ["08:00"] }),
      ]);
      expect(JSON.stringify(archived!.payload)).not.toContain("lineId");
    });
  },
);
