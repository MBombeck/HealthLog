/**
 * A plan change that put a dose on another time records it with the archived
 * plan. Through a backup and back, every surface asks for the same doses and
 * the history reads the same, in the same account and in another one. A file
 * written before the record existed holds none and restores as it always did.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/notifications/medication-intake-sync", () => ({
  queueMedicationIntakeSync: () => {},
}));

import { encrypt } from "@/lib/crypto";
import { toJson } from "@/lib/db";
import { buildFullBackupPayload } from "@/lib/export/full-backup-payload";
import { restoreBackup } from "@/lib/export/restore-backup";
import { STORED_BACKUP_SELECT } from "@/lib/export/stored-backup";
import { movedSlotsOf } from "@/lib/medications/scheduling/moved-slots";
import { parseBackupPayload } from "@/lib/validations/backup";

import {
  at,
  daily,
  fromLast,
  journeyOf,
  naming,
  onDays,
  run,
  start,
  type Journey,
} from "../kit/dose-journey";
import { makeSession, makeUser } from "../kit/factories";
import { getPrismaClient, truncateAllTables } from "./setup";

const prisma = getPrismaClient();

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  await truncateAllTables(prisma);
});
afterEach(() => {
  vi.useRealTimers();
});

const TIMES = ["8 09:30", "8 14:10", "8 21:30", "9 12:00"];

/** What every surface asks for, and the doses in the history. */
async function seen(j: Journey) {
  const out: unknown[] = [];
  for (const now of TIMES) {
    const { rows } = await j.history(now);
    out.push([
      now,
      await j.asked(now),
      rows.map((row) => [
        row.kind,
        row.at,
        row.status,
        row.intake?.takenAt ?? null,
      ]),
    ]);
  }
  return out;
}

const moves = async (j: Journey) =>
  (
    await prisma.medicationScheduleRevision.findMany({
      where: { medicationId: j.medicationId },
      orderBy: { validUntil: "asc" },
    })
  ).map((r) => movedSlotsOf(r.payload).flat());

type Target = "the emptied account" | "the account as it is" | "another one";

async function throughFile(
  j: Journey,
  purpose: "disaster-recovery" | "portable-export",
  into: Target,
): Promise<Journey> {
  const { payload } = await buildFullBackupPayload(prisma, j.user.id, {
    purpose,
  });
  const user =
    into === "another one"
      ? await makeUser({ timezone: j.user.timezone })
      : j.user;
  if (into === "another one") {
    // Only the copy of an erased account goes into another one.
    await prisma.user.delete({ where: { id: j.user.id } });
  }
  const json = JSON.stringify(
    parseBackupPayload(
      JSON.parse(JSON.stringify({ ...payload, userId: user.id })),
    ),
  );
  const { id } = await prisma.dataBackup.create({
    data: { userId: user.id, type: "MOVED_DOSES", data: encrypt(json) },
  });
  if (into === "the emptied account") {
    await prisma.medication.deleteMany({ where: { userId: user.id } });
  }
  await restoreBackup({
    backup: await prisma.dataBackup.findUniqueOrThrow({
      where: { id },
      select: STORED_BACKUP_SELECT,
    }),
    actorUserId: user.id,
    ipAddress: null,
    restoreInstanceSettings: false,
  });
  const medication = await prisma.medication.findFirstOrThrow({
    where: { userId: user.id },
  });
  return journeyOf(user, await makeSession(user), medication.id);
}

// Wednesday 8 July 2026. Each dose moved by the change, in every state.
const WORLDS = {
  "open, put on a time already past": async () => {
    const j = await start([daily("08:00")], run("08:00", 1, 7));
    await j.change("8 09:00", [daily("07:00")]);
    return j;
  },
  "open, put on a later time": async () => {
    const j = await start([daily("08:00")], run("08:00", 1, 7));
    await j.change("8 09:00", [daily("14:00")]);
    return j;
  },
  "taken, one of two a day": async () => {
    const j = await start(
      [daily("08:00", "20:00")],
      [...run("08:00", 1, 7), ...run("20:00", 1, 7)],
    );
    await j.take("page", "8 08:05", "8 08:00");
    await j.change("8 09:00", [daily("14:00", "20:00")]);
    return j;
  },
  "skipped, beside a weekly plan": async () => {
    const j = await start(
      [daily("08:00"), fromLast(7, "09:00")],
      [...run("08:00", 1, 7), "1 09:00"],
    );
    await j.skip("8 08:05", "8 08:00");
    await j.change("8 08:30", [daily("14:00"), fromLast(7, "09:00")]);
    return j;
  },
  "open, from the last dose to fixed days": async () => {
    const j = await start([fromLast(7, "09:00")], ["1 09:00"]);
    await j.change("8 09:10", [daily("14:00")]);
    return j;
  },
  "taken, from the last dose to fixed days": async () => {
    const j = await start([fromLast(7, "09:00")], ["1 09:00"]);
    await j.take("page", "8 07:57", "8 09:00");
    await j.change("8 07:59", [onDays("MO,WE,FR", "14:00")]);
    return j;
  },
  "open, moved twice": async () => {
    const j = await start([daily("08:00")], run("08:00", 1, 7));
    await j.change("8 08:30", [daily("07:00")]);
    await j.change("8 09:00", [daily("14:00")]);
    return j;
  },
} satisfies Record<string, () => Promise<Journey>>;

