/**
 * Whose a cycle day is, once Apple Health wrote it too.
 *
 * What a person entered, only a person changes or deletes. Apple Health fills
 * what is empty and takes back what it filled. Pinned here against a real
 * Postgres, through the real batch, edit, delete and delete-report routes.
 */
import { beforeEach, describe, expect, it } from "vitest";

import {
  DELETE as deleteDay,
  PATCH,
} from "@/app/api/cycle/day-logs/[id]/route";
import { POST as postBulk } from "@/app/api/cycle/day-logs/bulk/route";
import { DELETE as reportDeleted } from "@/app/api/cycle/day-logs/by-external-ids/route";
import { POST as postDay } from "@/app/api/cycle/day-logs/route";
import { POST as postPeriod } from "@/app/api/cycle/period/route";
import { upsertCycleDayLog } from "@/lib/cycle/day-log-write";
import { dayLogSymptomInclude, toCycleDayLogDTO } from "@/lib/cycle/dto";
import { buildFullBackupPayload } from "@/lib/export/full-backup-payload";

import { callRoute, type RouteAuth } from "../kit/call-route";
import { makeGrant, makeSession, makeUser } from "../kit/factories";
import { getPrismaClient, switchSessionTo, truncateAllTables } from "./setup";

beforeEach(() => truncateAllTables(getPrismaClient()));

const DAY = "2026-11-21";
const NEXT = "2026-11-22";
const id = (date: string) => `cycle-hk:${date}`;

interface Person {
  userId: string;
  auth: RouteAuth;
}

/** `sealed` is the account's setting to encrypt the intimate fields. */
async function person(sealed = true): Promise<Person> {
  const user = await makeUser({ timezone: "Europe/Berlin", gender: "FEMALE" });
  await getPrismaClient().cycleProfile.create({
    data: {
      userId: user.id,
      cycleTrackingEnabled: true,
      sensitiveCategoryEncryption: sealed,
    },
  });
  return { userId: user.id, auth: await makeSession(user) };
}

const types = (p: Person, body: Record<string, unknown>, date = DAY) =>
  callRoute(postDay, {
    method: "POST",
    route: "/api/cycle/day-logs",
    auth: p.auth,
    body: { date, loggedAt: `${date}T09:00:00.000Z`, ...body },
  }).then((r) => expect(r.status).toBeLessThan(300));

const sends = async (
  p: Person,
  fields: Record<string, unknown>,
  date = DAY,
  externalId = id(date),
) => {
  const r = await callRoute<{
    entries: Array<{ status: string; reason?: string }>;
  }>(postBulk, {
    method: "POST",
    route: "/api/cycle/day-logs/bulk",
    auth: p.auth,
    body: {
      entries: [
        {
          date,
          loggedAt: `${date}T10:00:00.000Z`,
          source: "APPLE_HEALTH",
          externalId,
          ...fields,
        },
      ],
    },
  });
  expect(r.status).toBe(200);
  const [entry] = r.data.entries;
  return entry?.reason ?? entry?.status;
};

const reports = async (p: Person, ...externalIds: string[]) => {
  const r = await callRoute<{ deletedCount: number }>(reportDeleted, {
    method: "DELETE",
    route: "/api/cycle/day-logs/by-external-ids",
    auth: p.auth,
    body: { externalIds },
  });
  expect(r.status).toBe(200);
  return r.data.deletedCount;
};

const stored = (p: Person, date = DAY) =>
  getPrismaClient().cycleDayLog.findUniqueOrThrow({
    where: { userId_date: { userId: p.userId, date } },
    include: dayLogSymptomInclude,
  });
const day = async (p: Person, date = DAY) =>
  toCycleDayLogDTO(await stored(p, date));

const edits = async (p: Person, body: Record<string, unknown>, date = DAY) => {
  const r = await callRoute(PATCH, {
    method: "PATCH",
    route: "/api/cycle/day-logs/{id}",
    params: { id: (await stored(p, date)).id },
    auth: p.auth,
    body,
  });
  expect(r.status).toBe(200);
};
const removes = async (p: Person) => {
  const r = await callRoute(deleteDay, {
    method: "DELETE",
    route: "/api/cycle/day-logs/{id}",
    params: { id: (await stored(p)).id },
    auth: p.auth,
  });
  expect(r.status).toBeLessThan(300);
};

const starts = async (p: Person) =>
  (
    await getPrismaClient().menstrualCycle.findMany({
      where: { userId: p.userId, deletedAt: null },
      orderBy: { startDate: "asc" },
      select: { startDate: true },
    })
  ).map((c) => c.startDate);

