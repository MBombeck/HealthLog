/**
 * A night the person deleted whole and then brought back: it takes the
 * phone's next revision like any other night, whichever way it came back.
 * A night that was not brought back, or was deleted again, stays away.
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { POST as postBatch } from "@/app/api/health-connect/batch/route";
import { POST as pair } from "@/app/api/health-connect/pair/route";
import { POST as mintPairing } from "@/app/api/health-connect/pairing/route";
import { POST as createReading } from "@/app/api/measurements/route";
import { POST as bulkDelete } from "@/app/api/measurements/bulk-delete/route";
import { POST as undo } from "@/app/api/measurements/restore/route";
import { encrypt } from "@/lib/crypto";
import { encryptNote } from "@/lib/crypto/note-cipher";
import { buildFullBackupPayload } from "@/lib/export/full-backup-payload";
import { ingestHealthConnectBatch } from "@/lib/health-connect/batch";
import { importHealthConnectExport } from "@/lib/import/health-connect/import";
import { parseBackupPayload } from "@/lib/validations/backup";

import { FIXTURE_SCHEMA_PATH } from "../fixtures/health-connect/build-fixture";
import { anonymous, callRoute } from "../kit/call-route";
import { makeAdmin, makeSession, type SessionFixture } from "../kit/factories";
import { POST as restoreCopy } from "./restore-job-driver";
import { getPrismaClient, truncateAllTables } from "./setup";

vi.mock("@/lib/insights/status-invalidation", () => ({
  invalidateStatusInsightsForTypes: vi.fn().mockResolvedValue(undefined),
}));

const prisma = getPrismaClient();
const scratch = mkdtempSync(join(tmpdir(), "hl-hc-night-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const NIGHT = Date.parse("2026-12-20T22:00:00.000Z");
const MIN = 60_000;
const ONE = "3f0f0a34-0000-4000-8000-000000000001";
const OTHER = "3f0f0a34-0000-4000-8000-000000000002";
const WATCH = "com.example.watch";
const RING = "com.example.ring";

/** Light, deep and REM: the instants the three stages start at and end. */
type Bounds = readonly [number, number, number, number];
const FIRST: Bounds = [0, 60, 120, 180];
const MOVED: Bounds = [1, 61, 121, 181];
const ONE_MOVED: Bounds = [0, 60, 121, 180];
const REVISED: Bounds = [2, 64, 126, 190];
const AGAIN: Bounds = [3, 65, 127, 191];
const LATER: Bounds = [7, 67, 127, 187];
const STAGES = [4, 5, 6];
const minutes = (b: Bounds) => [b[1] - b[0], b[2] - b[1], b[3] - b[2]];

const ms = (minute: number) => NIGHT + minute * MIN;
const iso = (minute: number) => new Date(ms(minute)).toISOString();
const night = (b: Bounds, id = ONE, app = WATCH) => ({
  id,
  type: "SleepSessionRecord",
  package: app,
  start: iso(b[0]),
  end: iso(b[3]),
  stages: STAGES.map((stage, i) => ({
    start: iso(b[i]!),
    end: iso(b[i + 1]!),
    stage,
  })),
});

let userId: string;
let auth: SessionFixture;
beforeEach(async () => {
  await truncateAllTables(prisma);
  const user = await makeAdmin({ timezone: "Europe/Berlin" });
  userId = user.id;
  auth = await makeSession(user);
});

const ingest = async (records: unknown[], deletes: string[] = []) => {
  const out = await ingestHealthConnectBatch(
    {
      userId,
      timezone: "Europe/Berlin",
      records,
      aggregates: [],
      deletes,
      leavesOut: () => false,
    } as unknown as Parameters<typeof ingestHealthConnectBatch>[0],
    prisma,
  );
  return out.results
    .filter((r) => r.kind === "record")
    .map((r) => ("reason" in r && r.reason ? r.reason : r.status));
};
const KEPT_OUT = ["deleted_in_healthlog"];