const WAYS = [
  ["disaster-recovery", "the emptied account"],
  ["disaster-recovery", "the account as it is"],
  ["disaster-recovery", "another one"],
  ["portable-export", "the emptied account"],
  ["portable-export", "the account as it is"],
  ["portable-export", "another one"],
] as const;

describe.each(WAYS)("a %s file into %s", (purpose, into) => {
  it.each(Object.entries(WORLDS))("%s", async (_, world) => {
    const j = await world();
    const recorded = await moves(j);
    expect(recorded.flat()).not.toEqual([]);
    const before = await seen(j);

    const restored = await throughFile(j, purpose, into);
    expect(await moves(restored)).toEqual(recorded);
    expect(await seen(restored)).toEqual(before);
  });
});

describe("the dose open at the change, the one before it skipped", () => {
  const world = async () => {
    const j = await start([fromLast(3, "12:00")], ["1 12:00"]);
    await j.skip("4 12:05", "4 12:00");
    await j.change("8 09:10", [onDays("TH,SA", "12:00")]);
    return j;
  };

  it.each(WAYS)("a %s file into %s", async (purpose, into) => {
    const j = await world();
    const before = await seen(j);
    expect(naming(await j.asked("8 09:30"), "7 12:00")).toContain("list");
    const restored = await throughFile(j, purpose, into);
    expect(await seen(restored)).toEqual(before);
  });

  it.each(WAYS)("a %s file from before it into %s", async (purpose, into) => {
    const j = await world();
    const [revision] = await prisma.medicationScheduleRevision.findMany();
    const payload = revision!.payload as Array<Record<string, unknown>>;
    expect(payload[0]).toHaveProperty("countsFrom");
    await prisma.medicationScheduleRevision.update({
      where: { id: revision!.id },
      data: {
        payload: toJson(payload.map(({ countsFrom: _, ...plan }) => plan)),
      },
    });
    const before = await seen(j);
    const restored = await throughFile(j, purpose, into);
    expect(await seen(restored)).toEqual(before);
  });
});

it("still knows a dose by the time it had before the change", async () => {
  const j = await WORLDS["open, put on a later time"]();
  const restored = await throughFile(j, "portable-export", "another one");
  expect((await restored.take("batch", "8 14:05", "8 08:00")).stored).toBe(
    "8 14:00",
  );
  expect(naming(await restored.asked("8 14:10"), "8 14:00")).toEqual([]);
});

describe("a file from before the record", () => {
  /** As the release before stored the change: the take stayed on its slot. */
  async function storedByTheReleaseBefore() {
    const j = await WORLDS["taken, one of two a day"]();
    const [revision] = await prisma.medicationScheduleRevision.findMany();
    const payload = revision!.payload as Array<Record<string, unknown>>;
    await prisma.medicationScheduleRevision.update({
      where: { id: revision!.id },
      data: {
        payload: toJson(payload.map(({ movedSlots: _, ...plan }) => plan)),
      },
    });
    await prisma.medicationIntakeEvent.updateMany({
      where: { takenAt: at("8 08:05") },
      data: { scheduledFor: at("8 08:00"), attributionSource: "AUTO" },
    });
    return j;
  }

  it.each(WAYS)("%s into %s", async (purpose, into) => {
    const j = await storedByTheReleaseBefore();
    const before = await seen(j);
    const restored = await throughFile(j, purpose, into);
    expect((await moves(restored)).flat()).toEqual([]);
    expect(await seen(restored)).toEqual(before);
    const taken = await prisma.medicationIntakeEvent.count({
      where: { medicationId: restored.medicationId, takenAt: { not: null } },
    });
    expect(taken).toBe(15);
  });
});

it.each([
  "the emptied account",
  "the account as it is",
  "another one",
] as const)(
  "two stored doses half a minute apart are both there, %s",
  async (into) => {
    const j = await start([{ times: ["09:00"], asNeeded: true }], ["8 14:00"]);
    const second = new Date(+at("8 14:00") + 30_000);
    await prisma.medicationIntakeEvent.create({
      data: {
        userId: j.user.id,
        medicationId: j.medicationId,
        scheduledFor: second,
        takenAt: second,
        source: "WEB",
      },
    });
    vi.setSystemTime(at("8 20:00"));
    const restored = await throughFile(j, "disaster-recovery", into);
    const rows = await prisma.medicationIntakeEvent.findMany({
      where: { medicationId: restored.medicationId, deletedAt: null },
      orderBy: { takenAt: "asc" },
    });
    expect(rows.map((row) => row.takenAt)).toEqual([at("8 14:00"), second]);
  },
);
