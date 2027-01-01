/**
 * A person's own "Full backup", downloaded and restored into the same
 * account, and then the phone syncs.
 *
 * The file leaves out what was deleted and the ids a sync knows an entry by.
 * Until 1.51.0 the phone therefore brought every deleted entry back, and a
 * dose it still held for a medication was refused, because the medication
 * had come back under a new id. Every batch a phone sends
 * (`phone-batch-cases.ts`) goes through the real routes here: sent, one entry
 * deleted, downloaded, restored, and sent again.
 */
import { beforeEach, describe, expect, it } from "vitest";

import { DELETE as eraseDayLogs } from "@/app/api/cycle/day-logs/by-external-ids/route";
import { DELETE as deleteDayLog } from "@/app/api/cycle/day-logs/[id]/route";
import { GET as download } from "@/app/api/export/full-backup/route";
import { DELETE as deleteLab } from "@/app/api/labs/[id]/route";
import { DELETE as eraseMeasurements } from "@/app/api/measurements/by-external-ids/route";
import { DELETE as deleteMeasurement } from "@/app/api/measurements/[id]/route";
import { DELETE as deleteIntake } from "@/app/api/medications/[id]/intake/[eventId]/route";
import { POST as postIntakes } from "@/app/api/medications/intake/bulk/route";
import { POST as createMedication } from "@/app/api/medications/route";
import { DELETE as eraseMoods } from "@/app/api/mood-entries/by-external-ids/route";
import { DELETE as deleteMood } from "@/app/api/mood-entries/[id]/route";
import { DELETE as deleteMeal } from "@/app/api/nutrition/meals/[id]/route";
import { DELETE as eraseSymptoms } from "@/app/api/symptoms/events/by-external-ids/route";
import { DELETE as deleteSymptom } from "@/app/api/symptoms/events/[id]/route";
import { DELETE as eraseWorkouts } from "@/app/api/workouts/by-external-ids/route";
import { DELETE as deleteWorkout } from "@/app/api/workouts/[id]/route";
import type { User } from "@/generated/prisma/client";
import { encrypt } from "@/lib/crypto";
import { prisma } from "@/lib/db";
import { buildFullBackupPayload } from "@/lib/export/full-backup-payload";
import { personDeletion } from "@/lib/sync/tombstone-repost";

import { cookieJar, headerJar } from "./mock-next-headers";
import { callRoute, type RouteAuth } from "../kit/call-route";
import {
  makeAdmin,
  makeMedication,
  makeSession,
  makeUser,
} from "../kit/factories";
import { PHONE_BATCH_CASES, type PhoneBatchCase } from "./phone-batch-cases";
import { POST as restoreRoute } from "./restore-job-driver";
import { truncateAllTables } from "./setup";

type Handler = Parameters<typeof callRoute>[0];
type Row = Record<string, unknown> & { id: string };

beforeEach(async () => {
  await truncateAllTables(prisma);
  cookieJar.clear();
  headerJar.clear();
});

const person = () =>
  makeUser({
    timezone: "UTC",
    gender: "FEMALE",
    modulePreferencesJson: {
      nutrients: true,
      illness: true,
      cycle: true,
      mentalHealth: true,
    },
  });

/** How a person deletes one entry of a table, where they can. */
const DELETES: Record<
  string,
  { route: string; handler: Handler; params?: (row: Row) => object }
> = {
  measurements: {
    route: "/api/measurements/{id}",
    handler: deleteMeasurement,
  },
  mood_entries: { route: "/api/mood-entries/{id}", handler: deleteMood },
  cycle_day_logs: {
    route: "/api/cycle/day-logs/{id}",
    handler: deleteDayLog,
  },
  meal_entries: { route: "/api/nutrition/meals/{id}", handler: deleteMeal },
  symptom_events: {
    route: "/api/symptoms/events/{id}",
    handler: deleteSymptom,
  },
  lab_results: { route: "/api/labs/{id}", handler: deleteLab },
  workouts: { route: "/api/workouts/{id}", handler: deleteWorkout },
  medication_intake_events: {
    route: "/api/medications/{id}/intake/{eventId}",
    handler: deleteIntake,
    params: (row) => ({ id: row.medication_id, eventId: row.id }),
  },
};

