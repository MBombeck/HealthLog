/**
 * The rhythm of a past schedule phase, on the real path: a plan is created and
 * replaced through the medication routes, read back from
 * `GET /api/medications/{id}/schedule-revisions`, and still there after a
 * backup was written, the medication deleted and the backup restored.
 *
 * Before, a phase carried its times only, so "08:00 on Wednesdays" and "08:00
 * every day" read the same. All data invented.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it } from "vitest";

import { PATCH as patchRevision } from "@/app/api/medications/[id]/schedule-revisions/[revisionId]/route";
import {
  GET as getRevisions,
  POST as postRevision,
} from "@/app/api/medications/[id]/schedule-revisions/route";
import { PUT as putMedication } from "@/app/api/medications/[id]/route";
import { POST as postMedication } from "@/app/api/medications/route";
import type { User } from "@/generated/prisma/client";
import { encrypt } from "@/lib/crypto";
import { buildFullBackupPayload } from "@/lib/export/full-backup-payload";
import { parseBackupPayload } from "@/lib/validations/backup";

import { callRoute, type RouteAuth } from "../kit/call-route";
import { makeAdmin, makeSession, type SessionFixture } from "../kit/factories";
import { cookieJar } from "./mock-next-headers";
import { POST as restore } from "./restore-job-driver";
import { getPrismaClient, truncateAllTables } from "./setup";
import { sessionCookieName } from "@/lib/auth/session-cookie";

const prisma = getPrismaClient();

interface Entry {
  timesOfDay: string[];
  scheduleType: string;
  rrule: string | null;
  rollingIntervalDays: number | null;
  daysOfWeek: string | null;
  cyclicOnWeeks: number | null;
  cyclicOffWeeks: number | null;
  rhythmUnreadable: boolean;
}
interface Revision {
  id: string;
  source: string;
  entries: Entry[];
}

const NO_RHYTHM = {
  rrule: null,
  rollingIntervalDays: null,
  daysOfWeek: null,
  cyclicOnWeeks: null,
  cyclicOffWeeks: null,
  rhythmUnreadable: false,
};
const slot = {
  windowStart: "08:00",
  windowEnd: "09:00",
  timesOfDay: ["08:00"],
};
/** The plans in the order they were lived; the last one is the current plan. */
const PLANS = [
  { schedules: [{ ...slot, rrule: "FREQ=WEEKLY;INTERVAL=2;BYDAY=WE" }] },
  { schedules: [{ ...slot, rollingIntervalDays: 7 }] },
  { schedules: [{ ...slot, daysOfWeek: [1, 3, 5], intervalWeeks: 2 }] },
  {
    schedules: [
      {
        ...slot,
        rrule: "FREQ=DAILY",
        scheduleType: "CYCLIC",
        cyclicOnWeeks: 3,
        cyclicOffWeeks: 1,
      },
    ],
  },
  { schedules: [{ ...slot, rrule: "FREQ=DAILY" }] },
];

let owner: User;
let auth: SessionFixture;

const list = (id: string, as: RouteAuth = auth) =>
  callRoute<{ revisions: Revision[] }>(getRevisions, {
    method: "GET",
    route: "/api/medications/{id}/schedule-revisions",
    params: { id },
    auth: as,
  });

/** Creates the medication and replaces its plan until the last one is live. */
async function livePlans(): Promise<string> {
  const base = { name: "Methotrexate", dose: "10 mg" };
  const created = await callRoute<{ id: string }>(postMedication, {
    method: "POST",
    route: "/api/medications",
    body: { ...base, ...PLANS[0] },
    auth,
  });
  expect(created.status).toBe(201);
  for (const plan of PLANS.slice(1)) {
    const put = await callRoute(putMedication, {
      method: "PUT",
      route: "/api/medications/{id}",
      params: { id: created.data.id },
      body: { ...base, ...plan },
      auth,
    });
    expect(put.status).toBe(200);
  }
  return created.data.id;
}

beforeEach(async () => {
  await truncateAllTables(prisma);
  owner = await makeAdmin();
  auth = await makeSession(owner);
});