let files = 0;
/** The person's own export, holding one night, imported on purpose. */
const importFile = async (b: Bounds, staged = true) => {
  const path = join(scratch, `${++files}.db`);
  const db = new DatabaseSync(path);
  db.exec(readFileSync(FIXTURE_SCHEMA_PATH, "utf8"));
  db.exec("PRAGMA user_version = 20");
  db.prepare(
    "INSERT INTO application_info_table(row_id, package_name, app_name) VALUES (1, ?, 'Watch')",
  ).run(WATCH);
  db.prepare(
    "INSERT INTO sleep_session_record_table(row_id, uuid, app_info_id, start_time, end_time) VALUES (1, ?, 1, ?, ?)",
  ).run(Buffer.from(ONE.replaceAll("-", ""), "hex"), ms(b[0]), ms(b[3]));
  const stage = db.prepare(
    "INSERT INTO sleep_stages_table(parent_key, stage_start_time, stage_end_time, stage_type) VALUES (1, ?, ?, ?)",
  );
  if (staged)
    STAGES.forEach((kind, i) => stage.run(ms(b[i]!), ms(b[i + 1]!), kind));
  db.close();
  await importHealthConnectExport({
    prisma,
    dbPath: path,
    userId,
    userTimezone: "Europe/Berlin",
    connectedIntegrations: [],
    origin: "file-import",
  });
};

const rows = (where: object = {}) =>
  prisma.measurement.findMany({
    where: { userId, deletedAt: null, source: "HEALTH_CONNECT", ...where },
    orderBy: { measuredAt: "asc" },
  });
const live = async () => (await rows()).map((r) => r.value);

/** The person selects every stage shown and deletes them; answers the ids. */
const removeNight = async (where: object = {}) => {
  const ids = (await rows(where)).map((r) => r.id);
  const res = await callRoute(bulkDelete, {
    method: "POST",
    route: "/api/measurements/bulk-delete",
    body: { ids },
    auth,
  });
  expect(res.status).toBe(200);
  return ids;
};

/** A revision sent alone, then one with the delete the phone sends along. */
const takesRevisions = async () => {
  expect(await ingest([night(REVISED)])).not.toEqual(KEPT_OUT);
  expect(await live()).toEqual(minutes(REVISED));
  expect(await ingest([night(AGAIN)], [ONE])).not.toEqual(KEPT_OUT);
  expect(await live()).toEqual(minutes(AGAIN));
};
/** Deleted again, it is away again, and so it stays. */
const staysAwayOnceDeletedAgain = async () => {
  await removeNight();
  expect(await ingest([night(REVISED)])).toEqual(KEPT_OUT);
  expect(await ingest([night(LATER)], [ONE])).toEqual(KEPT_OUT);
  expect(await live()).toEqual([]);
};

describe("a deleted night brought back by a file import", () => {
  beforeEach(async () => {
    await ingest([night(FIRST)]);
    await removeNight();
    expect(await live()).toEqual([]);
  });

  it.each([
    ["with the stages as they were", FIRST],
    ["with every start moved", MOVED],
    ["with one boundary moved", ONE_MOVED],
  ])("%s", async (_, held) => {
    await importFile(held);
    expect(await live()).toEqual(minutes(held));
    await takesRevisions();
    await staysAwayOnceDeletedAgain();
  });

  it("as one stretch without stages", async () => {
    await importFile(MOVED, false);
    expect(await live()).toEqual([180]);
    await takesRevisions();
  });

  it("keeps what the person wrote on a stage that did not move", async () => {
    await prisma.measurement.updateMany({
      where: { userId, sleepStage: "CORE" },
      data: { notesEncrypted: encryptNote("woken by the storm") },
    });
    await importFile(ONE_MOVED);
    expect((await rows())[0]!.notesEncrypted).not.toBeNull();
  });

  it("a second time, after it was deleted again", async () => {
    await importFile(MOVED);
    await removeNight();
    await importFile(FIRST);
    expect(await live()).toEqual(minutes(FIRST));
    await takesRevisions();
  });

  it("by an older release, which left the old stages deleted", async () => {
    // An older release wrote the moved stages beside the deleted ones.
    await importFile(MOVED);
    const back = (await rows()).map((r) => r.id);
    await prisma.$executeRaw`
      UPDATE measurements
         SET deleted_by_person_at = deleted_at, apple_health_deleted_at = NULL,
             external_id = ${`hc:${ONE}:`} || (extract(epoch FROM measured_at) * 1000 - value * 60000)::bigint
       WHERE deleted_at IS NOT NULL`;
    await prisma.$executeRaw`
      UPDATE measurements SET created_at = now() AT TIME ZONE 'UTC'
       WHERE id = ANY(${back})`;
    await takesRevisions();
    await staysAwayOnceDeletedAgain();
  });
});