/** What a person cannot delete one by one, or the phone alone decides. */
const NOT_DELETED = [
  "mental_health_assessments",
  "nutrient_intake_days",
  "ecg_recordings",
  "screen_time_days",
  "users",
];

/** The live rows of a table, oldest entry first. */
async function alive(table: string, userId: string): Promise<Row[]> {
  const rows = await prisma.$queryRawUnsafe<Array<{ row: Row }>>(
    `SELECT to_jsonb(t) AS row FROM ${table} t
      WHERE ${table === "users" ? "id" : "user_id"} = $1
        AND to_jsonb(t)->>'deleted_at' IS NULL`,
    userId,
  );
  return rows
    .map(({ row }) => row)
    .sort((a, b) => entryOf(a).localeCompare(entryOf(b)));
}

/** What an entry says, without what a restore may write anew. */
const entryOf = (row: Row) =>
  JSON.stringify(
    [
      "external_id",
      "idempotency_key",
      "external_recording_id",
      "measured_at",
      "taken_at",
      "mood_logged_at",
      "occurred_at",
      "started_at",
      "date",
      "day",
      "value",
      "amount",
      "height_cm",
    ].map((column) => row[column] ?? null),
  );

const entries = async (table: string, userId: string) =>
  (await alive(table, userId)).map(entryOf);

async function remove(table: string, row: Row, auth: RouteAuth) {
  const { route, handler, params } = DELETES[table]!;
  const answer = await callRoute(handler, {
    method: "DELETE",
    route,
    params: (params?.(row) ?? { id: row.id }) as Record<string, string>,
    auth,
  });
  expect(answer.status).toBeLessThan(300);
}

async function downloadFile(user: User): Promise<Record<string, unknown>> {
  const answer = await callRoute(download, {
    method: "GET",
    route: "/api/export/full-backup",
    auth: await makeSession(user),
    contract: { skip: "the file is no envelope" },
  });
  expect(answer.status).toBe(200);
  return answer.body as Record<string, unknown>;
}

async function restore(
  file: unknown,
  userId: string,
  type = `MANUAL_UPLOAD_${Date.now()}`,
) {
  const { id } = await prisma.dataBackup.create({
    data: { userId, type, data: encrypt(JSON.stringify(file)) },
  });
  const answer = await callRoute(restoreRoute as Handler, {
    method: "POST",
    route: "/api/admin/backups/{id}/restore",
    params: { id },
    body: { confirm: "RESTORE" },
    auth: await makeSession(await makeAdmin()),
    contract: { skip: "the driver answers for the finished job" },
  });
  expect(answer.status, JSON.stringify(answer.body)).toBe(200);
  return answer.body;
}

let sends = 0;
async function phone(c: PhoneBatchCase, user: User) {
  const auth = await (c.auth ?? makeSession)(user);
  const body = await c.body(user);
  return async () => {
    const answer = await callRoute(c.handler, {
      method: "POST",
      route: c.route,
      auth,
      headers: { "Idempotency-Key": `own-export-${(sends += 1)}` },
      body,
      ...(c.query && { query: c.query }),
    });
    expect(answer.status).toBeLessThan(300);
    return c.answers(answer.data as never);
  };
}

describe("every batch a phone sends", () => {
  it("has a delete here, or a reason for none", () => {
    for (const { table } of PHONE_BATCH_CASES) {
      expect([...Object.keys(DELETES), ...NOT_DELETED]).toContain(table);
    }
  });
});

