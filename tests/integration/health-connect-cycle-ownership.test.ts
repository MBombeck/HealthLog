/**
 * Whose a cycle day is, once Health Connect wrote it.
 *
 * The sync, the export import and the phone's delete report write and remove
 * days of source HEALTH_CONNECT only, so the source is what protects a
 * person's own entry. Pinned here, against a real Postgres and through the
 * real batch, edit route, export import, backup and restore:
 *
 *   - a day the person changed stays as they left it, whatever the phone sends
 *     or deletes afterwards, and a save that changed nothing takes nothing;
 *   - an entry the cycle app replaces keeps its day;
 *   - a restore gives every day back under the source that wrote it, so the
 *     sync still reaches it, a file from after the old, wrong restore included;
 *   - migration 0705 repairs the days that restore had written, and it and the
 *     restore leave the person every day they had put something on.
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { PATCH } from "@/app/api/cycle/day-logs/[id]/route";
import { POST as postPeriod } from "@/app/api/cycle/period/route";
import { encrypt } from "@/lib/crypto";
import { upsertCycleDayLog } from "@/lib/cycle/day-log-write";
import { buildFullBackupPayload } from "@/lib/export/full-backup-payload";
import { restoreBackup } from "@/lib/export/restore-backup";
import { STORED_BACKUP_SELECT } from "@/lib/export/stored-backup";
import { ingestHealthConnectBatch } from "@/lib/health-connect/batch";
import { importHealthConnectExport } from "@/lib/import/health-connect/import";
import { parseBackupPayload } from "@/lib/validations/backup";

import { buildHealthConnectFixture } from "../fixtures/health-connect/build-fixture";
import { callRoute } from "../kit/call-route";
import { makeSession, makeUser } from "../kit/factories";
import { getPrismaClient, truncateAllTables } from "./setup";

vi.mock("@/lib/cycle/gate", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/cycle/gate")>()),
  isCycleAvailableForUser: vi.fn(async () => true),
  requireCycleEnabled: vi.fn(async () => ({ enabled: true })),
}));

const scratch = mkdtempSync(join(tmpdir(), "hl-hc-cycle-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
beforeEach(() => truncateAllTables(getPrismaClient()));

const DAY = "2026-11-21";
const uuid = (n: number) =>
  `${n.toString(16).padStart(8, "0")}-dddd-4eee-8fff-${n.toString(16).padStart(12, "0")}`;
const flow = (n: number, level: number, day = DAY) => ({
  id: uuid(n),
  type: "MenstruationFlowRecord",
  time: `${day}T08:00:00Z`,
  zoneOffsetSeconds: 3600,
  flow: level,
});

/** A detail record: it fills one field of a day, whoever owns the day. */
const temperature = (n: number, day = DAY) => ({
  id: uuid(n),
  type: "BasalBodyTemperatureRecord",
  time: `${day}T06:00:00Z`,
  zoneOffsetSeconds: 3600,
  temperature: 36.6,
});

async function account(role: "USER" | "ADMIN" = "USER") {
  const user = await makeUser({ timezone: "Europe/Berlin", role });
  return { user, auth: await makeSession(user) };
}
type Account = Awaited<ReturnType<typeof account>>;

const phone = async (
  { user }: Account,
  batch: { records?: unknown[]; deletes?: string[] },
) =>
  (
    await ingestHealthConnectBatch({
      userId: user.id,
      phone: { deviceId: "phone", model: null, pairedAt: new Date(0) },
      timezone: "Europe/Berlin",
      records: batch.records ?? [],
      aggregates: [],
      deletes: batch.deletes ?? [],
      leavesOut: () => false,
    })
  ).results.map((r) => (r.reason ? `${r.status}: ${r.reason}` : r.status));

const day = (a: Account, date = DAY) =>
  getPrismaClient().cycleDayLog.findUniqueOrThrow({
    where: { userId_date: { userId: a.user.id, date } },
    include: { symptomLinks: true },
  });

async function edit(a: Account, body: Record<string, unknown>, date = DAY) {
  const { id } = await day(a, date);
  const res = await callRoute<{ source: string; externalId: string | null }>(
    PATCH,
    {
      method: "PATCH",
      route: "/api/cycle/day-logs/{id}",
      params: { id },
      auth: a.auth,
      body,
    },
  );
  expect(res.status).toBe(200);
  return res.data;
}

async function symptomKey(): Promise<string> {
  const row = await getPrismaClient().cycleSymptom.findFirstOrThrow({
    where: { userId: null, isActive: true },
  });
  return row.key;
}