describe("a deleted night brought back another way", () => {
  it("by undoing the deletion", async () => {
    await ingest([night(FIRST)]);
    const ids = await removeNight();
    const res = await callRoute(undo, {
      method: "POST",
      route: "/api/measurements/restore",
      body: { ids },
      auth,
    });
    expect(res.status).toBe(200);
    expect(await live()).toEqual(minutes(FIRST));
    await takesRevisions();
    await staysAwayOnceDeletedAgain();
  });

  const copy = async () => {
    const { payload } = await buildFullBackupPayload(prisma, userId, {
      purpose: "disaster-recovery",
    });
    return prisma.dataBackup.create({
      data: {
        userId,
        type: "COPY_ROUND_TRIP",
        data: encrypt(
          JSON.stringify(parseBackupPayload(JSON.stringify(payload))),
        ),
      },
    });
  };
  const restore = async ({ id }: { id: string }) => {
    const res = await callRoute(restoreCopy as never, {
      method: "POST",
      route: "/api/admin/backups/{id}/restore",
      params: { id },
      body: { confirm: "RESTORE" },
      auth,
      contract: { skip: "the driver answers for the finished job" },
    });
    expect(res.status).toBe(200);
  };

  it("by restoring a copy made before the deletion", async () => {
    await ingest([night(FIRST)]);
    const before = await copy();
    await removeNight();
    await restore(before);
    expect(await live()).toEqual(minutes(FIRST));
    await takesRevisions();
  });

  it.each([
    ["this release", "deleted_by_person_at"],
    ["1.50, which marked no deletion", "NULL"],
  ])("not by a copy made after it, on %s", async (_, mark) => {
    await ingest([night(FIRST)]);
    await removeNight();
    await prisma.$executeRawUnsafe(
      `UPDATE measurements SET deleted_by_person_at = ${mark}`,
    );
    await restore(await copy());
    expect(await ingest([night(REVISED)], [ONE])).toEqual(KEPT_OUT);
    expect(await live()).toEqual([]);
  });
});