describe.each(PHONE_BATCH_CASES)("$name", (c) => {
  it("leaves the account as it was before the download", async () => {
    const user = await person();
    const send = await phone(c, user);
    await send();
    const before = await alive(c.table, user.id);
    expect(before).toHaveLength(c.entries);
    const deletable = c.table in DELETES;
    if (deletable) {
      await remove(c.table, before[1]!, await makeSession(user));
    }
    await send();
    const kept = await entries(c.table, user.id);
    expect(kept).toHaveLength(c.entries - (deletable ? 1 : 0));

    // Twice: the second restore meets what the first one left.
    for (let round = 0; round < 2; round += 1) {
      await restore(await downloadFile(user), user.id);
      expect(await entries(c.table, user.id)).toEqual(kept);
      await send();
      expect(await entries(c.table, user.id)).toEqual(kept);
    }
  });

  it("doubles nothing when an older file is tried first, then the newer one", async () => {
    // What the older file took out comes back without the phone's own ids,
    // which a personal file does not hold.
    const said = async () =>
      (await entries(c.table, user.id))
        .map((entry) => JSON.stringify(JSON.parse(entry).slice(3)))
        .sort();
    const user = await person();
    const send = await phone(c, user);
    const before = await said();
    const older = await downloadFile(user);
    await send();
    const sent = await said();
    expect(sent).toHaveLength(c.entries);
    const newer = await downloadFile(user);
    await restore(older, user.id);
    // A personal file leaves questionnaires out, so they are left alone.
    expect(await said()).toEqual(
      c.table === "mental_health_assessments" ? sent : before,
    );
    await restore(newer, user.id);
    expect(await said()).toEqual(sent);
    await send();
    expect(await said()).toEqual(sent);
  });

  it.runIf(c.table in DELETES)(
    "keeps a deletion from after the download, unless the file has the entry",
    async () => {
      const user = await person();
      const send = await phone(c, user);
      const older = await downloadFile(user);
      await send();
      const all = await entries(c.table, user.id);
      const newer = await downloadFile(user);
      const [, gone] = await alive(c.table, user.id);
      await remove(c.table, gone!, await makeSession(user));

      await restore(older, user.id);
      await send();
      expect(await entries(c.table, user.id)).toEqual(
        all.filter((_, at) => at !== 1),
      );

      await restore(newer, user.id);
      expect(await entries(c.table, user.id)).toEqual(all);
      await send();
      expect(await entries(c.table, user.id)).toEqual(all);
    },
  );
});

/** What the phone sends after a record of each kind was changed on it. */
const CHANGED: Record<string, (item: Entry) => Entry> = {
  "day totals": (item) => ({ ...item, value: 4_500 }),
  "period days": (item) => ({ ...item, flow: 3 }),
  "cycle details": (item) => ({ ...item, result: 2 }),
  meals: (item) => ({ ...item, fields: { energy: 250_000 } }),
  readings: (item) => ({ ...item, fields: { weight: 75_000 } }),
  "hourly means": (item) => ({ ...item, avg: 75 }),
  workouts: (item) => ({ ...item, end: "2026-11-02T10:50:00.000Z" }),
  water: (item) => ({ ...item, value: 2.5 }),
  "screen time": (item) => ({
    ...item,
    totalMinutes: 150,
    categories: { other: 150 },
  }),
  heights: (item) => ({ ...item, height: 1.85 }),
};
type Entry = Record<string, unknown>;

/** What a person can take out of the account where no entry has a delete. */
const CLEARED: Record<string, (userId: string) => Promise<unknown>> = {
  "screen time": (userId) =>
    prisma.measurement.updateMany({
      where: { userId, measuredAt: { lt: new Date("2026-11-02T00:00:00Z") } },
      data: personDeletion(),
    }),
  heights: (id) =>
    prisma.user.update({ where: { id }, data: { heightCm: null } }),
};

const HEALTH_CONNECT = PHONE_BATCH_CASES.filter((c) =>
  c.name.startsWith("health-connect/batch, "),
);