describe("a day the person changed", () => {
  it("keeps the corrected flow and the note when the phone sends and deletes its record", async () => {
    const a = await account();
    expect(await phone(a, { records: [flow(1, 1)] })).toEqual(["inserted"]);

    const answered = await edit(a, { flow: "HEAVY", note: "Bad cramps" });
    expect(answered).toMatchObject({ source: "MANUAL", externalId: null });
    const edited = await day(a);

    expect(await phone(a, { records: [flow(1, 1)] })).toEqual([
      "skipped: day_logged_elsewhere",
    ]);
    expect(await phone(a, { deletes: [uuid(1)] })).toEqual(["not_found"]);
    expect(await day(a)).toEqual(edited);
    expect(edited).toMatchObject({ flow: "HEAVY", deletedAt: null });
    expect(edited.notesEncrypted).not.toBeNull();
  });

  it("is theirs after a symptom alone", async () => {
    const a = await account();
    await phone(a, { records: [flow(1, 2)] });
    await edit(a, { symptoms: [{ key: await symptomKey() }] });
    await phone(a, { deletes: [uuid(1)] });
    expect(await day(a)).toMatchObject({
      source: "MANUAL",
      deletedAt: null,
      symptomLinks: [{ source: "MANUAL" }],
    });
  });

  it("stays the phone's when the form was saved unchanged", async () => {
    const a = await account();
    await phone(a, { records: [flow(1, 2)] });
    const answered = await edit(a, {
      flow: "MEDIUM",
      intermenstrualBleeding: false,
      sexualActivity: false,
      symptoms: [],
      note: null,
    });
    expect(answered).toMatchObject({
      source: "HEALTH_CONNECT",
      externalId: `hc:${uuid(1)}`,
    });
    expect(await phone(a, { records: [flow(1, 3)] })).toEqual(["updated"]);
    expect(await phone(a, { deletes: [uuid(1)] })).toEqual(["deleted"]);
  });

  it("keeps a field a detail record filled, once the day is theirs", async () => {
    const a = await account();
    await phone(a, { records: [flow(1, 2), temperature(2)] });
    expect((await day(a)).hcRecordRefs).toHaveLength(1);
    await edit(a, { flow: "HEAVY" });
    expect(await phone(a, { deletes: [uuid(2)] })).toEqual(["not_found"]);
    expect(await day(a)).toMatchObject({
      source: "MANUAL",
      hcRecordRefs: [],
      basalBodyTempC: 36.6,
    });
  });

  it("is theirs through the one-tap period start and the shared write", async () => {
    const a = await account();
    await phone(a, {
      records: [flow(1, 1), flow(2, 1, "2026-11-22")],
    });
    const start = await callRoute(postPeriod, {
      method: "POST",
      route: "/api/cycle/period",
      auth: a.auth,
      body: {
        action: "start",
        date: DAY,
        flow: "HEAVY",
        loggedAt: `${DAY}T09:00:00.000Z`,
      },
    });
    expect(start.status).toBe(200);
    // A day the phone deleted and the person logs again is theirs too.
    await phone(a, { deletes: [uuid(2)] });
    await upsertCycleDayLog(
      a.user.id,
      {
        date: "2026-11-22",
        flow: "SPOTTING",
        source: "MANUAL",
        loggedAt: "2026-11-22T09:00:00.000Z",
      } as Parameters<typeof upsertCycleDayLog>[1],
      "Europe/Berlin",
    );
    for (const date of [DAY, "2026-11-22"]) {
      expect(await day(a, date)).toMatchObject({
        source: "MANUAL",
        externalId: null,
        deletedAt: null,
      });
    }
  });

  it("is kept by the export import as well", async () => {
    const path = join(scratch, "export.db");
    buildHealthConnectFixture(path, { days: 2 });
    const a = await account();
    const run = () =>
      importHealthConnectExport({
        prisma: getPrismaClient(),
        dbPath: path,
        userId: a.user.id,
        userTimezone: "Europe/Berlin",
        connectedIntegrations: [],
        origin: "file-import",
      });
    await run();
    const imported = await getPrismaClient().cycleDayLog.findFirstOrThrow({
      where: { userId: a.user.id, source: "HEALTH_CONNECT" },
    });
    await edit(a, { flow: "SPOTTING" }, imported.date);
    await run();
    expect(await day(a, imported.date)).toMatchObject({
      flow: "SPOTTING",
      source: "MANUAL",
    });
  });
});