const TYPED = {
  flow: "HEAVY",
  note: "typed by hand",
  cervicalMucus: "STICKY",
  basalBodyTempC: 36.55,
};

describe.each([true, false])("sealed fields: %s", (sealed) => {
  it("leaves a typed day whole when a sample of that day comes and goes", async () => {
    const p = await person(sealed);
    await types(p, TYPED);
    expect(await sends(p, { sexualActivity: true })).toBe("updated");
    expect(await day(p)).toMatchObject({
      ...TYPED,
      sexualActivity: true,
      source: "MANUAL",
    });

    expect(await reports(p, id(DAY))).toBe(1);
    expect(await day(p)).toMatchObject({
      ...TYPED,
      sexualActivity: false,
      source: "MANUAL",
      deletedAt: null,
    });
    expect(await starts(p)).toEqual([DAY]);
    expect(await reports(p, id(DAY))).toBe(0);
  });

  it("does the same when the sample was there first", async () => {
    const p = await person(sealed);
    await sends(p, { sexualActivity: true, cervicalMucus: "CREAMY" });
    await types(p, { flow: "HEAVY", note: "typed by hand" });
    await reports(p, id(DAY));
    expect(await day(p)).toMatchObject({
      flow: "HEAVY",
      note: "typed by hand",
      cervicalMucus: null,
      sexualActivity: false,
      deletedAt: null,
    });
    expect(await starts(p)).toEqual([DAY]);
  });
});

describe("a value the person typed", () => {
  it("is not overwritten, and again not after a correction", async () => {
    const p = await person();
    await types(p, { flow: "HEAVY", basalBodyTempC: 36.55 });
    const sample = { flow: "LIGHT", basalBodyTempC: 36.9 };
    expect(await sends(p, sample)).toBe("duplicate");
    expect(await day(p)).toMatchObject({
      flow: "HEAVY",
      basalBodyTempC: 36.55,
    });
    await edits(p, { flow: "MEDIUM" });
    await sends(p, sample);
    await reports(p, id(DAY));
    expect(await day(p)).toMatchObject({
      flow: "MEDIUM",
      basalBodyTempC: 36.55,
      deletedAt: null,
    });
  });

  it("stands over the value of the sample it corrects", async () => {
    const p = await person();
    await sends(p, { flow: "LIGHT", basalBodyTempC: 36.9 });
    await edits(p, { flow: "HEAVY" });
    await sends(p, { flow: "LIGHT", basalBodyTempC: 37 });
    // The temperature is still Apple Health's and follows it.
    expect(await day(p)).toMatchObject({ flow: "HEAVY", basalBodyTempC: 37 });
    await reports(p, id(DAY));
    expect(await day(p)).toMatchObject({ flow: "HEAVY", basalBodyTempC: null });
    expect(await starts(p)).toEqual([DAY]);
  });

  it("is the period start they tapped, also where the flow was there", async () => {
    const p = await person();
    await sends(p, { flow: "HEAVY", cervicalMucus: "DRY" });
    const r = await callRoute(postPeriod, {
      method: "POST",
      route: "/api/cycle/period",
      auth: p.auth,
      body: { action: "start", date: DAY, loggedAt: `${DAY}T09:00:00.000Z` },
    });
    expect(r.status).toBeLessThan(300);
    await reports(p, id(DAY));
    expect(await day(p)).toMatchObject({
      flow: "HEAVY",
      cervicalMucus: null,
      deletedAt: null,
    });
    expect(await starts(p)).toEqual([DAY]);
  });

  it("includes an emptied field and a symptom taken off", async () => {
    const p = await person();
    await sends(p, { flow: "LIGHT", symptoms: [{ key: "cramps" }] });
    await edits(p, { flow: null, symptoms: [], note: "was a mistake" });
    await sends(p, {
      flow: "LIGHT",
      symptoms: [{ key: "cramps" }, { key: "headache" }],
    });
    const after = await day(p);
    expect(after.flow).toBeNull();
    expect(after.symptoms.map((s) => s.key)).toEqual(["headache"]);
  });

  it("includes a field they first changed and then emptied", async () => {
    const p = await person();
    await sends(p, { cervicalMucus: "CREAMY" });
    await edits(p, { cervicalMucus: "STICKY" });
    await edits(p, { cervicalMucus: null, note: "was a mistake" });
    await sends(p, { cervicalMucus: "CREAMY", flow: "LIGHT" });
    expect(await day(p)).toMatchObject({ cervicalMucus: null, flow: "LIGHT" });
  });
});