describe.each(HEALTH_CONNECT)("$name, on the phone after a restore", (c) => {
  const kind = c.name.replace("health-connect/batch, ", "");

  /** What the phone is told, and what the account holds, all the way. */
  async function course(restored: boolean) {
    const user = await person();
    const auth = await c.auth!(user);
    const body = (await c.body(user)) as Record<string, Entry[]>;
    const part = body.records!.length > 0 ? "records" : "aggregates";
    const items = body[part]!;
    const told: unknown[] = [];
    const say = async (sent: object) => {
      const answer = await callRoute<{ results: Entry[] }>(c.handler, {
        method: "POST",
        route: c.route,
        auth,
        headers: { "Idempotency-Key": `course-${(sends += 1)}` },
        body: { ...body, [part]: [], ...sent },
      });
      told.push(
        answer.data.results.map(({ status, reason }) => [
          // The file leaves out the breakdown of a day whose screen time was
          // deleted, so the day row is new where it was there before.
          kind === "screen time" && status === "inserted"
            ? "unchanged"
            : status,
          reason,
        ]),
      );
      told.push(await entries(c.table, user.id));
      told.push(await entries("measurements", user.id));
    };
    await say({ [part]: items });
    await CLEARED[kind]?.(user.id);
    if (restored) await restore(await downloadFile(user), user.id);
    await say({ [part]: items });
    if (kind === "screen time") {
      // The three figures of the deleted day stay deleted.
      expect(await alive("measurements", user.id)).toHaveLength(9);
    }
    const at = items.length - 1;
    await say({ [part]: [CHANGED[kind]!(items[Math.min(at, 2)]!)] });
    if (part === "records") await say({ deletes: [items[at]!.id] });
    return told;
  }

  it("is answered, changed and deleted as without one", async () => {
    const restored = await course(true);
    // The same phone pairs again with an account of its own.
    await truncateAllTables(prisma);
    expect(restored).toEqual(await course(false));
  });
});

describe("a night of which the person deleted one stage", () => {
  const c = HEALTH_CONNECT.find(({ name }) => name.endsWith(", readings"))!;
  const id = "5f0c1c9e-6a53-4a0e-9d0b-1f2e3d4c5b6a";
  const at = (minutes: number) =>
    new Date(Date.UTC(2026, 10, 1, 22, minutes)).toISOString();
  /** An hour of light and of deep sleep, then REM sleep until `end`. */
  const night = (end: number) => ({
    id,
    type: "SleepSessionRecord",
    start: at(0),
    end: at(end),
    stages: [
      { start: at(0), end: at(60), stage: 4 },
      { start: at(60), end: at(120), stage: 5 },
      { start: at(120), end: at(end), stage: 6 },
    ],
  });
  const FILES: Record<string, (user: User) => Promise<unknown>> = {
    "nothing restored": async () => null,
    "the personal file": (user) => downloadFile(user),
    "a server copy": async (user) =>
      (
        await buildFullBackupPayload(prisma, user.id, {
          purpose: "disaster-recovery",
        })
      ).payload,
  };

  // Whether a night was deleted whole is read off when its stages were
  // written (`nightsDeletedByPerson`), so a restore must not make them new.
  it.each(Object.keys(FILES))("takes its revisions, after %s", async (from) => {
    const user = await person();
    const auth = await c.auth!(user);
    const body = (await c.body(user)) as Record<string, Entry[]>;
    const say = async (sent: object) => {
      const answer = await callRoute<{ results: Entry[] }>(c.handler, {
        method: "POST",
        route: c.route,
        auth,
        headers: { "Idempotency-Key": `night-revision-${(sends += 1)}` },
        body: { ...body, records: [], aggregates: [], deletes: [], ...sent },
      });
      expect(answer.status, JSON.stringify(answer.body)).toBe(200);
      return answer.data.results.map(({ reason }) => reason);
    };
    const stages = () =>
      prisma.measurement.findMany({
        where: { userId: user.id, type: "SLEEP_DURATION", deletedAt: null },
        select: { sleepStage: true, measuredAt: true, createdAt: true },
        orderBy: { measuredAt: "asc" },
      });
    await say({ records: [night(180)] });
    const deep = await prisma.measurement.findFirstOrThrow({
      where: { userId: user.id, sleepStage: "DEEP" },
      select: { id: true },
    });
    await remove("measurements", deep as Row, await makeSession(user));
    const left = await stages();
    expect(left.map((row) => row.sleepStage)).toEqual(["CORE", "REM"]);

    const file = await FILES[from]!(user);
    if (file) await restore(file, user.id);
    expect(await stages()).toEqual(left);

    // Sent again as it was, then revised twice. The deleted stage stays away
    // as long as the phone has it start where it did: that names a stage.
    for (const end of [180, 190, 200]) {
      const reasons = await say({
        records: [night(end)],
        deletes: end > 180 ? [id] : [],
      });
      expect(reasons).not.toContain("deleted_in_healthlog");
      expect(
        (await stages()).map((row) => [
          row.sleepStage,
          row.measuredAt.toISOString(),
        ]),
      ).toEqual([
        ["CORE", at(60)],
        ["REM", at(end)],
      ]);
    }
  });
});