describe("an entry the cycle app replaces", () => {
  it.each([
    ["the same", 2, "MEDIUM"],
    ["a lighter", 1, "LIGHT"],
  ])("keeps its day with %s flow", async (_, level, stored) => {
    const a = await account();
    await phone(a, { records: [flow(1, 2)] });
    await phone(a, { records: [flow(2, level)], deletes: [uuid(1)] });
    expect(await day(a)).toMatchObject({
      flow: stored,
      deletedAt: null,
      externalId: `hc:${uuid(2)}`,
    });
  });
});

describe("a restore", () => {
  let copies = 0;
  async function restoreFrom(a: Account, payload: unknown) {
    const row = await getPrismaClient().dataBackup.create({
      data: {
        userId: a.user.id,
        type: `HC_CYCLE_OWNERSHIP_${(copies += 1)}`,
        data: encrypt(JSON.stringify(payload)),
      },
      select: STORED_BACKUP_SELECT,
    });
    const outcome = await restoreBackup({
      backup: row,
      actorUserId: a.user.id,
      ipAddress: null,
      restoreInstanceSettings: false,
    });
    expect(outcome).toMatchObject({ ok: true });
  }

  const states = async (a: Account) =>
    (
      await getPrismaClient().cycleDayLog.findMany({
        where: { userId: a.user.id },
        orderBy: { date: "asc" },
      })
    ).map((d) => [d.date, d.source, d.externalId, d.deletedAt !== null]);

  /** A live and a phone-deleted Health Connect day, and one day per other writer. */
  async function seed(): Promise<Account> {
    const a = await account("ADMIN");
    await phone(a, { records: [flow(1, 2), flow(2, 2, "2026-11-22")] });
    await phone(a, { deletes: [uuid(2)] });
    for (const [i, source] of (
      ["MANUAL", "APPLE_HEALTH", "GARMIN", "OURA", "IMPORT"] as const
    ).entries()) {
      await getPrismaClient().cycleDayLog.create({
        data: {
          userId: a.user.id,
          date: `2026-10-0${i + 1}`,
          flow: "LIGHT",
          source,
          externalId: source === "APPLE_HEALTH" ? "apple-day-1" : null,
        },
      });
    }
    return a;
  }

  async function expectSyncReaches(a: Account) {
    expect(
      await phone(a, { records: [flow(1, 3), flow(2, 1, "2026-11-22")] }),
    ).toEqual(["updated", "updated"]);
    expect(await phone(a, { deletes: [uuid(1)] })).toEqual(["deleted"]);
  }

  const throughACopy = async (a: Account) => {
    const { payload } = await buildFullBackupPayload(
      getPrismaClient(),
      a.user.id,
      { purpose: "disaster-recovery" },
    );
    await restoreFrom(a, parseBackupPayload(JSON.stringify(payload)));
  };

  it("gives every day back under the source that wrote it", async () => {
    const a = await seed();
    const before = await states(a);
    await throughACopy(a);
    expect(await states(a)).toEqual(before);
    await expectSyncReaches(a);
  });

  /** What the old restore did to the stored rows. */
  const writeAsManual = (a: Account) =>
    getPrismaClient().cycleDayLog.updateMany({
      where: { userId: a.user.id, source: "HEALTH_CONNECT" },
      data: { source: "MANUAL" },
    });

  /** Temperature marks as nightly builds before 1.51 wrote them. */
  async function namePlainly(a: Account, uuids: string[]) {
    const days = await getPrismaClient().cycleDayLog.findMany({
      where: { userId: a.user.id },
      select: { id: true, hcRecordRefs: true },
    });
    for (const { id, hcRecordRefs } of days) {
      await getPrismaClient().cycleDayLog.update({
        where: { id },
        data: {
          hcRecordRefs: hcRecordRefs.map((ref) => {
            const uuid = uuids.find((u) => ref.endsWith(`:${u}`));
            return uuid ? `basalBodyTempC:${uuid}` : ref;
          }),
        },
      });
    }
  }

  const migrate = () =>
    getPrismaClient().$executeRawUnsafe(
      readFileSync(
        resolve(
          process.cwd(),
          "prisma/migrations/0705_health_connect_days_restored_as_manual/migration.sql",
        ),
        "utf8",
      ),
    );

  /** An edit as it was stored before a changed day changed hands. */
  async function editBefore(
    a: Account,
    source: "MANUAL" | "HEALTH_CONNECT",
    body: Record<string, unknown>,
    date = DAY,
  ) {
    const { externalId, hcRecordRefs } = await day(a, date);
    await edit(a, body, date);
    await getPrismaClient().cycleDayLog.update({
      where: { userId_date: { userId: a.user.id, date } },
      data: { source, externalId, hcRecordRefs },
    });
  }

  describe.each(["the migration", "a copy"])("repaired by %s", (by) => {
    const repair = by === "a copy" ? throughACopy : migrate;

    it("keeps a day whose record has moved to another one", async () => {
      const a = await account("ADMIN");
      await phone(a, { records: [flow(1, 2)] });
      await writeAsManual(a);
      await phone(a, { records: [flow(1, 2, "2026-11-25")] });
      const repaired = [
        [DAY, "MANUAL", null, false],
        ["2026-11-25", "HEALTH_CONNECT", `hc:${uuid(1)}`, false],
      ];
      await repair(a);
      expect(await states(a)).toEqual(repaired);
      await throughACopy(a);
      expect(await states(a)).toEqual(repaired);
    });

    it.each(["MANUAL", "HEALTH_CONNECT"] as const)(
      "leaves the person the %s days they had put something on",
      async (source) => {
        const a = await account("ADMIN");
        const bodies: Record<string, unknown>[] = [
          { note: "Bad cramps" },
          { symptoms: [{ key: await symptomKey() }] },
          { basalBodyTempC: 36.6 },
          { sexualActivity: true },
        ];
        const dates = bodies.map((_, i) => `2026-11-1${i}`);
        await phone(a, {
          records: dates.map((date, i) => flow(i + 10, 2, date)),
        });
        for (const [i, body] of bodies.entries()) {
          await editBefore(a, source, body, dates[i]);
        }
        await repair(a);
        expect(
          await phone(a, { deletes: dates.map((_, i) => uuid(i + 10)) }),
        ).toEqual(dates.map(() => "not_found"));
        expect(await states(a)).toEqual(
          dates.map((date) => [date, "MANUAL", null, false]),
        );
      },
    );
  });

  it("is told by the fields the detail records did not fill", async () => {
    for (const repair of [migrate, throughACopy]) {
      const a = await account("ADMIN");
      const [phones, persons] = ["2026-11-10", "2026-11-11"] as const;
      await phone(a, {
        records: [
          temperature(1, phones),
          flow(2, 2, persons),
          temperature(3, persons),
        ],
      });
      await writeAsManual(a);
      // The migration only ever meets marks that name their field.
      if (repair === migrate) await namePlainly(a, [uuid(1), uuid(3)]);
      await editBefore(a, "MANUAL", { sexualActivity: true }, persons);
      await repair(a);
      expect(await states(a)).toEqual([
        [phones, "HEALTH_CONNECT", null, false],
        [persons, "MANUAL", null, false],
      ]);
      expect(await phone(a, { deletes: [uuid(1), uuid(3)] })).toEqual([
        "deleted",
        "not_found",
      ]);
      expect(await day(a, persons)).toMatchObject({
        basalBodyTempC: 36.6,
        hcRecordRefs: [],
      });
      await truncateAllTables(getPrismaClient());
    }
  });

  it("is told from a corrected flow by the audit log in migration 0705", async () => {
    const a = await account();
    await phone(a, { records: [flow(1, 1), flow(2, 1, "2026-11-22")] });
    await writeAsManual(a);
    await editBefore(a, "MANUAL", { flow: "HEAVY" });
    await migrate();
    await phone(a, { records: [flow(1, 1)], deletes: [uuid(2)] });
    expect(await states(a)).toEqual([
      [DAY, "MANUAL", null, false],
      ["2026-11-22", "HEALTH_CONNECT", `hc:${uuid(2)}`, true],
    ]);
    expect(await day(a)).toMatchObject({ flow: "HEAVY" });
  });

  it("reads the source right from a copy taken after a wrong restore", async () => {
    const a = await seed();
    const before = await states(a);
    await writeAsManual(a);
    await throughACopy(a);
    expect(await states(a)).toEqual(before);
  });

  it("is repaired in the stored rows by migration 0705, a taken-over day left alone", async () => {
    const a = await seed();
    await phone(a, { records: [flow(3, 1, "2026-11-23")] });
    const before = await states(a);
    await writeAsManual(a);
    await getPrismaClient().cycleDayLog.create({
      data: {
        userId: a.user.id,
        date: "2026-11-24",
        flow: "HEAVY",
        deletedAt: new Date("2026-11-25T10:00:00Z"),
      },
    });
    await migrate();
    const repaired = await states(a);
    expect(repaired).toEqual([...before, ["2026-11-24", "MANUAL", null, true]]);
    await expectSyncReaches(a);
    // A day the person takes over carries neither mark, so a second run keeps
    // its hands off it.
    await edit(a, { flow: "HEAVY" }, "2026-11-23");
    await migrate();
    expect(await day(a, "2026-11-23")).toMatchObject({ source: "MANUAL" });
  });
});