describe("a deleted day the person writes again", () => {
  it.each(["the sample", "the person"])(
    "starts empty, and a new sample fills the rest, when %s was the one that deleted it",
    async (who) => {
      const p = await person();
      await sends(p, { flow: "MEDIUM", cervicalMucus: "STICKY" });
      if (who === "the sample") await reports(p, id(DAY));
      else await removes(p);
      await types(p, { note: "typed by hand" });
      const again = await stored(p);
      expect([again.source, again.externalId]).toEqual(["MANUAL", null]);
      await sends(p, { flow: "MEDIUM", cervicalMucus: "CREAMY" });
      expect(await day(p)).toMatchObject({
        note: "typed by hand",
        flow: "MEDIUM",
        cervicalMucus: "CREAMY",
      });
      expect(await starts(p)).toEqual([DAY]);
      await reports(p, id(DAY));
      expect(await day(p)).toMatchObject({
        note: "typed by hand",
        flow: null,
        cervicalMucus: null,
        deletedAt: null,
      });
      expect(await starts(p)).toEqual([]);
    },
  );
});

describe("a day of Apple Health's alone", () => {
  it("goes whole, with the cycle it opened, and may come back", async () => {
    const p = await person();
    await sends(p, { flow: "HEAVY", symptoms: [{ key: "cramps" }] });
    expect(await starts(p)).toEqual([DAY]);
    expect(await reports(p, id(DAY))).toBe(1);
    expect((await stored(p)).deletedAt).not.toBeNull();
    expect(await starts(p)).toEqual([]);
    expect(await sends(p, { cervicalMucus: "DRY" })).toBe("updated");
    expect(await day(p)).toMatchObject({
      flow: null,
      cervicalMucus: "DRY",
      deletedAt: null,
      source: "APPLE_HEALTH",
    });
  });

  it("stays Apple Health's when the person saves it unchanged", async () => {
    const p = await person();
    await sends(p, { flow: "HEAVY" });
    await edits(p, { flow: "HEAVY" });
    expect((await day(p)).source).toBe("APPLE_HEALTH");
    await reports(p, id(DAY));
    expect((await stored(p)).deletedAt).not.toBeNull();
  });
});

describe("the same sample again", () => {
  it("finds the day without its externalId and changes nothing", async () => {
    const p = await person();
    await types(p, { note: "typed by hand" });
    expect(await sends(p, { flow: "LIGHT" })).toBe("updated");
    const first = await stored(p);
    expect(first.externalId).toBeNull();
    expect(await sends(p, { flow: "LIGHT" })).toBe("duplicate");
    const again = await stored(p);
    expect(again.syncVersion).toBe(first.syncVersion);
    expect(again.hcRecordRefs).toEqual(first.hcRecordRefs);
    expect(
      await getPrismaClient().cycleDayLog.count({
        where: { userId: p.userId },
      }),
    ).toBe(1);
  });

  it("does not bring back a day the person deleted", async () => {
    const p = await person();
    await types(p, TYPED);
    // Nothing to fill: the day still remembers that the sample was there.
    await sends(p, { flow: "LIGHT" });
    await removes(p);
    expect(await sends(p, { flow: "LIGHT" })).toBe("deleted_in_healthlog");
    expect((await stored(p)).deletedAt).not.toBeNull();
  });

  it("does not claim a day the person wrote again after deleting it", async () => {
    const p = await person();
    await sends(p, { flow: "LIGHT" });
    await removes(p);
    await types(p, { flow: "LIGHT" });
    await sends(p, { flow: "HEAVY" });
    await reports(p, id(DAY));
    expect(await day(p)).toMatchObject({ flow: "LIGHT", deletedAt: null });
  });
});

describe("a sample that moves to another day", () => {
  it("under a new id leaves the typed day and fills the other one", async () => {
    const p = await person();
    await types(p, { note: "evening" });
    await sends(p, { flow: "HEAVY" });
    expect(await starts(p)).toEqual([DAY]);
    await sends(p, { flow: "HEAVY" }, NEXT);
    await reports(p, id(DAY));
    expect(await day(p)).toMatchObject({ flow: null, note: "evening" });
    expect(await day(p, NEXT)).toMatchObject({ flow: "HEAVY" });
  });

  it.each([true, false])(
    "under the same id, the other day typed on: %s",
    async (occupied) => {
      const p = await person();
      await types(p, { note: "evening" });
      if (occupied) await types(p, { cervicalMucus: "DRY" }, NEXT);
      await sends(p, { flow: "HEAVY" }, DAY, "sample-1");
      expect(await sends(p, { flow: "HEAVY" }, NEXT, "sample-1")).toMatch(
        /inserted|updated/,
      );
      expect(await day(p)).toMatchObject({ flow: null, note: "evening" });
      expect(await day(p, NEXT)).toMatchObject({
        flow: "HEAVY",
        cervicalMucus: occupied ? "DRY" : null,
      });
      expect(await starts(p)).toEqual([NEXT]);
      await reports(p, "sample-1");
      const left = await stored(p, NEXT);
      expect(left.deletedAt === null).toBe(occupied);
    },
  );

  it("under the same id leaves a day of its own alone", async () => {
    const p = await person();
    await sends(p, { flow: "HEAVY" }, DAY, "sample-1");
    await sends(p, { flow: "HEAVY" }, NEXT, "sample-1");
    expect((await stored(p)).deletedAt).not.toBeNull();
    expect(await day(p, NEXT)).toMatchObject({ externalId: "sample-1" });
    expect(await starts(p)).toEqual([NEXT]);
  });
});