describe("the rhythm of an archived schedule phase", () => {
  it("reads back each replaced plan's own rhythm, newest first", async () => {
    const id = await livePlans();
    const { status, data } = await list(id);
    expect(status).toBe(200);
    expect(data.revisions.map((r) => r.entries.length)).toEqual([1, 1, 1, 1]);
    const [cyclic, weekdays, rolling, biweekly] = data.revisions.map(
      (r) => r.entries[0],
    );
    expect(biweekly).toMatchObject({
      ...NO_RHYTHM,
      scheduleType: "SCHEDULED",
      timesOfDay: ["08:00"],
      rrule: "FREQ=WEEKLY;INTERVAL=2;BYDAY=WE",
    });
    expect(rolling).toMatchObject({ ...NO_RHYTHM, rollingIntervalDays: 7 });
    expect(weekdays).toMatchObject({ ...NO_RHYTHM, daysOfWeek: "i2;1,3,5" });
    expect(cyclic).toMatchObject({
      ...NO_RHYTHM,
      scheduleType: "CYCLIC",
      rrule: "FREQ=DAILY",
      cyclicOnWeeks: 3,
      cyclicOffWeeks: 1,
    });
  });

  it("answers a phase added or corrected by hand in the same shape", async () => {
    const id = await livePlans();
    const daily = {
      ...NO_RHYTHM,
      timesOfDay: ["07:00"],
      label: null,
      dose: null,
      scheduleType: "SCHEDULED",
      rrule: "FREQ=DAILY",
    };
    const added = await callRoute<Revision>(postRevision, {
      method: "POST",
      route: "/api/medications/{id}/schedule-revisions",
      params: { id },
      body: {
        validFrom: "2025-01-01T00:00:00.000Z",
        validUntil: "2025-03-01T00:00:00.000Z",
        timesOfDay: ["07:00"],
      },
      auth,
    });
    expect(added.status).toBe(201);
    expect(added.data.entries).toEqual([daily]);

    const corrected = await callRoute<Revision>(patchRevision, {
      method: "PATCH",
      route: "/api/medications/{id}/schedule-revisions/{revisionId}",
      params: { id, revisionId: added.data.id },
      body: {
        validFrom: "2025-01-01T00:00:00.000Z",
        validUntil: "2025-02-01T00:00:00.000Z",
        timesOfDay: ["09:00"],
      },
      auth,
    });
    expect(corrected.status).toBe(200);
    expect(corrected.data.entries).toEqual([
      { ...daily, timesOfDay: ["09:00"] },
    ]);
    const listed = (await list(id)).data.revisions.find(
      (r) => r.id === corrected.data.id,
    );
    expect(listed?.entries).toEqual(corrected.data.entries);
  });

  it("keeps a weekly phase weekly when only its period is corrected", async () => {
    const id = await livePlans();
    const biweekly = (await list(id)).data.revisions[3];
    const row = await prisma.medicationScheduleRevision.findUniqueOrThrow({
      where: { id: biweekly.id },
    });
    const patch = (body: Record<string, unknown>) =>
      callRoute<Revision>(patchRevision, {
        method: "PATCH",
        route: "/api/medications/{id}/schedule-revisions/{revisionId}",
        params: { id, revisionId: biweekly.id },
        body: {
          validFrom: new Date(row.validFrom.getTime() - 86_400_000),
          validUntil: row.validUntil,
          ...body,
        },
        auth,
      });
    const corrected = await patch({});
    expect(corrected.status).toBe(200);
    // A recorded phase stays as the record; the correction stands in for it.
    expect(corrected.data.id).not.toBe(biweekly.id);
    expect(corrected.data.entries).toEqual(biweekly.entries);
    const listed = (await list(id)).data.revisions;
    expect(listed).toHaveLength(4);
    expect(listed[3]).toEqual(corrected.data);
  });

  it("says a damaged rhythm cannot be read, and that an old row has its window's time", async () => {
    const id = await livePlans();
    const [newest, second] = (await list(id)).data.revisions;
    await prisma.medicationScheduleRevision.update({
      where: { id: newest.id },
      data: { payload: [{ ...slot, rrule: "every Wednesday" }] },
    });
    await prisma.medicationScheduleRevision.update({
      where: { id: second.id },
      data: {
        payload: [{ windowStart: "07:00", windowEnd: "09:00", dose: "5 mg" }],
      },
    });
    const { status, data } = await list(id);
    expect(status).toBe(200);
    expect(data.revisions[0].entries).toMatchObject([
      { rrule: "every Wednesday", rhythmUnreadable: true },
    ]);
    expect(data.revisions[1].entries).toMatchObject([
      { ...NO_RHYTHM, timesOfDay: ["07:00"] },
    ]);
  });

  it("survives a backup and its restore", async () => {
    const id = await livePlans();
    const entriesOf = async (medicationId: string) =>
      (await list(medicationId)).data.revisions.map((r) => r.entries);
    const before = await entriesOf(id);

    const { payload } = await buildFullBackupPayload(prisma, owner.id, {
      purpose: "disaster-recovery",
    });
    const backup = await prisma.dataBackup.create({
      data: {
        userId: owner.id,
        type: "SCHEDULE_RHYTHM_ROUND_TRIP",
        data: encrypt(
          JSON.stringify(parseBackupPayload(JSON.stringify(payload))),
        ),
      },
    });
    await prisma.medication.deleteMany({ where: { userId: owner.id } });

    cookieJar.set(sessionCookieName(), auth.cookie);
    const response = await restore(
      new NextRequest(
        `http://localhost/api/admin/backups/${backup.id}/restore`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ confirm: "RESTORE" }),
        },
      ),
      { params: Promise.resolve({ id: backup.id }) },
    );
    expect(response.status).toBe(200);

    const restored = await prisma.medication.findFirstOrThrow({
      where: { userId: owner.id },
    });
    auth = await makeSession(owner);
    expect(await entriesOf(restored.id)).toEqual(before);
  });
});