describe("an iPhone deletion after a restore", () => {
  const ROUTES: Record<string, { route: string; handler: Handler }> = {
    "measurements/batch": {
      route: "/api/measurements/by-external-ids",
      handler: eraseMeasurements,
    },
    "mood-entries/bulk": {
      route: "/api/mood-entries/by-external-ids",
      handler: eraseMoods,
    },
    "cycle/day-logs/bulk": {
      route: "/api/cycle/day-logs/by-external-ids",
      handler: eraseDayLogs,
    },
    "symptoms/events/batch": {
      route: "/api/symptoms/events/by-external-ids",
      handler: eraseSymptoms,
    },
    "workouts/batch": {
      route: "/api/workouts/by-external-ids",
      handler: eraseWorkouts,
    },
  };

  it.each(Object.keys(ROUTES))("%s reaches its entry", async (name) => {
    const found = PHONE_BATCH_CASES.find((one) => one.name === name)!;
    // The deletion reaches what the app read from Apple Health.
    const c: PhoneBatchCase = {
      ...found,
      body: async (user) => {
        const body = (await found.body(user)) as Record<string, Entry[]>;
        return name === "mood-entries/bulk"
          ? {
              entries: body.entries!.map((entry) => ({
                ...entry,
                source: "APPLE_HEALTH",
              })),
            }
          : body;
      },
    };
    const { route, handler } = ROUTES[name]!;
    const course = async (restored: boolean) => {
      const user = await person();
      const send = await phone(c, user);
      await send();
      const [first] = await alive(c.table, user.id);
      if (restored) await restore(await downloadFile(user), user.id);
      await callRoute(handler, {
        method: "DELETE",
        route,
        auth: await makeSession(user),
        body: { externalIds: [first!.external_id] },
      });
      const left = await entries(c.table, user.id);
      expect(left).toHaveLength(c.entries - 1);
      return left;
    };
    expect(await course(true)).toEqual(await course(false));
  });
});

/** The file as a version before 1.51.0 wrote it. */
const asBefore1510 = (file: Record<string, unknown>) =>
  JSON.parse(
    JSON.stringify(file, (key, value) =>
      key === "syncIds" ? undefined : value,
    ),
  ) as Record<string, unknown>;