it("keeps what someone entered for a person they look after", async () => {
  const p = await person();
  const carer = await makeUser();
  await makeGrant({ id: p.userId }, carer, { access: "MANAGE" });
  const session = await makeSession(carer);
  await switchSessionTo(session.sessionId, p.userId);
  await types({ userId: p.userId, auth: session }, TYPED);
  await sends(p, { flow: "LIGHT", sexualActivity: true });
  await reports(p, id(DAY));
  expect(await day(p)).toMatchObject({ ...TYPED, sexualActivity: false });
  expect(await starts(p)).toEqual([DAY]);
});

describe("a day from before the marks, under Apple Health's name", () => {
  /** As an older version left it: no marks, the sample's id on the row. */
  async function older(p: Person) {
    await getPrismaClient().cycleDayLog.updateMany({
      where: { userId: p.userId },
      data: {
        source: "APPLE_HEALTH",
        externalId: id(DAY),
        hcRecordRefs: [],
      },
    });
  }

  it("stays when something on it or the audit log shows the person", async () => {
    for (const typed of [{ flow: "HEAVY", note: "mine" }, { flow: "HEAVY" }]) {
      const p = await person();
      await types(p, typed);
      await older(p);
      await sends(p, { flow: "LIGHT" });
      expect(await day(p)).toMatchObject({ ...typed, source: "MANUAL" });
      await older(p);
      await reports(p, id(DAY));
      expect(await day(p)).toMatchObject({ ...typed, deletedAt: null });
      expect(await starts(p)).toEqual([DAY]);
    }
  });

  it("keeps a flow and a symptom empty that the person takes off", async () => {
    const p = await person();
    await sends(p, { flow: "LIGHT", symptoms: [{ key: "cramps" }] });
    await older(p);
    await edits(p, { flow: null, symptoms: [], note: "mine" });
    await sends(p, { flow: "LIGHT", symptoms: [{ key: "cramps" }] });
    expect(await day(p)).toMatchObject({ flow: null, symptoms: [] });
    await reports(p, id(DAY));
    expect(await day(p)).toMatchObject({ note: "mine", deletedAt: null });
  });

  it("follows Apple Health when nothing does", async () => {
    const p = await person();
    await sends(p, { flow: "HEAVY" });
    await older(p);
    await sends(p, { flow: "LIGHT" });
    expect(await day(p)).toMatchObject({
      flow: "LIGHT",
      source: "APPLE_HEALTH",
    });
    await reports(p, id(DAY));
    expect((await stored(p)).deletedAt).not.toBeNull();
  });
});

it("keeps the marks in a disaster-recovery backup, and hides the fields", async () => {
  const p = await person();
  await types(p, TYPED);
  await sends(p, { sexualActivity: true });
  const { hcRecordRefs } = await stored(p);
  expect(hcRecordRefs).not.toEqual([]);
  expect(JSON.stringify(hcRecordRefs)).not.toMatch(/sexual|cycle-hk/i);
  const { payload } = await buildFullBackupPayload(
    getPrismaClient(),
    p.userId,
    { purpose: "disaster-recovery" },
  );
  expect(JSON.stringify(payload)).toContain(hcRecordRefs[0]);
});

it("an export file leaves typed values alone too", async () => {
  const p = await person();
  await types(p, { flow: "HEAVY" });
  await upsertCycleDayLog(
    p.userId,
    {
      date: DAY,
      flow: "LIGHT",
      cervicalMucus: "DRY",
      source: "APPLE_HEALTH",
      externalId: `hkcycle:${DAY}`,
      loggedAt: `${DAY}T12:00:00.000Z`,
    } as Parameters<typeof upsertCycleDayLog>[1],
    "Europe/Berlin",
  );
  expect(await day(p)).toMatchObject({ flow: "HEAVY", cervicalMucus: "DRY" });
});