describe("a deleted night beside another entry of the same hours", () => {
  it("stays away when the person enters the night by hand", async () => {
    await ingest([night(FIRST)]);
    await removeNight();
    for (const [i, sleepStage] of ["CORE", "DEEP", "REM"].entries()) {
      const res = await callRoute(createReading, {
        method: "POST",
        route: "/api/measurements",
        body: {
          type: "SLEEP_DURATION",
          sleepStage,
          startDate: iso(MOVED[i]!),
          endDate: iso(MOVED[i + 1]!),
        },
        auth,
      });
      expect(res.status).toBeLessThan(300);
    }
    expect(await ingest([night(REVISED)], [ONE])).toEqual(KEPT_OUT);
    expect(await live()).toEqual([]);
    expect(
      await prisma.measurement.count({
        where: { userId, source: "MANUAL", deletedAt: null },
      }),
    ).toBe(3);
  });

  it("stays away while a second app's night is stored and revised", async () => {
    await ingest([night(FIRST), night(LATER, OTHER, RING)]);
    await removeNight({ externalId: { startsWith: `hc:${ONE}` } });
    // The other night is taken back and written again, in one batch and in two.
    await ingest([night(REVISED, OTHER, RING)], [OTHER]);
    await ingest([], [OTHER]);
    expect(await ingest([night(AGAIN)], [ONE])).toEqual(KEPT_OUT);
    await ingest([night(LATER, OTHER, RING)]);
    expect(await ingest([night(REVISED)])).toEqual(KEPT_OUT);
    expect(await live()).toEqual(minutes(LATER));
    for (const row of await rows())
      expect(row.externalId).toContain(`hc:${OTHER}:`);
  });

  it("keeps the stages still shown when its record is kept out", async () => {
    await ingest([night(FIRST)]);
    await removeNight();
    // 1.50 added a stage to a deleted night: shown, beyond what was deleted.
    await prisma.measurement.create({
      data: {
        userId,
        type: "SLEEP_DURATION",
        source: "HEALTH_CONNECT",
        unit: "minutes",
        value: 60,
        measuredAt: new Date(ms(240)),
        externalId: `hc:${ONE}:${ms(180)}`,
        sleepStage: "CORE",
      },
    });
    expect(await ingest([night(REVISED)])).toEqual(KEPT_OUT);
    expect(await live()).toEqual([60]);
  });

  it("keeps them when the record's delete comes along, on the real route", async () => {
    const minted = await callRoute<{ code: string }>(mintPairing, {
      method: "POST",
      route: "/api/health-connect/pairing",
      auth,
    });
    const paired = await callRoute<{ token: string }>(pair, {
      method: "POST",
      route: "/api/health-connect/pair",
      auth: anonymous,
      body: {
        code: minted.data.code,
        installId: "install-0123456789abcdef",
        deviceModel: "Pixel 8",
        appVersion: "0.1.0",
      },
    });
    const token = await prisma.apiToken.findFirstOrThrow({
      where: { userId, permissions: { has: "health-connect:write" } },
    });
    let sent = 0;
    const phone = async (records: unknown[], deletes: string[]) => {
      const res = await callRoute<{
        results: Array<{ kind: string; status: string }>;
      }>(postBatch, {
        method: "POST",
        route: "/api/health-connect/batch",
        auth: {
          kind: "bearer",
          userId,
          token: paired.data.token,
          tokenId: token.id,
          permissions: token.permissions,
        },
        headers: { "Idempotency-Key": `night-batch-key-${++sent}` },
        body: { phase: "live", records, deletes },
      });
      expect(res.status).toBe(200);
      return res.data.results.map((r) => `${r.kind} ${r.status}`);
    };

    // The person deleted the first stage; the two after it came later.
    const first = night([0, 30, 31, 32]);
    await phone([{ ...first, stages: first.stages.slice(0, 1) }], []);
    await removeNight();
    await prisma.measurement.createMany({
      data: [
        [30, 120],
        [120, 180],
      ].map(([start, end]) => ({
        userId,
        type: "SLEEP_DURATION" as const,
        source: "HEALTH_CONNECT" as const,
        unit: "minutes",
        value: end! - start!,
        measuredAt: new Date(ms(end!)),
        externalId: `hc:${ONE}:${ms(start!)}`,
        sleepStage: "DEEP" as const,
      })),
    });
    expect(await live()).toEqual([90, 60]);

    expect(await phone([night(REVISED)], [ONE])).toEqual([
      "record skipped",
      "delete not_found",
    ]);
    expect(await live()).toEqual([90, 60]);

    // Gone from Health Connect, with no revision: gone here.
    expect(await phone([], [ONE])).toEqual(["delete deleted"]);
    expect(await live()).toEqual([]);
  });
});