describe("a dose the phone still holds", () => {
  const dose = (medicationId: string, n: number) => ({
    medicationId,
    takenAt: `2026-11-0${n}T08:00:00.000Z`,
    idempotencyKey: `held-dose-key-${n}`,
  });
  const sendDoses = async (user: User, entries: object[]) =>
    callRoute<{
      entries: Array<{ status: string; reason?: string }>;
    }>(postIntakes, {
      method: "POST",
      route: "/api/medications/intake/bulk",
      auth: await makeSession(user),
      headers: { "Idempotency-Key": `held-${(sends += 1)}` },
      body: { entries },
    });

  it("lands on its medication, once, also where two share a name", async () => {
    const user = await person();
    const low = await makeMedication(user, { name: "Ibuprofen", dose: "200" });
    const high = await makeMedication(user, { name: "Ibuprofen", dose: "400" });
    await restore(await downloadFile(user), user.id);

    await sendDoses(user, [dose(high.id, 2)]);
    await sendDoses(user, [dose(high.id, 2)]);
    const doses = await prisma.medicationIntakeEvent.findMany({
      where: { userId: user.id, deletedAt: null },
      select: { medicationId: true },
    });
    expect(doses).toEqual([{ medicationId: high.id }]);
    expect(
      await prisma.medication.findMany({
        where: { userId: user.id },
        select: { id: true, dose: true },
        orderBy: { dose: "asc" },
      }),
    ).toEqual([
      { id: low.id, dose: "200" },
      { id: high.id, dose: "400" },
    ]);
  });

  /** A medication the iPhone mirrors, with three doses it sent. */
  async function mirroredAccount() {
    const user = await person();
    const mirrored = {
      name: "Metformin",
      dose: "500 mg",
      externalSource: "APPLE_HEALTH",
      externalId: "apple-medication-concept-1",
      schedules: [],
    };
    const post = async () =>
      callRoute<{ id: string }>(createMedication, {
        method: "POST",
        route: "/api/medications",
        auth: await makeSession(user),
        body: mirrored,
      });
    const { id } = (await post()).data;
    const taken = [2, 3, 4].map((n) => ({
      medicationId: id,
      takenAt: `2026-11-0${n}T08:00:00.000Z`,
      externalId: `0A1B2C3D-1111-4222-8333-44445555666${n}`,
      source: "APPLE_HEALTH",
    }));
    const first = await sendDoses(user, taken);
    const stored = () =>
      prisma.medicationIntakeEvent.findMany({
        where: { userId: user.id, deletedAt: null },
        select: { id: true, medicationId: true, externalId: true },
        orderBy: { externalId: "asc" },
      });
    const before = await stored();
    expect(before, JSON.stringify(first.body)).toHaveLength(3);
    return { user, id, post, taken, before, stored };
  }

  it("keeps a medication Apple Health mirrors, and its doses, known", async () => {
    const { user, id, post, taken, before, stored } = await mirroredAccount();
    await restore(await downloadFile(user), user.id);
    expect(
      await prisma.medication.findMany({
        select: { id: true, externalSource: true, externalId: true },
      }),
    ).toEqual([
      {
        id,
        externalSource: "APPLE_HEALTH",
        externalId: "apple-medication-concept-1",
      },
    ]);
    expect(await stored()).toEqual(before);

    expect((await post()).data.id).toBe(id);
    await sendDoses(user, taken);
    expect(await prisma.medication.count()).toBe(1);
    expect(await stored()).toEqual(before);
  });

  it("brings a mirrored medication back known after a wipe", async () => {
    const { user, id, post, before, taken } = await mirroredAccount();
    const file = await downloadFile(user);
    await prisma.medication.delete({ where: { id } });
    expect(JSON.stringify(await restore(file, user.id))).not.toContain(
      "mirroredMedication",
    );
    const medicationId = (await post()).data.id;
    await sendDoses(
      user,
      taken.map((dose) => ({ ...dose, medicationId })),
    );
    expect(await prisma.medication.count()).toBe(1);
    expect(
      await prisma.medicationIntakeEvent.findMany({
        where: { userId: user.id },
        select: { externalId: true },
        orderBy: { externalId: "asc" },
      }),
    ).toEqual(before.map(({ externalId }) => ({ externalId })));
  });

  it("gives another account none of its Apple Health ids", async () => {
    const { user } = await mirroredAccount();
    const file = await downloadFile(user);
    expect(JSON.stringify(file)).toContain("apple-medication-concept-1");
    const other = await person();
    await restore(
      { ...file, userId: other.id },
      other.id,
      `RETARGETED_UPLOAD_${Date.now()}`,
    );
    const where = { userId: other.id };
    const select = { externalId: true } as const;
    expect(await prisma.medication.findMany({ where, select })).toEqual([
      { externalId: null },
    ]);
    expect(
      await prisma.medicationIntakeEvent.findMany({
        where,
        select: { externalId: true, idempotencyKey: true },
      }),
    ).toEqual(
      [2, 3, 4].map(() => ({ externalId: null, idempotencyKey: null })),
    );
  });

  it("says so when an older file took the doses out first", async () => {
    const { user, id, taken } = await mirroredAccount();
    const newer = asBefore1510(await downloadFile(user));
    const older = { ...newer, intakeEvents: [] };
    await restore(older, user.id);
    const notice = `"catalogue":"mirroredMedication","key":"medications.${id}","links":3`;
    expect(JSON.stringify(await restore(newer, user.id))).toContain(notice);

    // With a sync in between the account knows them again.
    await restore(older, user.id);
    await sendDoses(user, taken);
    expect(JSON.stringify(await restore(newer, user.id))).not.toContain(
      "mirroredMedication",
    );
    await sendDoses(user, taken);
    expect(
      await prisma.medicationIntakeEvent.count({
        where: { userId: user.id, deletedAt: null },
      }),
    ).toBe(3);
  });

  it("says so when only the file still knows a mirrored medication", async () => {
    const { user, id } = await mirroredAccount();
    const file = asBefore1510(await downloadFile(user));
    await prisma.medication.delete({ where: { id } });
    const report = await restore(file, user.id);
    expect(JSON.stringify(report)).toContain(
      `"catalogue":"mirroredMedication","key":"medications.${id}","links":3`,
    );
    // With the medication still there, there is nothing to say.
    const other = await mirroredAccount();
    expect(
      JSON.stringify(
        await restore(await downloadFile(other.user), other.user.id),
      ),
    ).not.toContain("mirroredMedication");
  });
});

describe("all cycle data deleted after the download", () => {
  it("stays deleted for the syncs", async () => {
    const user = await person();
    await prisma.cycleProfile.create({ data: { userId: user.id } });
    const file = await downloadFile(user);
    const purged = new Date("2026-12-20T10:00:00.000Z");
    await prisma.cycleProfile.update({
      where: { userId: user.id },
      data: { dataDeletedAt: purged, dataDeletionMark: purged },
    });
    await restore(file, user.id);
    expect(
      await prisma.cycleProfile.findUnique({
        where: { userId: user.id },
        select: { dataDeletedAt: true, dataDeletionMark: true },
      }),
    ).toEqual({ dataDeletedAt: purged, dataDeletionMark: purged });
  });
});

describe("any other account", () => {
  /** An account with one dose and one deleted reading, and its file. */
  async function source() {
    const user = await person();
    const medication = await makeMedication(user, { name: "Ramipril" });
    const data = {
      userId: user.id,
      type: "WEIGHT" as const,
      value: 70,
      unit: "kg",
      source: "APPLE_HEALTH" as const,
    };
    await prisma.measurement.create({
      data: {
        ...data,
        measuredAt: new Date("2026-11-02T08:00:00Z"),
        externalId: "other-gone",
        deletedAt: new Date(),
      },
    });
    return { user, medication, file: await downloadFile(user) };
  }

  it("empty again, takes the file with new ids and no marks", async () => {
    const { user, medication, file } = await source();
    await prisma.medication.deleteMany({ where: { userId: user.id } });
    await prisma.measurement.deleteMany({ where: { userId: user.id } });
    await restore(file, user.id);
    const [restored] = await prisma.medication.findMany({
      where: { userId: user.id },
    });
    expect(restored!.name).toBe("Ramipril");
    expect(restored!.id).not.toBe(medication.id);
    expect(await prisma.measurement.count()).toBe(0);
  });

  it("of somebody else, gets neither an id nor a mark of the first", async () => {
    const { user, medication, file } = await source();
    const other = await person();
    await restore(
      { ...file, userId: other.id },
      other.id,
      `RETARGETED_UPLOAD_${Date.now()}`,
    );
    const [restored] = await prisma.medication.findMany({
      where: { userId: other.id },
    });
    expect(restored!.name).toBe("Ramipril");
    expect(restored!.id).not.toBe(medication.id);
    expect(
      await prisma.measurement.count({ where: { userId: other.id } }),
    ).toBe(0);
    // The first account is untouched.
    expect(
      await prisma.medication.count({
        where: { id: medication.id, userId: user.id },
      }),
    ).toBe(1);
  });

  it("does not show through an edited file", async () => {
    const { medication, file } = await source();
    const other = await person();
    await makeMedication(other);
    // Names the other person's medication, as a stranger might guess at ids.
    await restore({ ...file, userId: other.id }, other.id);
    const rows = await prisma.medication.findMany({
      where: { userId: other.id },
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.id).not.toBe(medication.id);
    expect(await prisma.medication.count()).toBe(2);
  });
});
