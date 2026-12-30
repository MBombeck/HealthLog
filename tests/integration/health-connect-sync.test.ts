/**
 * The Android Health Connect sync against a real Postgres (v1.50.0).
 *
 * Pinned here: the pairing exchange and the token it mints; that a record
 * sent live lands on the row an export of the same record writes (the golden
 * comparison: every row the export import wrote, the live sync writes
 * identically, and re-sending it to the account the export filled changes
 * nothing); deletes by record id, series and stages included; the required
 * Idempotency-Key and its replay; the 429 with Retry-After; and that removing
 * the device locks the phone out.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { gzipSync } from "node:zlib";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { countStatements } from "./query-counter";
import { getPrismaClient, truncateAllTables } from "./setup";
import { buildHealthConnectFixture } from "../fixtures/health-connect/build-fixture";
import { callRoute, anonymous } from "../kit/call-route";
import { makeSession, makeUser } from "../kit/factories";
import { importHealthConnectExport } from "@/lib/import/health-connect/import";
import { hcUuid } from "@/lib/import/health-connect/reader";
import { HC_INSTANT_RECORD_TABLES } from "@/lib/validations/health-connect-sync";
import { checkRateLimit } from "@/lib/rate-limit";
import { foldNutrientDays } from "@/lib/nutrients/day-total";
import { POST as mintPairing } from "@/app/api/health-connect/pairing/route";
import { POST as pair } from "@/app/api/health-connect/pair/route";
import { GET as readState } from "@/app/api/health-connect/state/route";
import { GET as readNutrients } from "@/app/api/nutrients/route";
import { GET as readEnergyBalance } from "@/app/api/nutrients/energy-balance/route";
import { GET as listMeasurements } from "@/app/api/measurements/route";
import { POST as postBatch } from "@/app/api/health-connect/batch/route";
import { DELETE as deleteDevice } from "@/app/api/auth/me/devices/[id]/route";
import { DELETE as revokeToken } from "@/app/api/tokens/[id]/route";
import { loadConnectionFacts } from "@/lib/integrations/connection-health-load";
import { runDeviceStallPass } from "@/lib/sync-stall/devices";
import { writeNutrientDayTotals } from "@/lib/nutrients/day-total-write";
import { loadIntradayPulse } from "@/lib/analytics/intraday-pulse-io";
import { tzOffsetMinutes, userDayKey } from "@/lib/tz/format";
import { runDenseIntradayRetention } from "@/lib/measurements/dense-intraday-retention";
import { encryptNote, readNote } from "@/lib/crypto/note-cipher";
import { MEASUREMENT_NOTES_MAX_LENGTH } from "@/lib/measurements/notes-limit";
import { readWorkoutDetail } from "@/lib/workouts/detail";
import {
  rememberDeletedWorkout,
  WORKOUT_DELETED_IN_HEALTHLOG_REASON,
} from "@/lib/workouts/tombstones";
import { buildCycleBackupSection, restoreCycleData } from "@/lib/cycle/backup";
import { parseBackupPayload } from "@/lib/validations/backup";
import { eventStorage } from "@/lib/logging/context";
import { WideEventBuilder } from "@/lib/logging/event-builder";
import { RANGE_REJECTED_META_KEY } from "@/lib/measurements/plausibility-gate";
import { HealthConnectSink } from "@/lib/import/health-connect/sink";
import { HC_REFUSED_VALUES_META_KEY } from "@/lib/import/health-connect/refused-values";

vi.mock("@/lib/insights/status-invalidation", () => ({
  invalidateStatusInsightsForTypes: vi.fn().mockResolvedValue(undefined),
}));

// The real writer, wrapped so one test can make a day-total write fail.
vi.mock("@/lib/nutrients/day-total-write", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/nutrients/day-total-write")>();
  return {
    ...actual,
    writeNutrientDayTotals: vi.fn(actual.writeNutrientDayTotals),
  };
});

const gates = vi.hoisted(() => ({ cycle: true }));
vi.mock("@/lib/cycle/gate", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/cycle/gate")>()),
  isCycleAvailableForUser: vi.fn(async () => gates.cycle),
}));

const DAY = 86_400_000;
const scratch = mkdtempSync(join(tmpdir(), "hl-hc-sync-"));

beforeEach(async () => {
  await truncateAllTables(getPrismaClient());
  gates.cycle = true;
});

afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
});

interface Paired {
  userId: string;
  auth: {
    kind: "bearer";
    userId: string;
    token: string;
    tokenId: string;
    permissions: string[];
  };
  deviceId: string;
}

async function pairDevice(
  installId = "install-0123456789abcdef",
): Promise<Paired> {
  const user = await makeUser({ timezone: "Europe/Berlin" });
  const session = await makeSession(user);
  const minted = await callRoute<{ code: string; link: string }>(mintPairing, {
    method: "POST",
    route: "/api/health-connect/pairing",
    auth: session,
  });
  expect(minted.status).toBe(200);
  expect(minted.data.link).toContain(encodeURIComponent(minted.data.code));
  const paired = await callRoute<{ token: string; deviceId: string }>(pair, {
    method: "POST",
    route: "/api/health-connect/pair",
    auth: anonymous,
    body: {
      code: minted.data.code,
      installId,
      deviceModel: "Pixel 8",
      appVersion: "0.1.0",
    },
  });
  expect(paired.status).toBe(200);
  const row = await getPrismaClient().apiToken.findFirstOrThrow({
    where: {
      userId: user.id,
      revoked: false,
      permissions: { has: "health-connect:write" },
    },
  });
  return {
    userId: user.id,
    deviceId: paired.data.deviceId,
    auth: {
      kind: "bearer",
      userId: user.id,
      token: paired.data.token,
      tokenId: row.id,
      permissions: row.permissions,
    },
  };
}

type Result = { kind: string; index: number; status: string; reason?: string };

let keySeq = 0;
async function send(p: Paired, body: Record<string, unknown>, key?: string) {
  return callRoute<{ accepted: number; results: Result[] }>(postBatch, {
    method: "POST",
    route: "/api/health-connect/batch",
    auth: p.auth,
    headers: {
      "Idempotency-Key": key ?? `batch-key-${++keySeq}-${Date.now()}`,
    },
    body,
  });
}

// ── The fixture as the app would send it ─────────────────────────────────

const COMMON_COLUMNS = new Set([
  "row_id",
  "uuid",
  "last_modified_time",
  "client_record_id",
  "client_record_version",
  "device_info_id",
  "app_info_id",
  "recording_method",
  "dedupe_hash",
  "time",
  "zone_offset",
  "local_date",
  "local_date_time",
]);

/** Every record of the export database, serialised the way the app does. */
function recordsFromExport(path: string): Array<Record<string, unknown>> {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const device = new Map(
      (
        db
          .prepare(
            "SELECT row_id, device_type, manufacturer, model FROM device_info_table",
          )
          .all() as Array<{
          row_id: number;
          device_type: number;
          manufacturer: string;
          model: string;
        }>
      ).map((r) => [r.row_id, r]),
    );
    const pkg = new Map(
      (
        db
          .prepare("SELECT row_id, package_name FROM application_info_table")
          .all() as Array<{
          row_id: number;
          package_name: string;
        }>
      ).map((r) => [r.row_id, r.package_name]),
    );
    const iso = (ms: number) => new Date(ms).toISOString();
    const base = (row: Record<string, unknown>) => ({
      id: hcUuid(row.uuid)!,
      package: pkg.get(row.app_info_id as number),
      ...(typeof row.device_info_id === "number"
        ? {
            deviceType: device.get(row.device_info_id)!.device_type,
            device: {
              manufacturer: device.get(row.device_info_id)!.manufacturer,
              model: device.get(row.device_info_id)!.model,
            },
          }
        : {}),
    });
    const out: Array<Record<string, unknown>> = [];
    for (const [type, table] of Object.entries(HC_INSTANT_RECORD_TABLES)) {
      for (const row of db.prepare(`SELECT * FROM ${table}`).all() as Array<
        Record<string, unknown>
      >) {
        const fields: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(row)) {
          if (COMMON_COLUMNS.has(k)) continue;
          if (typeof v === "number" || typeof v === "string") fields[k] = v;
        }
        out.push({
          ...base(row),
          type,
          time: iso(row.time as number),
          zoneOffsetSeconds: row.zone_offset,
          fields,
        });
      }
    }
    for (const row of db
      .prepare("SELECT * FROM heart_rate_record_table")
      .all() as Array<Record<string, unknown>>) {
      const samples = (
        db
          .prepare(
            "SELECT epoch_millis, beats_per_minute FROM heart_rate_record_series_table WHERE parent_key = ? ORDER BY epoch_millis",
          )
          .all(row.row_id as number) as Array<{
          epoch_millis: number;
          beats_per_minute: number;
        }>
      ).map((s) => ({ time: iso(s.epoch_millis), bpm: s.beats_per_minute }));
      out.push({
        ...base(row),
        type: "HeartRateRecord",
        start: iso(row.start_time as number),
        end: iso(row.end_time as number),
        samples,
      });
    }
    for (const row of db
      .prepare("SELECT * FROM sleep_session_record_table")
      .all() as Array<Record<string, unknown>>) {
      const stages = (
        db
          .prepare(
            "SELECT stage_start_time, stage_end_time, stage_type FROM sleep_stages_table WHERE parent_key = ?",
          )
          .all(row.row_id as number) as Array<{
          stage_start_time: number;
          stage_end_time: number;
          stage_type: number;
        }>
      ).map((s) => ({
        start: iso(s.stage_start_time),
        end: iso(s.stage_end_time),
        stage: s.stage_type,
      }));
      out.push({
        ...base(row),
        type: "SleepSessionRecord",
        start: iso(row.start_time as number),
        end: iso(row.end_time as number),
        stages,
      });
    }
    for (const row of db
      .prepare("SELECT * FROM exercise_session_record_table")
      .all() as Array<Record<string, unknown>>) {
      out.push({
        ...base(row),
        type: "ExerciseSessionRecord",
        start: iso(row.start_time as number),
        end: iso(row.end_time as number),
        // The phone reads the record through the Jetpack client, which hands
        // over its own constant for the platform code the export stores
        // (`toSdkExerciseSessionType`): running is 33 there and 56 here, and
        // a code without a twin becomes OTHER_WORKOUT (0).
        exerciseType: row.exercise_type === 33 ? 56 : 0,
      });
    }
    return out;
  } finally {
    db.close();
  }
}

/** Send records in batches inside the item and sample caps. */
async function sendAll(p: Paired, records: Array<Record<string, unknown>>) {
  const results: Result[] = [];
  let chunk: Array<Record<string, unknown>> = [];
  let samples = 0;
  const flush = async () => {
    if (chunk.length === 0) return;
    const res = await send(p, { phase: "backfill", records: chunk });
    expect(res.status).toBe(200);
    results.push(...res.data.results);
    chunk = [];
    samples = 0;
  };
  for (const r of records) {
    const n = Array.isArray(r.samples) ? r.samples.length : 0;
    if (chunk.length >= 500 || samples + n > 5000) await flush();
    chunk.push(r);
    samples += n;
  }
  await flush();
  return results;
}

const ROW_SELECT = {
  type: true,
  externalId: true,
  value: true,
  valueMin: true,
  valueMax: true,
  unit: true,
  measuredAt: true,
  sleepStage: true,
  glucoseContext: true,
  deviceType: true,
  externalSourceVersion: true,
} as const;

async function hcRows(userId: string) {
  const rows = await getPrismaClient().measurement.findMany({
    where: {
      userId,
      source: "HEALTH_CONNECT",
      deletedAt: null,
      externalId: { startsWith: "hc:" },
    },
    select: ROW_SELECT,
  });
  return new Map(rows.map((r) => [`${r.type}|${r.externalId}`, r]));
}

describe("pairing", () => {
  it("exchanges a code once for a narrow token bound to a device", async () => {
    const user = await makeUser();
    const session = await makeSession(user);
    const minted = await callRoute<{
      code: string;
      expiresAt: string;
      link: string;
    }>(mintPairing, {
      method: "POST",
      route: "/api/health-connect/pairing",
      auth: session,
    });
    expect(minted.data.code).toMatch(/^hcp_[0-9a-f]{32}$/);
    expect(minted.data.link).toMatch(/^healthlog-sync:\/\/pair\?server=/);
    // As a person types it from the web, in groups and with capitals.
    const typed = minted.data.code.replace(/.{4}/g, "$& ").toUpperCase();
    const body = { code: typed, installId: "abcdefghijklmnop" };
    const first = await callRoute<{
      token: string;
      tokenExpiresAt: string;
      deviceId: string;
    }>(pair, {
      method: "POST",
      route: "/api/health-connect/pair",
      auth: anonymous,
      body,
    });
    expect(first.status).toBe(200);
    expect(first.data.token).toMatch(/^hlk_/);
    const lifetime = Date.parse(first.data.tokenExpiresAt) - Date.now();
    expect(lifetime).toBeGreaterThan(364 * DAY);
    const token = await getPrismaClient().apiToken.findFirstOrThrow({
      where: { userId: user.id, permissions: { has: "health-connect:write" } },
    });
    expect(token.permissions).toEqual(["health-connect:write"]);
    const device = await getPrismaClient().device.findUniqueOrThrow({
      where: { id: first.data.deviceId },
    });
    expect(device).toMatchObject({
      platform: "android",
      apiTokenId: token.id,
      userId: user.id,
    });

    const again = await callRoute(pair, {
      method: "POST",
      route: "/api/health-connect/pair",
      auth: anonymous,
      body,
    });
    expect(again.status).toBe(401);
    expect(again.meta?.errorCode).toBe("health-connect.pair.code_invalid");
  });

  it("re-pairing the same install revokes its previous token", async () => {
    const first = await pairDevice("same-install-000000");
    const session = await makeSession({ id: first.userId });
    const minted = await callRoute<{ code: string }>(mintPairing, {
      method: "POST",
      route: "/api/health-connect/pairing",
      auth: session,
    });
    const second = await callRoute<{ deviceId: string }>(pair, {
      method: "POST",
      route: "/api/health-connect/pair",
      auth: anonymous,
      body: { code: minted.data.code, installId: "same-install-000000" },
    });
    expect(second.data.deviceId).toBe(first.deviceId);
    const old = await getPrismaClient().apiToken.findUniqueOrThrow({
      where: { id: first.auth.tokenId },
    });
    expect(old.revoked).toBe(true);
  });

  it("answers state to the device token and refuses a session", async () => {
    const p = await pairDevice();
    const state = await callRoute<{
      wantedTypes: string[];
      rawHeartRateDays: number;
      types: Record<string, unknown>;
    }>(readState, {
      method: "GET",
      route: "/api/health-connect/state",
      auth: p.auth,
    });
    expect(state.status).toBe(200);
    expect(state.data.wantedTypes).toContain("WeightRecord");
    expect(state.data.rawHeartRateDays).toBe(90);
    expect(Object.keys(state.data.types)).toContain("SleepSessionRecord");

    const session = await makeSession({ id: p.userId });
    const refused = await callRoute(readState, {
      method: "GET",
      route: "/api/health-connect/state",
      auth: session,
    });
    expect(refused.status).toBe(403);
    expect(refused.meta?.errorCode).toBe(
      "health-connect.device_token_required",
    );
  });

  it("marks the device seen on every state read, without a delivery stamp", async () => {
    const p = await pairDevice();
    const db = getPrismaClient();
    const long = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000);
    await db.device.update({
      where: { id: p.deviceId },
      data: { lastSeen: long },
    });
    const state = await callRoute(readState, {
      method: "GET",
      route: "/api/health-connect/state",
      auth: p.auth,
    });
    expect(state.status).toBe(200);
    const device = await db.device.findUniqueOrThrow({
      where: { id: p.deviceId },
    });
    expect(device.lastSeen.getTime()).toBeGreaterThan(long.getTime());
    expect(device.healthIngestAt).toBeNull();
  });

  it("keeps the card stale while the phone checks in and every batch is refused", async () => {
    const p = await pairDevice();
    const db = getPrismaClient();
    const delivered = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000);
    await db.device.update({
      where: { id: p.deviceId },
      data: { lastSeen: delivered, healthIngestAt: delivered },
    });
    const state = await callRoute(readState, {
      method: "GET",
      route: "/api/health-connect/state",
      auth: p.auth,
    });
    expect(state.status).toBe(200);
    const refused = await send(p, { phase: "live", records: "not a list" });
    expect(refused.status).toBe(422);

    const device = await db.device.findUniqueOrThrow({
      where: { id: p.deviceId },
    });
    expect(device.lastSeen.getTime()).toBeGreaterThan(delivered.getTime());
    expect(device.healthIngestAt?.getTime()).toBe(delivered.getTime());

    const facts = (
      await loadConnectionFacts(p.userId, ["health-connect-app"], new Date())
    ).get("health-connect-app");
    expect(facts?.syncHealth.verdict).toBe("stale");
    expect(facts?.health?.lastSuccessAt).toBe(delivered.toISOString());
    expect(facts?.health?.diagnostics.lastAttemptAt).toBe(
      device.lastSeen.toISOString(),
    );
  });

  it("locks the phone out once the device is removed", async () => {
    const p = await pairDevice();
    const session = await makeSession({ id: p.userId });
    const removed = await callRoute(deleteDevice, {
      method: "DELETE",
      route: "/api/auth/me/devices/{id}",
      params: { id: p.deviceId },
      auth: session,
    });
    expect(removed.status).toBe(200);
    const after = await callRoute(readState, {
      method: "GET",
      route: "/api/health-connect/state",
      auth: p.auth,
      contract: { skip: "401 from the generic gate" },
    });
    expect(after.status).toBe(401);
  });
});

describe("paired means a living token", () => {
  async function connected(userId: string, now = new Date()) {
    const facts = await loadConnectionFacts(
      userId,
      ["health-connect-app"],
      now,
    );
    return facts.get("health-connect-app")?.connected;
  }

  it("revoking the device's token in the token list unpairs the device", async () => {
    const p = await pairDevice();
    const session = await makeSession({ id: p.userId });
    await getPrismaClient().appSettings.upsert({
      where: { id: "singleton" },
      create: { id: "singleton", apiGlobal: true },
      update: { apiGlobal: true },
    });
    expect(await connected(p.userId)).toBe(true);

    const res = await callRoute(revokeToken, {
      method: "DELETE",
      route: "/api/tokens/{id}",
      params: { id: p.auth.tokenId },
      auth: session,
    });
    expect(res.status).toBe(200);

    const token = await getPrismaClient().apiToken.findUniqueOrThrow({
      where: { id: p.auth.tokenId },
    });
    expect(token.revoked).toBe(true);
    expect(
      await getPrismaClient().device.findUnique({ where: { id: p.deviceId } }),
    ).toBeNull();
    expect(await connected(p.userId)).toBe(false);
  });

  it("a device whose token ran out is no connection and no stall", async () => {
    const p = await pairDevice();
    const now = new Date();
    const db = getPrismaClient();
    // A lost phone: it delivered, went quiet, was flagged, then its token
    // reached its end.
    await db.device.update({
      where: { id: p.deviceId },
      data: {
        healthIngestAt: new Date(now.getTime() - 10 * DAY),
        healthQuietSince: new Date(now.getTime() - 9 * DAY),
      },
    });
    expect(await connected(p.userId, now)).toBe(true);
    await db.apiToken.update({
      where: { id: p.auth.tokenId },
      data: { expiresAt: new Date(now.getTime() - 1000) },
    });

    expect(await connected(p.userId, now)).toBe(false);
    const facts = await runDeviceStallPass(db, now);
    expect(facts.judged).toBe(0);
    expect(facts.flagged).toBe(0);
    const device = await db.device.findUniqueOrThrow({
      where: { id: p.deviceId },
    });
    expect(device.healthQuietSince).toBeNull();
  });

  it("a paired device that went quiet is still judged", async () => {
    const p = await pairDevice();
    const now = new Date();
    const db = getPrismaClient();
    await db.device.update({
      where: { id: p.deviceId },
      data: { healthIngestAt: new Date(now.getTime() - 10 * DAY) },
    });
    const facts = await runDeviceStallPass(db, now);
    expect(facts.judged).toBe(1);
  });

  it("a device quiet past the history window is left out, unless flagged", async () => {
    const p = await pairDevice();
    const now = new Date();
    const db = getPrismaClient();
    await db.device.update({
      where: { id: p.deviceId },
      data: { healthIngestAt: new Date(now.getTime() - 30 * DAY) },
    });
    expect((await runDeviceStallPass(db, now)).judged).toBe(0);

    await db.device.update({
      where: { id: p.deviceId },
      data: { healthQuietSince: new Date(now.getTime() - 30 * DAY) },
    });
    const facts = await runDeviceStallPass(db, now);
    expect(facts.judged).toBe(1);
    expect(facts.cleared).toBe(1);
  });
});

describe("one record, one row: export and live sync", () => {
  it("writes every row the export import wrote, identically", async () => {
    const path = join(scratch, "golden.db");
    buildHealthConnectFixture(path, { days: 3 });
    const exportUser = await makeUser({ timezone: "Europe/Berlin" });
    await importHealthConnectExport({
      prisma: getPrismaClient(),
      dbPath: path,
      userId: exportUser.id,
      userTimezone: "Europe/Berlin",
      connectedIntegrations: [],
      origin: "file-import",
    });
    const exported = await hcRows(exportUser.id);
    expect(exported.size).toBeGreaterThan(50);

    const p = await pairDevice();
    const results = await sendAll(p, recordsFromExport(path));
    expect(results.filter((r) => r.status === "rejected")).toEqual([]);
    const live = await hcRows(p.userId);
    const missing: string[] = [];
    const differ: string[] = [];
    for (const [key, row] of exported) {
      const twin = live.get(key);
      if (!twin) missing.push(key);
      else if (JSON.stringify(twin) !== JSON.stringify(row)) differ.push(key);
    }
    expect(missing).toEqual([]);
    expect(differ).toEqual([]);
    // The origin is part of that comparison, and it is really there.
    const origins = new Set(
      [...live.values()].map((r) => r.externalSourceVersion),
    );
    expect(origins.has(null)).toBe(false);
    expect([...origins].some((o) => o!.endsWith("|Google Pixel Watch"))).toBe(
      true,
    );

    const workouts = (userId: string) =>
      getPrismaClient().workout.findMany({
        where: { userId, source: "HEALTH_CONNECT" },
        select: {
          externalId: true,
          sportType: true,
          startedAt: true,
          endedAt: true,
          durationSec: true,
          metadata: true,
          externalSourceVersion: true,
        },
        orderBy: { externalId: "asc" },
      });
    const exportedWorkouts = await workouts(exportUser.id);
    const liveWorkouts = new Map(
      (await workouts(p.userId)).map((w) => [w.externalId, w]),
    );
    expect(exportedWorkouts.length).toBeGreaterThan(0);
    // The same sport from both numberings; the metadata keeps each one's own
    // raw code and says which numbering it is.
    for (const { metadata, ...w } of exportedWorkouts) {
      const { metadata: liveMetadata, ...twin } = liveWorkouts.get(
        w.externalId,
      )!;
      expect(twin).toEqual(w);
      expect(metadata).toMatchObject({
        healthConnectExerciseTypeScheme: "platform",
      });
      expect(liveMetadata).toMatchObject({
        healthConnectExerciseTypeScheme: "androidx",
      });
    }
    expect(exportedWorkouts.map((w) => w.sportType)).toContain("running");
  });

  it("finds the export's rows already there and changes nothing", async () => {
    const path = join(scratch, "golden-same.db");
    buildHealthConnectFixture(path, { days: 2 });
    const p = await pairDevice();
    await importHealthConnectExport({
      prisma: getPrismaClient(),
      dbPath: path,
      userId: p.userId,
      userTimezone: "Europe/Berlin",
      connectedIntegrations: [],
      origin: "file-import",
    });
    const before = await hcRows(p.userId);
    const records = recordsFromExport(path);
    const results = await sendAll(p, records);
    const after = await hcRows(p.userId);
    for (const [key, row] of before) {
      expect(JSON.stringify(after.get(key))).toBe(JSON.stringify(row));
    }
    expect(results.filter((r) => r.status === "updated")).toEqual([]);

    // A day total the export wrote, sent as the aggregate Health Connect
    // computes: the same `stats:` row, unchanged.
    const steps = await getPrismaClient().measurement.findFirstOrThrow({
      where: {
        userId: p.userId,
        type: "ACTIVITY_STEPS",
        source: "HEALTH_CONNECT",
      },
      select: { externalId: true, value: true },
    });
    const day = steps.externalId!.slice(-10);
    const agg = await send(p, {
      phase: "live",
      aggregates: [{ metric: "STEPS_COUNT_TOTAL", day, value: steps.value }],
    });
    expect(agg.data.results).toEqual([
      { kind: "aggregate", index: 0, status: "unchanged" },
    ]);
    const overwrite = await send(p, {
      phase: "live",
      aggregates: [
        { metric: "STEPS_COUNT_TOTAL", day, value: steps.value + 100 },
      ],
    });
    expect(overwrite.data.results[0]!.status).toBe("updated");
  });

  it("an export written before the day was over leaves the phone's total", async () => {
    const path = join(scratch, "golden-partial.db");
    buildHealthConnectFixture(path, { days: 2 });
    const p = await pairDevice();
    const db = getPrismaClient();
    const run = () =>
      importHealthConnectExport({
        prisma: db,
        dbPath: path,
        userId: p.userId,
        userTimezone: "Europe/Berlin",
        connectedIntegrations: [],
        origin: "file-import",
      });
    await run();
    const steps = () =>
      db.measurement.findMany({
        where: { userId: p.userId, type: "ACTIVITY_STEPS" },
        select: { externalId: true, value: true, statsComputedAt: true },
        orderBy: { measuredAt: "asc" },
      });
    const [first, second] = await steps();
    const sendTotal = (row: { externalId: string | null }, value: number) =>
      send(p, {
        phase: "live",
        aggregates: [
          {
            metric: "STEPS_COUNT_TOTAL",
            day: row.externalId!.slice(-10),
            value,
            computedAt: new Date().toISOString(),
          },
        ],
      });
    // One day the phone counted further, one it only confirmed.
    await sendTotal(first!, first!.value + 500);
    await sendTotal(second!, second!.value);
    const synced = await steps();
    expect(synced.every((r) => r.statsComputedAt !== null)).toBe(true);

    await run();
    expect(await steps()).toEqual(synced);

    // A day the phone sent only in part is still raised by the export.
    await db.measurement.updateMany({
      where: { userId: p.userId, externalId: second!.externalId },
      data: { value: 10 },
    });
    await run();
    expect((await steps())[1]!.value).toBe(second!.value);
  });
});

describe("batch", () => {
  const t0 = Date.now() - 2 * DAY;
  const uuid = (n: number) =>
    `${n.toString(16).padStart(8, "0")}-aaaa-4bbb-8ccc-${n.toString(16).padStart(12, "0")}`;
  const weight = (n: number, grams: number) => ({
    id: uuid(n),
    type: "WeightRecord",
    time: new Date(t0 + n * 60_000).toISOString(),
    zoneOffsetSeconds: 3600,
    fields: { weight: grams },
  });

  it("moves re-sent values in one statement, not one a row", async () => {
    const p = await pairDevice();
    const db = getPrismaClient();
    // 400 hourly means from a fixed past stretch and 50 readings.
    const hourly = (h: number, avg: number) => {
      const at = new Date(Date.UTC(2026, 5, 1) + h * 3_600_000);
      return {
        metric: "HEART_RATE_BPM",
        hour: at.toISOString().slice(0, 13),
        zoneOffsetSeconds: 7200,
        avg,
        min: avg - 10,
        max: avg + 10,
      };
    };
    const first = await send(p, {
      phase: "backfill",
      records: Array.from({ length: 50 }, (_, i) => weight(100 + i, 80_000)),
      aggregates: Array.from({ length: 400 }, (_, h) => hourly(h, 60)),
    });
    expect(first.data.accepted).toBe(450);
    const before = await db.measurement.findMany({
      where: { userId: p.userId },
      select: { id: true, syncVersion: true, updatedAt: true },
    });
    expect(before).toHaveLength(450);
    expect(before.every((r) => r.syncVersion === 1)).toBe(true);

    // Every mean moves, the first 49 readings move, one stays, and a reading
    // sent twice ends at its later value.
    const { result: again, statements } = await countStatements(() =>
      send(p, {
        phase: "backfill",
        records: [
          ...Array.from({ length: 49 }, (_, i) => weight(100 + i, 81_000)),
          weight(149, 80_000),
          weight(100, 82_000),
        ],
        aggregates: Array.from({ length: 400 }, (_, h) => hourly(h, 61)),
      }),
    );
    expect(again.status).toBe(200);
    const statuses = again.data.results.map((r) => r.status);
    expect(statuses.filter((s) => s === "updated")).toHaveLength(450);
    expect(statuses.filter((s) => s === "unchanged")).toEqual(["unchanged"]);

    const valueUpdates = statements.filter((s) =>
      /^UPDATE (measurements AS m|"public"\."measurements") SET "?value"? =/.test(
        s,
      ),
    );
    // One statement for the readings, one for the means; per row it was 449.
    expect(valueUpdates).toHaveLength(2);

    const after = await db.measurement.findMany({
      where: { userId: p.userId },
      select: {
        id: true,
        type: true,
        externalId: true,
        value: true,
        valueMin: true,
        valueMax: true,
        syncVersion: true,
        updatedAt: true,
      },
    });
    const stamp = new Map(before.map((r) => [r.id, r.updatedAt.getTime()]));
    const weights = after.filter((r) => r.type === "WEIGHT");
    const pulses = after.filter((r) => r.type === "PULSE");
    expect(pulses).toHaveLength(400);
    for (const r of pulses) {
      expect([r.value, r.valueMin, r.valueMax]).toEqual([61, 51, 71]);
      expect(r.syncVersion).toBe(2);
      expect(r.updatedAt.getTime()).toBeGreaterThan(stamp.get(r.id)!);
    }
    const byId = new Map(weights.map((r) => [r.externalId, r]));
    expect(byId.get(`hc:${uuid(100)}`)).toMatchObject({
      value: 82,
      syncVersion: 2,
    });
    expect(byId.get(`hc:${uuid(120)}`)).toMatchObject({
      value: 81,
      syncVersion: 2,
    });
    const kept = byId.get(`hc:${uuid(149)}`)!;
    expect(kept).toMatchObject({ value: 80, syncVersion: 1 });
    expect(kept.updatedAt.getTime()).toBe(stamp.get(kept.id));
  });

  it("answers per item: written, malformed, unwanted, unmappable", async () => {
    const p = await pairDevice();
    const res = await send(p, {
      phase: "live",
      records: [
        weight(1, 81_250),
        { id: "not-a-uuid", type: "WeightRecord" },
        { id: uuid(2), type: "StepsCadenceRecord" },
        { ...weight(3, 0), fields: {} },
      ],
    });
    expect(res.status).toBe(200);
    expect(res.data.results).toEqual([
      { kind: "record", index: 0, status: "inserted" },
      { kind: "record", index: 1, status: "rejected", reason: "malformed" },
      {
        kind: "record",
        index: 2,
        status: "skipped",
        reason: "type_not_wanted",
      },
      { kind: "record", index: 3, status: "skipped", reason: "no_value" },
    ]);
    expect(res.data.accepted).toBe(3);
    const row = await getPrismaClient().measurement.findFirstOrThrow({
      where: { userId: p.userId, externalId: `hc:${uuid(1)}` },
    });
    expect(row).toMatchObject({
      type: "WEIGHT",
      value: 81.25,
      source: "HEALTH_CONNECT",
    });
  });

  it("names the type and the span of refused respiratory-rate values", async () => {
    const p = await pairDevice();
    // Per-minute samples in breaths per minute: a slow sleeper, a quiet
    // night and a run pass; a missing estimate, a minute under the floor and
    // a per-hour figure are refused.
    const rates = [5.8, 12.4, 42, 0, 1.5, 840];
    const respiratory = (n: number, rate: number) => ({
      id: uuid(500 + n),
      type: "RespiratoryRateRecord",
      time: new Date(t0 + n * 60_000).toISOString(),
      zoneOffsetSeconds: 3600,
      fields: { rate },
    });
    const res = await send(p, {
      phase: "backfill",
      records: rates.map((rate, n) => respiratory(n, rate)),
    });
    expect(res.status).toBe(200);
    expect(res.data.results.map((r) => [r.status, r.reason])).toEqual([
      ["inserted", undefined],
      ["inserted", undefined],
      ["inserted", undefined],
      ["skipped", "out_of_range"],
      ["skipped", "out_of_range"],
      ["skipped", "out_of_range"],
    ]);
    const rows = await getPrismaClient().measurement.findMany({
      where: { userId: p.userId, type: "RESPIRATORY_RATE" },
      orderBy: { measuredAt: "asc" },
      select: { value: true, source: true },
    });
    expect(rows.map((r) => r.value)).toEqual([5.8, 12.4, 42]);

    // The request's log line carries the type, the count and the lowest and
    // highest refused value; no time, no record id.
    const event = new WideEventBuilder("http");
    const sink = new HealthConnectSink(getPrismaClient(), p.userId, "sync");
    const outcomes = await eventStorage.run(event, () =>
      sink.writeRows(
        rates.map((value, n) => ({
          type: "RESPIRATORY_RATE" as const,
          value,
          measuredAt: new Date(t0 + DAY + n * 60_000),
          externalId: `hc:${uuid(600 + n)}`,
          sleepStage: null,
          deviceType: null,
        })),
        { sameReadingCheck: true, hourlyPulse: false },
      ),
    );
    expect(outcomes.filter((o) => o.status === "skipped")).toHaveLength(3);
    const meta = event.toJSON().meta;
    expect(meta?.[HC_REFUSED_VALUES_META_KEY]).toEqual({
      RESPIRATORY_RATE: { count: 3, min: 0, max: 840 },
    });
    expect(meta?.[RANGE_REJECTED_META_KEY]).toMatchObject({ total: 3 });
  });

  it("deletes a sleep session with its stages, and a second delete finds nothing", async () => {
    const p = await pairDevice();
    const start = t0;
    const session = {
      id: uuid(7),
      type: "SleepSessionRecord",
      start: new Date(start).toISOString(),
      end: new Date(start + 3 * 3_600_000).toISOString(),
      stages: [
        {
          start: new Date(start).toISOString(),
          end: new Date(start + 3_600_000).toISOString(),
          stage: 4,
        },
        {
          start: new Date(start + 3_600_000).toISOString(),
          end: new Date(start + 3 * 3_600_000).toISOString(),
          stage: 5,
        },
      ],
    };
    await send(p, { phase: "live", records: [session] });
    const live = () =>
      getPrismaClient().measurement.count({
        where: {
          userId: p.userId,
          externalId: { startsWith: `hc:${uuid(7)}` },
          deletedAt: null,
        },
      });
    expect(await live()).toBe(2);
    const del = await send(p, {
      phase: "live",
      deletes: [uuid(7).toUpperCase()],
    });
    expect(del.data.results).toEqual([
      { kind: "delete", index: 0, status: "deleted" },
    ]);
    expect(await live()).toBe(0);
    const again = await send(p, { phase: "live", deletes: [uuid(7)] });
    expect(again.data.results).toEqual([
      { kind: "delete", index: 0, status: "not_found" },
    ]);
    // Health Connect took it back, not the person: a record that comes again
    // is stored again.
    const back = await send(p, { phase: "live", records: [session] });
    expect(back.data.results[0]).toMatchObject({ status: "inserted" });
    expect(await live()).toBe(2);
  });

  it("writes a nutrition record as a meal, and its delete tombstones it", async () => {
    const p = await pairDevice();
    const db = getPrismaClient();
    const meal = {
      id: uuid(9),
      type: "NutritionRecord",
      start: new Date(t0).toISOString(),
      end: new Date(t0 + 20 * 60_000).toISOString(),
      name: "Oat porridge",
      mealType: 1,
      fields: { energy: 350_000, protein: 12.5, total_carbohydrate: 54 },
    };
    // The nutrients module is off: the meal is skipped, nothing stored.
    const off = await send(p, { phase: "live", records: [meal] });
    expect(off.data.results[0]).toMatchObject({
      status: "skipped",
      reason: "nutrients_module_off",
    });
    await db.user.update({
      where: { id: p.userId },
      data: { modulePreferencesJson: { nutrients: true } },
    });
    const on = await send(p, { phase: "live", records: [meal] });
    expect(on.data.results[0]).toMatchObject({ status: "inserted" });
    const row = await db.mealEntry.findFirstOrThrow({
      where: { userId: p.userId },
    });
    expect(row).toMatchObject({
      source: "HEALTH_CONNECT",
      externalId: `hc:${uuid(9)}`,
      mealType: "breakfast",
      nutrients: { energy: 350, protein: 12.5, carbohydrates: 54 },
    });
    expect(row.endedAt?.toISOString()).toBe(meal.end);
    // The sync sends no day totals; the meal makes the day's.
    const totals = () =>
      db.nutrientIntakeDay.findMany({
        where: { userId: p.userId, source: "HEALTH_CONNECT" },
        select: { nutrient: true, amount: true },
        orderBy: { nutrient: "asc" },
      });
    expect(await totals()).toEqual([
      { nutrient: "carbohydrates", amount: 54 },
      { nutrient: "energy", amount: 350 },
      { nutrient: "protein", amount: 12.5 },
    ]);
    const again = await send(p, { phase: "live", records: [meal] });
    expect(again.data.results[0]).toMatchObject({ status: "unchanged" });

    const del = await send(p, { phase: "live", deletes: [uuid(9)] });
    expect(del.data.results).toEqual([
      { kind: "delete", index: 0, status: "deleted" },
    ]);
    // The deleted meal leaves the day's total.
    expect((await totals()).every((t) => t.amount === 0)).toBe(true);
    // Health Connect deleted it, so Health Connect may bring it back.
    const back = await send(p, { phase: "live", records: [meal] });
    expect(back.data.results[0]).toMatchObject({ status: "updated" });
    expect(await totals()).toContainEqual({ nutrient: "energy", amount: 350 });
  });

  it("puts a day total right on the retry of a batch whose refresh failed", async () => {
    const p = await pairDevice();
    const db = getPrismaClient();
    await db.user.update({
      where: { id: p.userId },
      data: { modulePreferencesJson: { nutrients: true } },
    });
    const meal = {
      id: uuid(40),
      type: "NutritionRecord",
      start: new Date(t0).toISOString(),
      end: new Date(t0).toISOString(),
      fields: { energy: 450_000 },
    };
    vi.mocked(writeNutrientDayTotals).mockImplementationOnce(
      async (_userId, _source, entries) => ({
        inserted: 0,
        updated: 0,
        statuses: entries.map((e) => ({
          index: e.index,
          status: "failed" as const,
        })),
      }),
    );
    // The total cannot be written: the batch fails and the meal goes with it,
    // so the retry finds the same change to make.
    const failed = await callRoute(postBatch, {
      method: "POST",
      route: "/api/health-connect/batch",
      auth: p.auth,
      headers: { "Idempotency-Key": `batch-key-fail-${Date.now()}` },
      body: { phase: "live", records: [meal] },
      contract: { skip: "an injected server failure, which no route declares" },
    });
    expect(failed.status).toBe(500);
    expect(await db.mealEntry.count({ where: { userId: p.userId } })).toBe(0);
    expect(
      await db.nutrientIntakeDay.count({ where: { userId: p.userId } }),
    ).toBe(0);
    const retry = await send(p, { phase: "live", records: [meal] });
    expect(retry.data.results[0]).toMatchObject({ status: "inserted" });
    expect(
      await db.nutrientIntakeDay.findMany({
        where: { userId: p.userId, nutrient: "energy" },
        select: { amount: true },
      }),
    ).toEqual([{ amount: 450 }]);
  });

  it("moves a meal's energy to its new day when the meal moves", async () => {
    const p = await pairDevice();
    const db = getPrismaClient();
    await db.user.update({
      where: { id: p.userId },
      data: { modulePreferencesJson: { nutrients: true } },
    });
    const meal = (start: number) => ({
      id: uuid(30),
      type: "NutritionRecord",
      start: new Date(start).toISOString(),
      end: new Date(start).toISOString(),
      fields: { energy: 500_000 },
    });
    await send(p, { phase: "live", records: [meal(t0)] });
    const moved = await send(p, {
      phase: "live",
      records: [meal(t0 - 2 * DAY)],
    });
    expect(moved.data.results[0]).toMatchObject({ status: "updated" });
    const rows = await db.nutrientIntakeDay.findMany({
      where: { userId: p.userId, nutrient: "energy" },
      select: { day: true, amount: true },
      orderBy: { day: "asc" },
    });
    expect(rows.map((r) => r.amount)).toEqual([500, 0]);
  });

  it("sums one app's meals into the day total, not two apps mirroring them", async () => {
    const p = await pairDevice();
    const db = getPrismaClient();
    await db.user.update({
      where: { id: p.userId },
      data: { modulePreferencesJson: { nutrients: true } },
    });
    // Minutes apart from 11:00 UTC (midday in Europe/Berlin), so the three
    // land on one local day whatever time the suite runs; `t0` itself can sit
    // minutes before local midnight.
    const noon = new Date(t0);
    noon.setUTCHours(11, 0, 0, 0);
    const at = (m: number) =>
      new Date(noon.getTime() + m * 60_000).toISOString();
    const meal = (n: number, pkg: string, m: number, kcal: number) => ({
      id: uuid(20 + n),
      type: "NutritionRecord",
      package: pkg,
      start: at(m),
      end: at(m),
      mealType: 0,
      fields: { energy: kcal * 1000 },
    });
    const res = await send(p, {
      phase: "live",
      records: [
        // The tracker logs two meals; a second app mirrors one of them.
        meal(1, "com.tracker", 0, 400),
        meal(2, "com.tracker", 10, 300),
        meal(3, "com.mirror", 0, 400),
      ],
    });
    expect(res.data.results.map((r) => r.status)).toEqual([
      "inserted",
      "inserted",
      "inserted",
    ]);
    const energy = await db.nutrientIntakeDay.findMany({
      where: { userId: p.userId, source: "HEALTH_CONNECT", nutrient: "energy" },
      select: { amount: true },
    });
    expect(energy).toEqual([{ amount: 700 }]);
    // The meals are all kept as entries, each under its app.
    expect(
      (
        await db.mealEntry.findMany({
          where: { userId: p.userId },
          select: { sourceApp: true },
          orderBy: { sourceApp: "asc" },
        })
      ).map((m) => m.sourceApp),
    ).toEqual(["com.mirror", "com.tracker", "com.tracker"]);
  });

  it("shows a synced day's meals as that day's totals on the nutrients read", async () => {
    const p = await pairDevice();
    const db = getPrismaClient();
    await db.user.update({
      where: { id: p.userId },
      data: { modulePreferencesJson: { nutrients: true } },
    });
    // Midday in Europe/Berlin, so both meals sit on one local day.
    const noon = new Date(Date.now() - DAY);
    noon.setUTCHours(11, 0, 0, 0);
    const at = (m: number) =>
      new Date(noon.getTime() + m * 60_000).toISOString();
    const meal = (n: number, m: number, kcal: number, protein: number) => ({
      id: uuid(60 + n),
      type: "NutritionRecord",
      package: "com.tracker",
      start: at(m),
      end: at(m),
      fields: { energy: kcal * 1000, protein },
    });
    const res = await send(p, {
      phase: "backfill",
      records: [meal(1, 0, 450, 20), meal(2, 90, 300, 15)],
    });
    expect(res.data.results.map((r) => r.status)).toEqual([
      "inserted",
      "inserted",
    ]);

    const user = await db.user.findUniqueOrThrow({ where: { id: p.userId } });
    const read = await callRoute<{
      nutrients: Array<{
        nutrient: string;
        latestDay: string;
        latestAmount: number;
      }>;
      lastAttempt: unknown;
    }>(readNutrients, {
      method: "GET",
      route: "/api/nutrients",
      auth: await makeSession(user),
      query: { days: "30" },
    });
    expect(read.status).toBe(200);
    const day = userDayKey(noon, "Europe/Berlin");
    const byCode = new Map(read.data.nutrients.map((n) => [n.nutrient, n]));
    expect(byCode.get("energy")).toMatchObject({
      latestDay: day,
      latestAmount: 750,
    });
    expect(byCode.get("protein")).toMatchObject({
      latestDay: day,
      latestAmount: 35,
    });
  });

  it("requires an Idempotency-Key and replays a retry", async () => {
    const p = await pairDevice();
    const none = await callRoute(postBatch, {
      method: "POST",
      route: "/api/health-connect/batch",
      auth: p.auth,
      body: { phase: "live", records: [weight(4, 80_000)] },
    });
    expect(none.status).toBe(400);
    expect(none.meta?.errorCode).toBe(
      "health-connect.batch.idempotency_key_required",
    );
    const body = { phase: "live", records: [weight(5, 80_000)] };
    const first = await send(p, body, "replay-key-0001");
    const second = await send(p, body, "replay-key-0001");
    expect(second.headers.get("x-idempotent-replay")).toBe("true");
    expect(second.data).toEqual(first.data);
  });

  it("answers 429 with Retry-After once the account's bucket is spent", async () => {
    const p = await pairDevice();
    for (let i = 0; i < 60; i++) {
      await checkRateLimit(`health-connect:batch:${p.userId}`, 60, 60_000);
    }
    const res = await send(p, { phase: "live", records: [weight(6, 80_000)] });
    expect(res.status).toBe(429);
    expect(Number(res.headers.get("retry-after"))).toBeGreaterThanOrEqual(1);
  });

  it("refuses a batch over the caps before writing anything", async () => {
    const p = await pairDevice();
    const res = await send(p, {
      phase: "live",
      records: Array.from({ length: 300 }, (_, i) => weight(i + 10, 80_000)),
      deletes: Array.from({ length: 201 }, (_, i) => uuid(i + 1000)),
    });
    expect(res.status).toBe(422);
    expect(res.meta?.errorCode).toBe("health-connect.batch.too_large");
  });

  it("stamps the device for the stall rule on a live batch only", async () => {
    const p = await pairDevice();
    await send(p, { phase: "backfill", records: [weight(20, 80_000)] });
    let device = await getPrismaClient().device.findUniqueOrThrow({
      where: { id: p.deviceId },
    });
    expect(device.healthIngestAt).toBeNull();
    await send(p, { phase: "live", records: [weight(21, 80_500)] });
    device = await getPrismaClient().device.findUniqueOrThrow({
      where: { id: p.deviceId },
    });
    expect(device.healthIngestAt).not.toBeNull();
  });
});

describe("batch: an item with rows the server does not take", () => {
  const start = Date.parse("2026-12-10T08:00:00.000Z");
  const instant = (n: number) => new Date(start + n * 30_000).toISOString();
  /** One sample every half minute, from the `from`th on. */
  const series = (id: string, from: number, ...bpm: number[]) => ({
    id,
    type: "HeartRateRecord",
    start: instant(from),
    end: instant(from + bpm.length),
    samples: bpm.map((v, n) => ({ time: instant(from + n), bpm: v })),
  });
  const id = (n: number) => `0000000${n}-aaaa-4bbb-8ccc-00000000000${n}`;

  it("counts them beside the item's status, and says nothing when all landed", async () => {
    const p = await pairDevice();
    const prisma = getPrismaClient();
    await prisma.$executeRawUnsafe(
      `ALTER TABLE measurements ADD CONSTRAINT test_refused CHECK (value <> 77)`,
    );
    try {
      const res = await send(p, {
        phase: "live",
        records: [series(id(1), 0, 60, 77, 61, 77), series(id(2), 100, 62, 63)],
      });
      expect(res.status).toBe(200);
      expect(res.data.results).toEqual([
        {
          kind: "record",
          index: 0,
          status: "inserted",
          refusedRows: { count: 2, reason: "unwritable" },
        },
        { kind: "record", index: 1, status: "inserted" },
      ]);
    } finally {
      await prisma.$executeRawUnsafe(
        `ALTER TABLE measurements DROP CONSTRAINT test_refused`,
      );
    }
    expect(
      await prisma.measurement.count({
        where: { userId: p.userId, type: "PULSE" },
      }),
    ).toBe(4);
  });
});

describe("batch: hydration and menstruation", () => {
  const uuid = (n: number) =>
    `${n.toString(16).padStart(8, "0")}-dddd-4eee-8fff-${n.toString(16).padStart(12, "0")}`;
  const flow = (n: number, time: string, level: number) => ({
    id: uuid(n),
    type: "MenstruationFlowRecord",
    time,
    zoneOffsetSeconds: 3600,
    flow: level,
  });
  const period = (n: number, start: string, end: string) => ({
    id: uuid(n),
    type: "MenstruationPeriodRecord",
    start,
    end,
    startZoneOffsetSeconds: 3600,
    endZoneOffsetSeconds: 3600,
  });
  const water = (day: string, litres: number) => ({
    metric: "HYDRATION_VOLUME_TOTAL",
    day,
    value: litres,
  });
  const days = (userId: string) =>
    getPrismaClient().cycleDayLog.findMany({
      where: { userId, deletedAt: null },
      orderBy: { date: "asc" },
      select: { date: true, flow: true, source: true, externalId: true },
    });

  it("lists the new types in state", async () => {
    const p = await pairDevice();
    await getPrismaClient().user.update({
      where: { id: p.userId },
      data: { modulePreferencesJson: { nutrients: true } },
    });
    const state = await callRoute<{
      wantedTypes: string[];
      wantedAggregates: string[];
      types: Record<string, { newestAt: string | null }>;
    }>(readState, {
      method: "GET",
      route: "/api/health-connect/state",
      auth: p.auth,
    });
    expect(state.data.wantedTypes).toEqual(
      expect.arrayContaining([
        "MenstruationFlowRecord",
        "MenstruationPeriodRecord",
      ]),
    );
    expect(state.data.wantedAggregates).toContain("HYDRATION_VOLUME_TOTAL");
    expect(state.data.types.MenstruationFlowRecord).toEqual({ newestAt: null });
  });

  it("asks for meals, water and menstruation only while their module is on", async () => {
    const p = await pairDevice();
    const read = () =>
      callRoute<{ wantedTypes: string[]; wantedAggregates: string[] }>(
        readState,
        { method: "GET", route: "/api/health-connect/state", auth: p.auth },
      );
    // Nutrients is opt-in and the cycle module is off: the phone is not asked
    // for what the batch would answer `skipped`, so its first import does not
    // read those types and mark them done with nothing stored.
    gates.cycle = false;
    const off = await read();
    expect(off.data.wantedTypes).not.toContain("NutritionRecord");
    expect(off.data.wantedTypes).not.toContain("MenstruationFlowRecord");
    expect(off.data.wantedTypes).not.toContain("MenstruationPeriodRecord");
    expect(off.data.wantedTypes).toContain("WeightRecord");
    expect(off.data.wantedAggregates).not.toContain("HYDRATION_VOLUME_TOTAL");
    expect(off.data.wantedAggregates).toContain("STEPS_COUNT_TOTAL");

    gates.cycle = true;
    await getPrismaClient().user.update({
      where: { id: p.userId },
      data: { modulePreferencesJson: { nutrients: true } },
    });
    const on = await read();
    expect(on.data.wantedTypes).toEqual(
      expect.arrayContaining([
        "NutritionRecord",
        "MenstruationFlowRecord",
        "MenstruationPeriodRecord",
      ]),
    );
    expect(on.data.wantedAggregates).toContain("HYDRATION_VOLUME_TOTAL");
  });

  it("writes hydration as the day's Health Connect water total", async () => {
    const p = await pairDevice();
    const prisma = getPrismaClient();
    await prisma.user.update({
      where: { id: p.userId },
      data: { modulePreferencesJson: { nutrients: true } },
    });
    // Water entered by hand stays its own row and adds on top at read time.
    await prisma.nutrientIntakeDay.create({
      data: {
        userId: p.userId,
        day: "2026-11-29",
        nutrient: "water",
        amount: 250,
        unit: "ml",
        source: "MANUAL",
      },
    });
    const first = await send(p, {
      phase: "live",
      aggregates: [water("2026-11-29", 1.5), water("2026-11-30", 2)],
    });
    expect(first.data.results).toEqual([
      { kind: "aggregate", index: 0, status: "inserted" },
      { kind: "aggregate", index: 1, status: "inserted" },
    ]);
    const rows = () =>
      prisma.nutrientIntakeDay.findMany({
        where: { userId: p.userId, nutrient: "water" },
        orderBy: [{ day: "asc" }, { source: "asc" }],
        select: { day: true, source: true, amount: true, unit: true },
      });
    expect(await rows()).toEqual([
      { day: "2026-11-29", source: "HEALTH_CONNECT", amount: 1500, unit: "ml" },
      { day: "2026-11-29", source: "MANUAL", amount: 250, unit: "ml" },
      { day: "2026-11-30", source: "HEALTH_CONNECT", amount: 2000, unit: "ml" },
    ]);

    // The same totals again change nothing; a recount updates; a recount to
    // zero (the day's records deleted) removes the day's figure.
    const again = await send(p, {
      phase: "live",
      aggregates: [water("2026-11-29", 1.5), water("2026-11-30", 2)],
    });
    expect(again.data.results.map((r) => r.status)).toEqual([
      "unchanged",
      "unchanged",
    ]);
    const recount = await send(p, {
      phase: "live",
      aggregates: [water("2026-11-29", 1.75), water("2026-11-30", 0)],
    });
    expect(recount.data.results.map((r) => r.status)).toEqual([
      "updated",
      "updated",
    ]);
    expect(await rows()).toEqual([
      { day: "2026-11-29", source: "HEALTH_CONNECT", amount: 1750, unit: "ml" },
      { day: "2026-11-29", source: "MANUAL", amount: 250, unit: "ml" },
    ]);
    // A zero for a day that never had a figure changes nothing; two totals for
    // one day in a batch leave the last.
    const tail = await send(p, {
      phase: "live",
      aggregates: [
        water("2026-11-28", 0),
        water("2026-12-01", 1),
        water("2026-12-01", 0.5),
      ],
    });
    expect(tail.data.results.map((r) => r.status)).toEqual([
      "unchanged",
      "inserted",
      "inserted",
    ]);
    expect(
      (await rows()).filter(
        (r) => r.day !== "2026-11-29" && r.day !== "2026-11-30",
      ),
    ).toEqual([
      { day: "2026-12-01", source: "HEALTH_CONNECT", amount: 500, unit: "ml" },
    ]);
  });

  it("a hydration total recounted to 0 leaves the day without a Health Connect figure", async () => {
    const p = await pairDevice();
    const prisma = getPrismaClient();
    await prisma.user.update({
      where: { id: p.userId },
      data: { modulePreferencesJson: { nutrients: true } },
    });
    // Another whole-day source on the first day, none on the second.
    await prisma.nutrientIntakeDay.create({
      data: {
        userId: p.userId,
        day: "2026-11-29",
        nutrient: "water",
        amount: 800,
        unit: "ml",
        source: "APPLE_HEALTH",
      },
    });
    await send(p, {
      phase: "live",
      aggregates: [water("2026-11-29", 1.5), water("2026-11-30", 2)],
    });
    const fold = async () =>
      foldNutrientDays(
        await prisma.nutrientIntakeDay.findMany({
          where: { userId: p.userId, nutrient: "water" },
          select: { day: true, source: true, amount: true },
        }),
        (r) => r.day,
      );
    expect((await fold()).get("2026-11-29")?.total).toBe(1500);
    expect((await fold()).get("2026-11-30")?.total).toBe(2000);

    // Every hydration record of both days deleted on the phone.
    const zero = await send(p, {
      phase: "live",
      aggregates: [water("2026-11-29", 0), water("2026-11-30", 0)],
    });
    expect(zero.data.results.map((r) => r.status)).toEqual([
      "updated",
      "updated",
    ]);
    expect(
      await prisma.nutrientIntakeDay.count({
        where: { userId: p.userId, source: "HEALTH_CONNECT" },
      }),
    ).toBe(0);
    const after = await fold();
    // The other source's figure counts again; the day without one has none.
    expect(after.get("2026-11-29")).toMatchObject({
      total: 800,
      bySource: { APPLE_HEALTH: 800 },
    });
    expect(after.has("2026-11-30")).toBe(false);
  });

  it("skips hydration while the nutrients module is off", async () => {
    // The nutrients module is opt-in, so a new account has it off.
    const p = await pairDevice();
    const res = await send(p, {
      phase: "live",
      aggregates: [water("2026-11-29", 1.5)],
    });
    expect(res.data.results).toEqual([
      {
        kind: "aggregate",
        index: 0,
        status: "skipped",
        reason: "nutrients_module_off",
      },
    ]);
    expect(
      await getPrismaClient().nutrientIntakeDay.count({
        where: { userId: p.userId },
      }),
    ).toBe(0);
  });

  it("writes flow and period days, idempotent on re-send, removed on delete", async () => {
    const p = await pairDevice();
    const batch = {
      phase: "live",
      records: [
        period(2, "2026-11-20T07:00:00Z", "2026-11-23T20:00:00Z"),
        flow(1, "2026-11-21T08:00:00Z", 3),
      ],
    };
    const first = await send(p, batch);
    expect(first.data.results).toEqual([
      { kind: "record", index: 0, status: "inserted" },
      { kind: "record", index: 1, status: "inserted" },
    ]);
    expect(await days(p.userId)).toEqual([
      {
        date: "2026-11-20",
        flow: "LIGHT",
        source: "HEALTH_CONNECT",
        externalId: expect.stringMatching(new RegExp(`^hc:${uuid(2)}:\\d+$`)),
      },
      {
        date: "2026-11-21",
        flow: "HEAVY",
        source: "HEALTH_CONNECT",
        externalId: `hc:${uuid(1)}`,
      },
      {
        date: "2026-11-22",
        flow: "LIGHT",
        source: "HEALTH_CONNECT",
        externalId: expect.stringMatching(/^hc:/),
      },
      {
        date: "2026-11-23",
        flow: "LIGHT",
        source: "HEALTH_CONNECT",
        externalId: expect.stringMatching(/^hc:/),
      },
    ]);
    // The first bleeding day opened a cycle, as every cycle writer does.
    expect(
      await getPrismaClient().menstrualCycle.count({
        where: { userId: p.userId, deletedAt: null },
      }),
    ).toBe(1);

    const again = await send(p, batch);
    expect(again.data.results.map((r) => r.status)).toEqual([
      "unchanged",
      "unchanged",
    ]);
    expect(await days(p.userId)).toHaveLength(4);

    // The period shortened in Health Connect: its last day goes.
    await send(p, {
      phase: "live",
      records: [period(2, "2026-11-20T07:00:00Z", "2026-11-22T20:00:00Z")],
    });
    expect((await days(p.userId)).map((d) => d.date)).toEqual([
      "2026-11-20",
      "2026-11-21",
      "2026-11-22",
    ]);

    const del = await send(p, { phase: "live", deletes: [uuid(1), uuid(2)] });
    expect(del.data.results.map((r) => r.status)).toEqual([
      "deleted",
      "deleted",
    ]);
    expect(await days(p.userId)).toEqual([]);
  });

  it("never writes over a day logged by hand, and keeps the heavier flow", async () => {
    const p = await pairDevice();
    await getPrismaClient().cycleDayLog.create({
      data: { userId: p.userId, date: "2026-11-21", flow: "MEDIUM" },
    });
    const res = await send(p, {
      phase: "live",
      records: [
        flow(1, "2026-11-21T08:00:00Z", 3),
        flow(3, "2026-11-22T08:00:00Z", 3),
        flow(4, "2026-11-22T09:00:00Z", 1),
      ],
    });
    expect(res.data.results).toEqual([
      {
        kind: "record",
        index: 0,
        status: "skipped",
        reason: "day_logged_elsewhere",
      },
      { kind: "record", index: 1, status: "inserted" },
      {
        kind: "record",
        index: 2,
        status: "skipped",
        reason: "heavier_flow_same_day",
      },
    ]);
    expect(await days(p.userId)).toEqual([
      {
        date: "2026-11-21",
        flow: "MEDIUM",
        source: "MANUAL",
        externalId: null,
      },
      {
        date: "2026-11-22",
        flow: "HEAVY",
        source: "HEALTH_CONNECT",
        externalId: `hc:${uuid(3)}`,
      },
    ]);
  });

  // What `DELETE /api/cycle/day-logs/{id}` writes: the person's delete.
  const deleteInHealthLog = (userId: string, date: string) =>
    getPrismaClient().cycleDayLog.update({
      where: { userId_date: { userId, date } },
      data: { deletedAt: new Date(), syncVersion: { increment: 1 } },
    });

  it("keeps a day the person deleted deleted when its record is sent again", async () => {
    const p = await pairDevice();
    await send(p, {
      phase: "live",
      records: [period(2, "2026-11-20T07:00:00Z", "2026-11-22T20:00:00Z")],
    });
    await deleteInHealthLog(p.userId, "2026-11-21");

    // The period grows a day in Health Connect and is sent again whole; a
    // flow record on the deleted day does not bring it back either.
    const res = await send(p, {
      phase: "live",
      records: [
        period(2, "2026-11-20T07:00:00Z", "2026-11-23T20:00:00Z"),
        flow(1, "2026-11-21T08:00:00Z", 3),
      ],
    });
    expect(res.data.results).toEqual([
      { kind: "record", index: 0, status: "inserted" },
      {
        kind: "record",
        index: 1,
        status: "skipped",
        reason: "deleted_in_healthlog",
      },
    ]);
    expect((await days(p.userId)).map((d) => d.date)).toEqual([
      "2026-11-20",
      "2026-11-22",
      "2026-11-23",
    ]);
    const again = await send(p, {
      phase: "live",
      records: [period(2, "2026-11-20T07:00:00Z", "2026-11-23T20:00:00Z")],
    });
    expect(again.data.results.map((r) => r.status)).toEqual(["unchanged"]);
    expect((await days(p.userId)).map((d) => d.date)).not.toContain(
      "2026-11-21",
    );
  });

  it("brings back a day Health Connect deleted when the phone writes it again", async () => {
    const p = await pairDevice();
    await send(p, {
      phase: "live",
      records: [
        flow(1, "2026-11-21T08:00:00Z", 2),
        period(2, "2026-11-24T07:00:00Z", "2026-11-26T20:00:00Z"),
      ],
    });
    // Deleted on the phone: the flow record, and the period's last day.
    await send(p, { phase: "live", deletes: [uuid(1)] });
    await send(p, {
      phase: "live",
      records: [period(2, "2026-11-24T07:00:00Z", "2026-11-25T20:00:00Z")],
    });
    expect((await days(p.userId)).map((d) => d.date)).toEqual([
      "2026-11-24",
      "2026-11-25",
    ]);

    // Re-created on the phone: a new flow record on the same day, and the
    // period stretched back to its old end.
    const res = await send(p, {
      phase: "live",
      records: [
        flow(5, "2026-11-21T08:00:00Z", 1),
        period(2, "2026-11-24T07:00:00Z", "2026-11-26T20:00:00Z"),
      ],
    });
    expect(res.data.results.map((r) => r.status)).toEqual([
      "updated",
      "updated",
    ]);
    expect(await days(p.userId)).toEqual([
      {
        date: "2026-11-21",
        flow: "LIGHT",
        source: "HEALTH_CONNECT",
        externalId: `hc:${uuid(5)}`,
      },
      expect.objectContaining({ date: "2026-11-24" }),
      expect.objectContaining({ date: "2026-11-25" }),
      expect.objectContaining({ date: "2026-11-26", flow: "LIGHT" }),
    ]);
  });

  it("skips menstruation while the cycle module is off", async () => {
    const p = await pairDevice();
    gates.cycle = false;
    const res = await send(p, {
      phase: "live",
      records: [flow(1, "2026-11-21T08:00:00Z", 2)],
    });
    expect(res.data.results).toEqual([
      {
        kind: "record",
        index: 0,
        status: "skipped",
        reason: "cycle_module_off",
      },
    ]);
    expect(await days(p.userId)).toEqual([]);
  });
});

describe("origin: the app and device behind a record", () => {
  const uuid = (n: number) =>
    `${n.toString(16).padStart(8, "0")}-dddd-4bbb-8ccc-${n.toString(16).padStart(12, "0")}`;
  const t0 = Date.now() - 2 * DAY;
  const pulse = (n: number, extra: Record<string, unknown>) => ({
    id: uuid(n),
    type: "RestingHeartRateRecord",
    time: new Date(t0 + n * 60_000).toISOString(),
    fields: { beats_per_minute: 58 },
    ...extra,
  });
  const samsungWatch = {
    package: "com.sec.android.app.shealth",
    deviceType: 1,
    device: { manufacturer: "samsung", model: "SM-R960" },
  };

  it("announces that it takes a device, so an app may send one", async () => {
    const p = await pairDevice();
    const state = await callRoute<{ capabilities: string[] }>(readState, {
      method: "GET",
      route: "/api/health-connect/state",
      auth: p.auth,
    });
    expect(state.data.capabilities).toContain("record-origin");
  });

  it("stores package and device where Apple Health keeps its product type", async () => {
    const p = await pairDevice();
    const start = t0 - 3_600_000;
    const res = await send(p, {
      phase: "live",
      records: [
        pulse(1, samsungWatch),
        pulse(2, { package: "com.strava" }),
        pulse(3, {}),
        {
          id: uuid(4),
          type: "HeartRateRecord",
          start: new Date(start).toISOString(),
          end: new Date(start + 60_000).toISOString(),
          samples: [
            { time: new Date(start).toISOString(), bpm: 61 },
            { time: new Date(start + 30_000).toISOString(), bpm: 63 },
          ],
          ...samsungWatch,
        },
        {
          id: uuid(5),
          type: "ExerciseSessionRecord",
          start: new Date(start).toISOString(),
          end: new Date(start + 1_800_000).toISOString(),
          exerciseType: 56,
          ...samsungWatch,
        },
      ],
    });
    expect(res.status).toBe(200);
    expect(res.data.results.map((r) => r.status)).toEqual([
      "inserted",
      "inserted",
      "inserted",
      "inserted",
      "inserted",
    ]);
    const rows = await getPrismaClient().measurement.findMany({
      where: { userId: p.userId, source: "HEALTH_CONNECT" },
      select: {
        externalId: true,
        externalSourceVersion: true,
        deviceType: true,
      },
    });
    const origin = (id: string) =>
      rows.find((r) => r.externalId === id)!.externalSourceVersion;
    expect(origin(`hc:${uuid(1)}`)).toBe(
      "com.sec.android.app.shealth|samsung SM-R960",
    );
    expect(origin(`hc:${uuid(2)}`)).toBe("com.strava|");
    expect(origin(`hc:${uuid(3)}`)).toBeNull();
    const series = rows.filter((r) =>
      r.externalId!.startsWith(`hc:${uuid(4)}:`),
    );
    expect(series).toHaveLength(2);
    for (const r of series) {
      expect(r.externalSourceVersion).toBe(
        "com.sec.android.app.shealth|samsung SM-R960",
      );
      expect(r.deviceType).toBe("watch");
    }
    const workout = await getPrismaClient().workout.findFirstOrThrow({
      where: { userId: p.userId, externalId: `hc:${uuid(5)}` },
    });
    expect(workout.externalSourceVersion).toBe(
      "com.sec.android.app.shealth|samsung SM-R960",
    );
  });

  it("names a synced night's app and device on the sleep list and its stages", async () => {
    const p = await pairDevice();
    const db = getPrismaClient();
    // A night ending at 05:00 UTC yesterday (06:00 or 07:00 in Berlin).
    const wake = new Date(Date.now() - DAY);
    wake.setUTCHours(5, 0, 0, 0);
    const at = (h: number) => new Date(wake.getTime() - h * 3_600_000);
    const res = await send(p, {
      phase: "live",
      records: [
        {
          id: uuid(30),
          type: "SleepSessionRecord",
          start: at(7).toISOString(),
          end: wake.toISOString(),
          stages: [
            { start: at(7).toISOString(), end: at(4).toISOString(), stage: 4 },
            { start: at(4).toISOString(), end: at(2).toISOString(), stage: 5 },
            { start: at(2).toISOString(), end: wake.toISOString(), stage: 6 },
          ],
          ...samsungWatch,
        },
      ],
    });
    expect(res.data.results[0]).toMatchObject({ status: "inserted" });
    const origin = "com.sec.android.app.shealth|samsung SM-R960";
    const user = await db.user.findUniqueOrThrow({ where: { id: p.userId } });
    const session = await makeSession(user);
    const list = await callRoute<{
      measurements: Array<{
        dayKey?: string;
        externalSourceVersion?: string | null;
      }>;
    }>(listMeasurements, {
      method: "GET",
      route: "/api/measurements",
      auth: session,
      query: { type: "SLEEP_DURATION" },
    });
    expect(list.status).toBe(200);
    expect(list.data.measurements).toHaveLength(1);
    const night = list.data.measurements[0]!;
    expect(night.externalSourceVersion).toBe(origin);

    const stages = await callRoute<{
      measurements: Array<{ externalSourceVersion?: string | null }>;
    }>(listMeasurements, {
      method: "GET",
      route: "/api/measurements",
      auth: session,
      query: { type: "SLEEP_DURATION", dayKey: night.dayKey! },
    });
    expect(stages.status).toBe(200);
    expect(stages.data.measurements).toHaveLength(3);
    for (const stage of stages.data.measurements) {
      expect(stage.externalSourceVersion).toBe(origin);
    }
  });

  it("stores a synced session under the sport its Jetpack constant names", async () => {
    const p = await pairDevice();
    const start = t0 - 86_400_000;
    // Walking, pool swimming, running, hiking, and a number Jetpack does not
    // define.
    const codes = [79, 74, 56, 37, 999];
    const records = codes.map((exerciseType, i) => ({
      id: uuid(40 + i),
      type: "ExerciseSessionRecord",
      start: new Date(start + i * 3_600_000).toISOString(),
      end: new Date(start + i * 3_600_000 + 1_800_000).toISOString(),
      exerciseType,
    }));
    expect((await send(p, { phase: "backfill", records })).status).toBe(200);
    const stored = await getPrismaClient().workout.findMany({
      where: { userId: p.userId, source: "HEALTH_CONNECT" },
      orderBy: { startedAt: "asc" },
      select: { sportType: true, metadata: true },
    });
    expect(stored.map((w) => w.sportType)).toEqual([
      "walking",
      "swimming",
      "running",
      "hiking",
      "other",
    ]);
    expect(stored.map((w) => w.metadata)).toEqual(
      codes.map((healthConnectExerciseType) => ({
        healthConnectExerciseType,
        healthConnectExerciseTypeScheme: "androidx",
      })),
    );
  });

  it("gives a row stored without an origin its origin when the record comes again", async () => {
    const p = await pairDevice();
    const start = t0 - 7_200_000;
    const bare = [
      pulse(10, {}),
      {
        id: uuid(11),
        type: "ExerciseSessionRecord",
        start: new Date(start).toISOString(),
        end: new Date(start + 1_800_000).toISOString(),
        exerciseType: 56,
      },
    ];
    expect((await send(p, { phase: "backfill", records: bare })).status).toBe(
      200,
    );
    const before = await getPrismaClient().measurement.findFirstOrThrow({
      where: { userId: p.userId, externalId: `hc:${uuid(10)}` },
    });
    expect(before.externalSourceVersion).toBeNull();

    const again = await send(p, {
      phase: "backfill",
      records: bare.map((r) => ({ ...r, ...samsungWatch })),
    });
    // The reading did not change, so neither does its verdict or version.
    expect(again.data.results.map((r) => r.status)).toEqual([
      "unchanged",
      "unchanged",
    ]);
    const after = await getPrismaClient().measurement.findFirstOrThrow({
      where: { userId: p.userId, externalId: `hc:${uuid(10)}` },
    });
    expect(after.externalSourceVersion).toBe(
      "com.sec.android.app.shealth|samsung SM-R960",
    );
    expect(after.syncVersion).toBe(before.syncVersion);
    const workout = await getPrismaClient().workout.findFirstOrThrow({
      where: { userId: p.userId, externalId: `hc:${uuid(11)}` },
    });
    expect(workout.externalSourceVersion).toBe(
      "com.sec.android.app.shealth|samsung SM-R960",
    );

    // A later record from another app never rewrites a known origin.
    await send(p, {
      phase: "live",
      records: [pulse(10, { package: "com.strava" })],
    });
    const kept = await getPrismaClient().measurement.findFirstOrThrow({
      where: { userId: p.userId, externalId: `hc:${uuid(10)}` },
    });
    expect(kept.externalSourceVersion).toBe(
      "com.sec.android.app.shealth|samsung SM-R960",
    );
  });

  it("adds the device to a row an earlier app build stored with the app alone", async () => {
    const p = await pairDevice();
    const start = t0 - 10_800_000;
    const appOnly = { package: "com.sec.android.app.shealth" };
    const records = (origin: Record<string, unknown>) => [
      pulse(30, origin),
      {
        id: uuid(31),
        type: "ExerciseSessionRecord",
        start: new Date(start).toISOString(),
        end: new Date(start + 1_800_000).toISOString(),
        exerciseType: 56,
        ...origin,
      },
    ];
    await send(p, { phase: "backfill", records: records(appOnly) });
    const prisma = getPrismaClient();
    const row = () =>
      prisma.measurement.findFirstOrThrow({
        where: { userId: p.userId, externalId: `hc:${uuid(30)}` },
      });
    const workout = () =>
      prisma.workout.findFirstOrThrow({
        where: { userId: p.userId, externalId: `hc:${uuid(31)}` },
      });
    const before = await row();
    expect(before.externalSourceVersion).toBe("com.sec.android.app.shealth|");
    expect((await workout()).externalSourceVersion).toBe(
      "com.sec.android.app.shealth|",
    );

    const again = await send(p, {
      phase: "backfill",
      records: records(samsungWatch),
    });
    expect(again.data.results.map((r) => r.status)).toEqual([
      "unchanged",
      "unchanged",
    ]);
    const after = await row();
    expect(after.externalSourceVersion).toBe(
      "com.sec.android.app.shealth|samsung SM-R960",
    );
    expect(after.syncVersion).toBe(before.syncVersion);
    expect((await workout()).externalSourceVersion).toBe(
      "com.sec.android.app.shealth|samsung SM-R960",
    );

    // The older build sending the record once more takes nothing away.
    await send(p, { phase: "live", records: records(appOnly) });
    expect((await row()).externalSourceVersion).toBe(
      "com.sec.android.app.shealth|samsung SM-R960",
    );
    expect((await workout()).externalSourceVersion).toBe(
      "com.sec.android.app.shealth|samsung SM-R960",
    );
  });

  it("refuses a device with a field it does not know", async () => {
    const p = await pairDevice();
    const res = await send(p, {
      phase: "live",
      records: [pulse(20, { device: { model: "x", serial: "123" } })],
    });
    expect(res.data.results).toEqual([
      { kind: "record", index: 0, status: "rejected", reason: "malformed" },
    ]);
  });
});

describe("heart rate through the day", () => {
  const uuid = (n: number) =>
    `${n.toString(16).padStart(8, "0")}-eeee-4bbb-8ccc-${n.toString(16).padStart(12, "0")}`;
  // UTC-4 the year round, the offset the report came from.
  const ZONE = "America/Puerto_Rico";

  async function pairIn(zone: string) {
    const p = await pairDevice();
    await getPrismaClient().user.update({
      where: { id: p.userId },
      data: { timezone: zone },
    });
    return p;
  }

  it("draws a whole local day a watch filled every five seconds", async () => {
    const p = await pairIn(ZONE);
    const dateKey = userDayKey(new Date(Date.now() - 3 * DAY), ZONE);
    const dayStart = Date.parse(`${dateKey}T04:00:00.000Z`);
    // 288 five-minute records of 60 samples, as a watch app writes them.
    const records = Array.from({ length: 288 }, (_, r) => {
      const start = dayStart + r * 300_000;
      return {
        id: uuid(r + 1),
        type: "HeartRateRecord",
        package: "com.sec.android.app.shealth",
        deviceType: 1,
        device: { manufacturer: "samsung", model: "SM-R960" },
        start: new Date(start).toISOString(),
        end: new Date(start + 300_000).toISOString(),
        startZoneOffsetSeconds: -14_400,
        endZoneOffsetSeconds: -14_400,
        samples: Array.from({ length: 60 }, (_, s) => ({
          time: new Date(start + s * 5000).toISOString(),
          bpm: 60 + ((r + s) % 40),
        })),
      };
    });
    // Newest first, the order the first import reads in.
    const results = await sendAll(p, [...records].reverse());
    expect(results.filter((r) => r.status !== "inserted")).toEqual([]);
    expect(
      await getPrismaClient().measurement.count({
        where: { userId: p.userId, type: "PULSE", deletedAt: null },
      }),
    ).toBe(288 * 60);

    const day = await loadIntradayPulse(p.userId, ZONE, dateKey);
    expect(day.resolution).toBe("tenMin");
    expect(day.series).toHaveLength(144);
    expect(day.series[0]!.startMinute).toBe(0);
    expect(day.series.at(-1)!.startMinute).toBe(1430);
    expect(day.series.every((b) => b.count === 120)).toBe(true);
    // Nothing leaks into the days either side.
    const next = await loadIntradayPulse(
      p.userId,
      ZONE,
      userDayKey(new Date(dayStart + 30 * 3_600_000), ZONE),
    );
    expect(next.series).toHaveLength(0);
  });

  it("takes a series longer than a batch in parts under one record id", async () => {
    const p = await pairIn(ZONE);
    const start = Date.now() - 5 * DAY;
    const total = 12_000;
    const all = Array.from({ length: total }, (_, i) => ({
      time: new Date(start + i * 1000).toISOString(),
      bpm: 110 + (i % 50),
    }));
    const part = (from: number, to: number) => ({
      id: uuid(9000),
      type: "HeartRateRecord",
      package: "com.strava",
      start: new Date(start).toISOString(),
      end: new Date(start + total * 1000).toISOString(),
      samples: all.slice(from, to),
    });
    // Whole, the record is refused: no batch can carry it.
    const whole = await send(p, {
      phase: "backfill",
      records: [part(0, total)],
    });
    expect(whole.status).toBe(422);
    expect(whole.meta?.errorCode).toBe("health-connect.batch.too_large");

    for (const records of [
      [part(0, 5000)],
      [part(5000, 10_000)],
      // Two parts of the same record in one batch are fine too.
      [part(10_000, 11_000), part(11_000, total)],
    ]) {
      const res = await send(p, { phase: "backfill", records });
      expect(res.status).toBe(200);
      expect(res.data.results.every((r) => r.status === "inserted")).toBe(true);
    }
    const live = () =>
      getPrismaClient().measurement.count({
        where: {
          userId: p.userId,
          type: "PULSE",
          deletedAt: null,
          externalId: { startsWith: `hc:${uuid(9000)}:` },
        },
      });
    expect(await live()).toBe(total);

    // One delete by the record id removes every part.
    const gone = await send(p, { phase: "live", deletes: [uuid(9000)] });
    expect(gone.data.results).toEqual([
      { kind: "delete", index: 0, status: "deleted" },
    ]);
    expect(await live()).toBe(0);
  });
});

describe("batch: body water, bone mass, mindfulness and floors", () => {
  const uuid = (n: number) =>
    `${n.toString(16).padStart(8, "0")}-ffff-4bbb-8ccc-${n.toString(16).padStart(12, "0")}`;
  const t0 = Date.now() - 2 * DAY;
  const scale = {
    package: "com.withings.wiscale2",
    deviceType: 3,
    device: { manufacturer: "Withings", model: "Body+" },
  };

  it("lists them in state", async () => {
    const p = await pairDevice();
    const state = await callRoute<{
      wantedTypes: string[];
      wantedAggregates: string[];
      types: Record<string, { newestAt: string | null }>;
    }>(readState, {
      method: "GET",
      route: "/api/health-connect/state",
      auth: p.auth,
    });
    for (const type of [
      "BodyWaterMassRecord",
      "BoneMassRecord",
      "MindfulnessSessionRecord",
    ]) {
      expect(state.data.wantedTypes).toContain(type);
      expect(state.data.types[type]).toEqual({ newestAt: null });
    }
    expect(state.data.wantedAggregates).toContain("FLOORS_CLIMBED_TOTAL");
  });

  it("writes each onto the type that already exists for it", async () => {
    const p = await pairDevice();
    const sessionEnd = t0 + 3_600_000;
    const res = await send(p, {
      phase: "live",
      records: [
        {
          id: uuid(1),
          type: "BodyWaterMassRecord",
          time: new Date(t0).toISOString(),
          fields: { body_water_mass: 44_300 },
          ...scale,
        },
        {
          id: uuid(2),
          type: "BoneMassRecord",
          time: new Date(t0).toISOString(),
          fields: { mass: 3150 },
          ...scale,
        },
        {
          id: uuid(3),
          type: "MindfulnessSessionRecord",
          package: "com.calm.android",
          start: new Date(sessionEnd - 12 * 60_000).toISOString(),
          end: new Date(sessionEnd).toISOString(),
        },
        // A session that ends before it starts is no session.
        {
          id: uuid(4),
          type: "MindfulnessSessionRecord",
          start: new Date(sessionEnd).toISOString(),
          end: new Date(sessionEnd - 60_000).toISOString(),
        },
      ],
      aggregates: [
        {
          metric: "FLOORS_CLIMBED_TOTAL",
          day: "2026-11-27",
          value: 14,
          computedAt: new Date().toISOString(),
        },
      ],
    });
    expect(res.status).toBe(200);
    expect(res.data.results).toEqual([
      { kind: "record", index: 0, status: "inserted" },
      { kind: "record", index: 1, status: "inserted" },
      { kind: "record", index: 2, status: "inserted" },
      { kind: "record", index: 3, status: "skipped", reason: "malformed" },
      { kind: "aggregate", index: 0, status: "inserted" },
    ]);
    const rows = await getPrismaClient().measurement.findMany({
      where: { userId: p.userId, source: "HEALTH_CONNECT" },
      select: {
        type: true,
        value: true,
        unit: true,
        externalId: true,
        measuredAt: true,
        externalSourceVersion: true,
      },
    });
    const of = (type: string) => rows.find((r) => r.type === type)!;
    expect(of("TOTAL_BODY_WATER")).toMatchObject({
      value: 44.3,
      unit: "kg",
      externalId: `hc:${uuid(1)}`,
      externalSourceVersion: "com.withings.wiscale2|Withings Body+",
    });
    expect(of("BONE_MASS")).toMatchObject({ value: 3.15, unit: "kg" });
    expect(of("MINDFUL_MINUTES")).toMatchObject({
      value: 12,
      unit: "minutes",
      externalId: `hc:${uuid(3)}`,
      measuredAt: new Date(sessionEnd),
      externalSourceVersion: "com.calm.android|",
    });
    expect(of("FLIGHTS_CLIMBED")).toMatchObject({
      value: 14,
      externalId: "stats:HKQuantityTypeIdentifierFlightsClimbed:2026-11-27",
      externalSourceVersion: null,
    });

    // Sent again nothing changes; a recount overwrites the day total.
    const again = await send(p, {
      phase: "live",
      records: [
        {
          id: uuid(3),
          type: "MindfulnessSessionRecord",
          start: new Date(sessionEnd - 12 * 60_000).toISOString(),
          end: new Date(sessionEnd).toISOString(),
        },
      ],
      aggregates: [
        {
          metric: "FLOORS_CLIMBED_TOTAL",
          day: "2026-11-27",
          value: 17,
          computedAt: new Date().toISOString(),
        },
      ],
    });
    expect(again.data.results.map((r) => r.status)).toEqual([
      "unchanged",
      "updated",
    ]);

    const gone = await send(p, { phase: "live", deletes: [uuid(3)] });
    expect(gone.data.results[0]!.status).toBe("deleted");
    expect(
      await getPrismaClient().measurement.count({
        where: { userId: p.userId, type: "MINDFUL_MINUTES", deletedAt: null },
      }),
    ).toBe(0);
  });
});

describe("batch: skin temperature, height, resting energy and wheelchair pushes", () => {
  const uuid = (n: number) =>
    `${n.toString(16).padStart(8, "0")}-abab-4cdc-8efe-${n.toString(16).padStart(12, "0")}`;
  const t0 = Date.now() - 2 * DAY;

  it("lists them in state", async () => {
    const p = await pairDevice();
    const state = await callRoute<{
      wantedTypes: string[];
      wantedAggregates: string[];
      types: Record<string, { newestAt: string | null }>;
    }>(readState, {
      method: "GET",
      route: "/api/health-connect/state",
      auth: p.auth,
    });
    expect(state.data.wantedTypes).toEqual(
      expect.arrayContaining(["SkinTemperatureRecord", "HeightRecord"]),
    );
    expect(state.data.types.SkinTemperatureRecord).toEqual({ newestAt: null });
    expect(state.data.types.HeightRecord).toEqual({ newestAt: null });
    expect(state.data.wantedAggregates).toEqual(
      expect.arrayContaining([
        "BASAL_CALORIES_TOTAL",
        "WHEELCHAIR_PUSHES_COUNT_TOTAL",
      ]),
    );
  });

  it("writes each onto its type, and the night's deviation goes on delete", async () => {
    const p = await pairDevice();
    const prisma = getPrismaClient();
    const nightEnd = t0 + 7 * 3_600_000;
    const res = await send(p, {
      phase: "live",
      records: [
        {
          id: uuid(1),
          type: "SkinTemperatureRecord",
          package: "com.ouraring.oura",
          deviceType: 4,
          start: new Date(t0).toISOString(),
          end: new Date(nightEnd).toISOString(),
          deltas: [
            { time: new Date(t0 + 3_600_000).toISOString(), delta: 0.2 },
            { time: new Date(t0 + 2 * 3_600_000).toISOString(), delta: 0.4 },
            { time: new Date(t0 + 3 * 3_600_000).toISOString(), delta: -0.3 },
          ],
        },
        // A night without deltas holds no value.
        {
          id: uuid(2),
          type: "SkinTemperatureRecord",
          start: new Date(t0).toISOString(),
          end: new Date(nightEnd).toISOString(),
          deltas: [],
        },
      ],
      aggregates: [
        {
          metric: "BASAL_CALORIES_TOTAL",
          day: "2026-11-27",
          value: 1_612_400,
          computedAt: new Date().toISOString(),
        },
        {
          metric: "WHEELCHAIR_PUSHES_COUNT_TOTAL",
          day: "2026-11-27",
          value: 2140,
          computedAt: new Date().toISOString(),
        },
      ],
    });
    expect(res.status).toBe(200);
    expect(res.data.results).toEqual([
      { kind: "record", index: 0, status: "inserted" },
      { kind: "record", index: 1, status: "skipped", reason: "no_value" },
      { kind: "aggregate", index: 0, status: "inserted" },
      { kind: "aggregate", index: 1, status: "inserted" },
    ]);
    const rows = await prisma.measurement.findMany({
      where: { userId: p.userId, source: "HEALTH_CONNECT", deletedAt: null },
      select: {
        type: true,
        value: true,
        unit: true,
        externalId: true,
        measuredAt: true,
        deviceType: true,
      },
    });
    const of = (type: string) => rows.find((r) => r.type === type)!;
    expect(of("BODY_TEMPERATURE_DEVIATION")).toMatchObject({
      value: 0.1,
      unit: "celsius",
      externalId: `hc:${uuid(1)}`,
      measuredAt: new Date(nightEnd),
      deviceType: "ring",
    });
    expect(of("BASAL_ENERGY_BURNED")).toMatchObject({
      value: 1612.4,
      unit: "kcal",
      externalId: "stats:HKQuantityTypeIdentifierBasalEnergyBurned:2026-11-27",
    });
    expect(of("WHEELCHAIR_PUSHES")).toMatchObject({
      value: 2140,
      unit: "count",
      externalId: "stats:HKQuantityTypeIdentifierPushCount:2026-11-27",
    });

    const gone = await send(p, { phase: "live", deletes: [uuid(1)] });
    expect(gone.data.results[0]!.status).toBe("deleted");
    expect(
      await prisma.measurement.count({
        where: {
          userId: p.userId,
          type: "BODY_TEMPERATURE_DEVIATION",
          deletedAt: null,
        },
      }),
    ).toBe(0);
  });

  it("fills an empty profile height and never overwrites one", async () => {
    const p = await pairDevice();
    const prisma = getPrismaClient();
    const height = (n: number, at: number, metres: number) => ({
      id: uuid(n),
      type: "HeightRecord",
      time: new Date(at).toISOString(),
      height: metres,
    });
    const first = await send(p, {
      phase: "backfill",
      records: [height(10, t0 - DAY, 1.79), height(11, t0, 1.8)],
    });
    expect(first.data.results).toEqual([
      {
        kind: "record",
        index: 0,
        status: "skipped",
        reason: "profile_height_set",
      },
      { kind: "record", index: 1, status: "inserted" },
    ]);
    expect(
      (await prisma.user.findUniqueOrThrow({ where: { id: p.userId } }))
        .heightCm,
    ).toBe(180);

    await prisma.user.update({
      where: { id: p.userId },
      data: { heightCm: 176 },
    });
    const later = await send(p, {
      phase: "live",
      records: [height(12, t0 + DAY, 1.81), height(13, t0 + DAY, 0.2)],
    });
    expect(later.data.results).toEqual([
      {
        kind: "record",
        index: 0,
        status: "skipped",
        reason: "profile_height_set",
      },
      { kind: "record", index: 1, status: "skipped", reason: "out_of_range" },
    ]);
    expect(
      (await prisma.user.findUniqueOrThrow({ where: { id: p.userId } }))
        .heightCm,
    ).toBe(176);
  });
});

describe("batch: cycle details", () => {
  const uuid = (n: number) =>
    `${n.toString(16).padStart(8, "0")}-cdcd-4aba-8bcb-${n.toString(16).padStart(12, "0")}`;
  const at = (day: string) => `${day}T07:30:00.000Z`;
  const detail = (
    n: number,
    type: string,
    day: string,
    extra: Record<string, unknown> = {},
  ) => ({
    id: uuid(n),
    type,
    time: at(day),
    zoneOffsetSeconds: 3600,
    ...extra,
  });
  const day = (userId: string, date: string) =>
    getPrismaClient().cycleDayLog.findUnique({
      where: { userId_date: { userId, date } },
      select: {
        flow: true,
        intermenstrualBleeding: true,
        basalBodyTempC: true,
        ovulationTest: true,
        cervicalMucus: true,
        sexualActivity: true,
        protectedSex: true,
        sensitiveEncrypted: true,
        externalId: true,
        source: true,
        deletedAt: true,
      },
    });

  it("asks for them only while the cycle module is on", async () => {
    const p = await pairDevice();
    const read = () =>
      callRoute<{ wantedTypes: string[] }>(readState, {
        method: "GET",
        route: "/api/health-connect/state",
        auth: p.auth,
      });
    const types = [
      "IntermenstrualBleedingRecord",
      "BasalBodyTemperatureRecord",
      "OvulationTestRecord",
      "CervicalMucusRecord",
      "SexualActivityRecord",
    ];
    gates.cycle = false;
    const off = await read();
    for (const type of types) expect(off.data.wantedTypes).not.toContain(type);
    gates.cycle = true;
    const on = await read();
    expect(on.data.wantedTypes).toEqual(expect.arrayContaining(types));

    gates.cycle = false;
    const skipped = await send(p, {
      phase: "live",
      records: [detail(1, "IntermenstrualBleedingRecord", "2026-11-20")],
    });
    expect(skipped.data.results[0]).toMatchObject({
      status: "skipped",
      reason: "cycle_module_off",
    });
  });

  it("fills each field of the day, and a delete takes back its own field alone", async () => {
    const p = await pairDevice();
    await getPrismaClient().cycleProfile.create({
      data: { userId: p.userId, sensitiveCategoryEncryption: false },
    });
    const res = await send(p, {
      phase: "live",
      records: [
        {
          id: uuid(20),
          type: "MenstruationFlowRecord",
          time: at("2026-11-20"),
          zoneOffsetSeconds: 3600,
          flow: 2,
        },
        detail(21, "BasalBodyTemperatureRecord", "2026-11-20", {
          temperature: 36.42,
        }),
        detail(22, "OvulationTestRecord", "2026-11-20", { result: 1 }),
        detail(23, "CervicalMucusRecord", "2026-11-20", { appearance: 5 }),
        detail(24, "SexualActivityRecord", "2026-11-20", { protectionUsed: 2 }),
        detail(25, "IntermenstrualBleedingRecord", "2026-11-22"),
        // Unusual mucus has no counterpart.
        detail(26, "CervicalMucusRecord", "2026-11-23", { appearance: 6 }),
      ],
    });
    expect(res.status).toBe(200);
    expect(res.data.results.map((r) => r.status)).toEqual([
      "inserted",
      "updated",
      "updated",
      "updated",
      "updated",
      "inserted",
      "skipped",
    ]);
    expect(await day(p.userId, "2026-11-20")).toMatchObject({
      flow: "MEDIUM",
      basalBodyTempC: 36.42,
      ovulationTest: "POSITIVE_LH_SURGE",
      cervicalMucus: "EGG_WHITE",
      sexualActivity: true,
      protectedSex: false,
      externalId: `hc:${uuid(20)}`,
      source: "HEALTH_CONNECT",
    });
    expect(await day(p.userId, "2026-11-22")).toMatchObject({
      flow: null,
      intermenstrualBleeding: true,
      externalId: null,
    });
    expect(await day(p.userId, "2026-11-23")).toBeNull();

    // Sent again, nothing changes.
    const again = await send(p, {
      phase: "live",
      records: [
        detail(21, "BasalBodyTemperatureRecord", "2026-11-20", {
          temperature: 36.42,
        }),
      ],
    });
    expect(again.data.results[0]!.status).toBe("unchanged");

    // The temperature record goes: only the temperature goes with it.
    const gone = await send(p, { phase: "live", deletes: [uuid(21)] });
    expect(gone.data.results[0]!.status).toBe("deleted");
    expect(await day(p.userId, "2026-11-20")).toMatchObject({
      flow: "MEDIUM",
      basalBodyTempC: null,
      ovulationTest: "POSITIVE_LH_SURGE",
      cervicalMucus: "EGG_WHITE",
      sexualActivity: true,
      deletedAt: null,
    });

    // The flow record goes: the day keeps its details and loses the flow.
    await send(p, { phase: "live", deletes: [uuid(20)] });
    expect(await day(p.userId, "2026-11-20")).toMatchObject({
      flow: null,
      ovulationTest: "POSITIVE_LH_SURGE",
      externalId: null,
      deletedAt: null,
    });

    // The only record behind a day goes: the day goes.
    await send(p, { phase: "live", deletes: [uuid(25)] });
    expect((await day(p.userId, "2026-11-22"))?.deletedAt).not.toBeNull();
  });

  it("names no sealed field in the day's plaintext, and still takes it back", async () => {
    const p = await pairDevice();
    const prisma = getPrismaClient();
    // Encryption is on by default, so the day keeps the activity sealed.
    await send(p, {
      phase: "live",
      records: [
        detail(40, "SexualActivityRecord", "2026-11-20", { protectionUsed: 1 }),
      ],
    });
    const where = { userId_date: { userId: p.userId, date: "2026-11-20" } };
    const stored = await prisma.cycleDayLog.findUniqueOrThrow({ where });
    expect(stored.sensitiveEncrypted).not.toBeNull();
    expect(stored.sexualActivity).toBe(false);
    expect(stored.hcRecordRefs).toEqual([
      expect.stringMatching(new RegExp(`^[0-9a-f]{16}:${uuid(40)}$`)),
    ]);

    // A day an earlier nightly build marked by name loses that mark too.
    await prisma.cycleDayLog.update({
      where,
      data: { hcRecordRefs: [`sexualActivity:${uuid(40)}`] },
    });
    await send(p, {
      phase: "live",
      records: [
        detail(41, "SexualActivityRecord", "2026-11-20", { protectionUsed: 1 }),
      ],
    });
    const again = await prisma.cycleDayLog.findUniqueOrThrow({ where });
    expect(again.hcRecordRefs.join()).toMatch(/^[0-9a-f]{16}:/);

    await send(p, { phase: "live", deletes: [uuid(41)] });
    const gone = await prisma.cycleDayLog.findUniqueOrThrow({ where });
    expect(gone.deletedAt).not.toBeNull();
    expect(gone.hcRecordRefs).toEqual([]);
  });

  it("still takes a field back after a recovery into another account", async () => {
    const p = await pairDevice();
    const prisma = getPrismaClient();
    await send(p, {
      phase: "live",
      records: [
        detail(50, "SexualActivityRecord", "2026-11-20", { protectionUsed: 1 }),
        detail(51, "BasalBodyTemperatureRecord", "2026-11-21", {
          temperature: 36.5,
        }),
        detail(52, "BasalBodyTemperatureRecord", "2026-11-22", {
          temperature: 36.6,
        }),
      ],
    });
    const section = await buildCycleBackupSection(prisma, p.userId, {
      purpose: "disaster-recovery",
    });
    await prisma.user.delete({ where: { id: p.userId } });
    const q = await pairDevice("install-after-recovery-001");
    expect(q.userId).not.toBe(p.userId);
    const payload = parseBackupPayload(
      JSON.parse(
        JSON.stringify({
          schemaVersion: "1",
          exportedAt: new Date().toISOString(),
          userId: q.userId,
          ...section,
        }),
      ),
    );
    await prisma.$transaction((tx) =>
      restoreCycleData(tx, q.userId, payload, []),
    );
    // Only the marks are the subject: whether a restored day keeps its source
    // is the restore's own case.
    await prisma.cycleDayLog.updateMany({
      where: { userId: q.userId },
      data: { source: "HEALTH_CONNECT" },
    });
    expect(await day(q.userId, "2026-11-21")).toMatchObject({
      basalBodyTempC: 36.5,
      deletedAt: null,
    });

    // Deleted on the phone: the restored days go with their only field.
    const gone = await send(q, {
      phase: "live",
      deletes: [uuid(50), uuid(51)],
    });
    expect(gone.data.results.map((r) => r.status)).toEqual([
      "deleted",
      "deleted",
    ]);
    for (const date of ["2026-11-20", "2026-11-21"]) {
      expect((await day(q.userId, date))?.deletedAt).not.toBeNull();
    }

    // Another record for a restored field takes the old one's place.
    await send(q, {
      phase: "live",
      records: [
        detail(53, "BasalBodyTemperatureRecord", "2026-11-22", {
          temperature: 36.7,
        }),
      ],
    });
    const refs = await prisma.cycleDayLog.findFirstOrThrow({
      where: { userId: q.userId, date: "2026-11-22" },
      select: { hcRecordRefs: true },
    });
    expect(refs.hcRecordRefs).toEqual([
      expect.stringMatching(new RegExp(`^[0-9a-f]{16}:${uuid(53)}$`)),
    ]);
  });

  it("moves a field with its record and never writes over a day logged by hand", async () => {
    const p = await pairDevice();
    const prisma = getPrismaClient();
    await prisma.cycleDayLog.create({
      data: { userId: p.userId, date: "2026-11-10", flow: "LIGHT" },
    });
    const first = await send(p, {
      phase: "live",
      records: [
        detail(30, "OvulationTestRecord", "2026-11-12", { result: 2 }),
        detail(31, "OvulationTestRecord", "2026-11-10", { result: 1 }),
      ],
    });
    expect(first.data.results.map((r) => r.reason ?? r.status)).toEqual([
      "inserted",
      "day_logged_elsewhere",
    ]);
    expect(await day(p.userId, "2026-11-12")).toMatchObject({
      ovulationTest: "ESTROGEN_SURGE",
    });
    // The record is edited to the next day: its result moves with it.
    await send(p, {
      phase: "live",
      records: [detail(30, "OvulationTestRecord", "2026-11-13", { result: 2 })],
    });
    expect((await day(p.userId, "2026-11-12"))?.deletedAt).not.toBeNull();
    expect(await day(p.userId, "2026-11-13")).toMatchObject({
      ovulationTest: "ESTROGEN_SURGE",
      deletedAt: null,
    });
    expect(await day(p.userId, "2026-11-10")).toMatchObject({
      flow: "LIGHT",
      ovulationTest: null,
      source: "MANUAL",
    });
  });
});

describe("batch: record detail (recording method, titles, notes, nutrients)", () => {
  const uuid = (n: number) =>
    `${n.toString(16).padStart(8, "0")}-efef-4aaa-8ddd-${n.toString(16).padStart(12, "0")}`;
  const t0 = Date.now() - 3 * DAY;

  it("announces that records may carry how they came about and their text", async () => {
    const p = await pairDevice();
    const state = await callRoute<{ capabilities: string[] }>(readState, {
      method: "GET",
      route: "/api/health-connect/state",
      auth: p.auth,
    });
    expect(state.data.capabilities).toEqual(
      expect.arrayContaining(["record-origin", "record-detail"]),
    );
  });

  it("stores how a reading came about and shows it in the list", async () => {
    const p = await pairDevice();
    const prisma = getPrismaClient();
    const weight = (n: number, method?: number) => ({
      id: uuid(n),
      type: "WeightRecord",
      time: new Date(t0 + n * 60_000).toISOString(),
      fields: { weight: 80_100 + n },
      ...(method === undefined ? {} : { recordingMethod: method }),
    });
    const res = await send(p, {
      phase: "live",
      records: [weight(1, 3), weight(2, 2), weight(3, 0), weight(4)],
    });
    expect(res.data.results.map((r) => r.status)).toEqual([
      "inserted",
      "inserted",
      "inserted",
      "inserted",
    ]);
    const methods = async () =>
      (
        await prisma.measurement.findMany({
          where: { userId: p.userId, type: "WEIGHT" },
          orderBy: { measuredAt: "asc" },
          select: { recordingMethod: true },
        })
      ).map((r) => r.recordingMethod);
    expect(await methods()).toEqual(["MANUAL", "AUTOMATIC", null, null]);

    // A row stored before the app said learns it when its record comes again.
    const again = await send(p, {
      phase: "live",
      records: [weight(4, 1)],
    });
    expect(again.data.results[0]!.status).toBe("unchanged");
    expect((await methods())[3]).toBe("ACTIVE");

    const session = await makeSession(
      await prisma.user.findUniqueOrThrow({ where: { id: p.userId } }),
    );
    const list = await callRoute<{
      measurements: Array<{ recordingMethod?: string | null }>;
    }>(listMeasurements, {
      method: "GET",
      route: "/api/measurements",
      auth: session,
      query: { type: "WEIGHT" },
    });
    expect(list.status).toBe(200);
    expect(list.data.measurements.map((m) => m.recordingMethod).sort()).toEqual(
      ["ACTIVE", "AUTOMATIC", "MANUAL", null].sort(),
    );
  });

  it("leaves out a Strava workout while Strava is connected here, not its readings", async () => {
    const p = await pairDevice();
    await getPrismaClient().user.update({
      where: { id: p.userId },
      data: { stravaAccessTokenEncrypted: "sealed" },
    });
    const run = {
      type: "ExerciseSessionRecord",
      start: new Date(t0).toISOString(),
      end: new Date(t0 + 1_800_000).toISOString(),
      exerciseType: 56,
    };
    const sent = await send(p, {
      phase: "live",
      records: [
        { ...run, id: uuid(21), package: "com.strava" },
        {
          id: uuid(22),
          type: "WeightRecord",
          time: new Date(t0).toISOString(),
          package: "com.strava",
          fields: { weight: 80_000 },
        },
      ],
    });
    expect(sent.data.results).toEqual([
      {
        kind: "record",
        index: 0,
        status: "skipped",
        reason: "skipped_package",
      },
      { kind: "record", index: 1, status: "inserted" },
    ]);
  });

  it("keeps a session's title and note, sealed, and never over the person's own note", async () => {
    const p = await pairDevice();
    const prisma = getPrismaClient();
    const end = t0 + 3_600_000;
    const mindful = (n: number, notes?: string) => ({
      id: uuid(n),
      type: "MindfulnessSessionRecord",
      start: new Date(end + n * 3_600_000 - 10 * 60_000).toISOString(),
      end: new Date(end + n * 3_600_000).toISOString(),
      ...(notes === undefined ? {} : { title: "Body scan", notes }),
    });
    const run = (title: string | null, notes?: string) => ({
      id: uuid(11),
      type: "ExerciseSessionRecord",
      start: new Date(t0).toISOString(),
      end: new Date(t0 + 1_800_000).toISOString(),
      exerciseType: 56,
      title,
      ...(notes === undefined ? {} : { notes }),
    });
    const first = await send(p, {
      phase: "live",
      records: [
        mindful(10, "Calm"),
        run("Morning run", "Easy pace"),
        mindful(12),
      ],
    });
    expect(first.data.results.map((r) => r.status)).toEqual([
      "inserted",
      "inserted",
      "inserted",
    ]);
    const note = async (n: number) => {
      const row = await prisma.measurement.findFirstOrThrow({
        where: { userId: p.userId, externalId: `hc:${uuid(n)}` },
        select: { notes: true, notesEncrypted: true },
      });
      expect(row.notes).toBeNull();
      return readNote(row.notesEncrypted, null);
    };
    expect(await note(10)).toBe("Body scan\nCalm");
    expect(await note(12)).toBeNull();
    const workout = await prisma.workout.findFirstOrThrow({
      where: { userId: p.userId },
    });
    expect(Buffer.from(workout.titleEncrypted!).toString("utf8")).not.toContain(
      "Morning",
    );
    expect(readNote(workout.titleEncrypted, null)).toBe("Morning run");
    expect(readNote(workout.notesEncrypted, null)).toBe("Easy pace");

    // The person writes their own note on the first session in HealthLog.
    await prisma.measurement.updateMany({
      where: { userId: p.userId, externalId: `hc:${uuid(10)}` },
      data: { notesEncrypted: encryptNote("my own words") },
    });
    // The same text again changes nothing; a changed text never replaces a
    // note, it only fills a row that has none.
    const again = await send(p, {
      phase: "live",
      records: [
        mindful(10, "Calmer"),
        run("Morning run", "Easy pace"),
        mindful(12, "x".repeat(300)),
      ],
    });
    expect(again.data.results.map((r) => r.status)).toEqual([
      "unchanged",
      "unchanged",
      "updated",
    ]);
    expect(await note(10)).toBe("my own words");
    // Cut to what the entry form allows, so the row stays editable.
    expect((await note(12))!.length).toBe(MEASUREMENT_NOTES_MAX_LENGTH);

    // A workout's text is the app's alone: a changed title is taken.
    const changed = await send(p, {
      phase: "live",
      records: [run("t".repeat(400))],
    });
    expect(changed.data.results[0]!.status).toBe("updated");
    const after = await prisma.workout.findFirstOrThrow({
      where: { userId: p.userId },
    });
    expect(readNote(after.titleEncrypted, null)).toBe("t".repeat(400));
    // The note the app did not send this time stays.
    expect(readNote(after.notesEncrypted, null)).toBe("Easy pace");
    const detail = await readWorkoutDetail({
      userId: p.userId,
      id: after.id,
      compact: true,
      ai: { available: false } as never,
    });
    expect(detail).toMatchObject({
      title: "t".repeat(400),
      notes: "Easy pace",
    });
  });

  it("keeps a workout's text through a re-send and never brings a deleted one back", async () => {
    const p = await pairDevice();
    const prisma = getPrismaClient();
    const run = {
      id: uuid(30),
      type: "ExerciseSessionRecord",
      start: new Date(t0).toISOString(),
      end: new Date(t0 + 1_800_000).toISOString(),
      exerciseType: 56,
      title: "Hill repeats",
      notes: "Legs heavy",
    };
    expect(
      (await send(p, { phase: "live", records: [run] })).data.results[0]!
        .status,
    ).toBe("inserted");
    const stored = await prisma.workout.findFirstOrThrow({
      where: { userId: p.userId },
    });
    // The person deletes it in HealthLog; the delete leaves a tombstone.
    await prisma.$transaction(async (tx) => {
      await rememberDeletedWorkout(tx, p.userId, stored);
      await tx.workout.delete({ where: { id: stored.id } });
    });
    const again = await send(p, {
      phase: "live",
      records: [{ ...run, title: "Hill repeats, renamed" }],
    });
    expect(again.data.results[0]).toMatchObject({
      status: "skipped",
      reason: WORKOUT_DELETED_IN_HEALTHLOG_REASON,
    });
    expect(await prisma.workout.count({ where: { userId: p.userId } })).toBe(0);
  });

  it("takes every nutrient a Health Connect meal can carry", async () => {
    const p = await pairDevice();
    const prisma = getPrismaClient();
    await prisma.user.update({
      where: { id: p.userId },
      data: { modulePreferencesJson: { nutrients: true } },
    });
    const res = await send(p, {
      phase: "live",
      records: [
        {
          id: uuid(20),
          type: "NutritionRecord",
          start: new Date(t0).toISOString(),
          end: new Date(t0 + 600_000).toISOString(),
          name: "Fries",
          fields: {
            energy: 420_000,
            energy_from_fat: 190_000,
            total_fat: 21,
            trans_fat: 0.4,
            unsaturated_fat: 15.2,
            chloride: 0.9,
            folic_acid: 0.00004,
            folate: 0.00003,
          },
        },
      ],
    });
    expect(res.data.results[0]!.status).toBe("inserted");
    const meal = await prisma.mealEntry.findFirstOrThrow({
      where: { userId: p.userId },
    });
    expect(meal.nutrients).toMatchObject({
      energy: 420,
      energy_from_fat: 190,
      fat: 21,
      trans_fat: 0.4,
      unsaturated_fat: 15.2,
      chloride: 900,
      folic_acid: 40,
      folate: 30,
    });
  });
});

describe("energy: the day totals the nutrients page balances", () => {
  const uuid = (n: number) =>
    `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;

  it("balances synced meals against synced active energy on the same days", async () => {
    const p = await pairDevice();
    const db = getPrismaClient();
    await db.user.update({
      where: { id: p.userId },
      data: {
        modulePreferencesJson: { nutrients: true },
        gender: "MALE",
        heightCm: 180,
        dateOfBirth: new Date("1986-03-01T00:00:00.000Z"),
      },
    });
    const tz = "Europe/Berlin";
    const days = [3, 2, 1].map((n) => {
      const noon = new Date(Date.now() - n * DAY);
      noon.setUTCHours(11, 0, 0, 0);
      return { noon, key: userDayKey(noon, tz) };
    });
    await db.measurement.create({
      data: {
        userId: p.userId,
        type: "WEIGHT",
        value: 80,
        unit: "kg",
        measuredAt: new Date(Date.now() - 10 * DAY),
        source: "MANUAL",
      },
    });
    // As the app sends them: meals as records, active energy as Health
    // Connect's day total, both in small calories.
    const res = await send(p, {
      phase: "backfill",
      records: days.map((d, i) => ({
        id: uuid(900 + i),
        type: "NutritionRecord",
        package: "com.tracker",
        start: d.noon.toISOString(),
        end: d.noon.toISOString(),
        fields: { energy: 2200 * 1000 },
      })),
      aggregates: days.map((d) => ({
        metric: "ACTIVE_CALORIES_TOTAL",
        day: d.key,
        value: 161 * 1000,
      })),
    });
    expect(res.status).toBe(200);
    expect(res.data.results.map((r) => r.status)).toEqual(
      Array(6).fill("inserted"),
    );

    const user = await db.user.findUniqueOrThrow({ where: { id: p.userId } });
    const read = await callRoute<
      import("@/lib/nutrients/energy-balance").EnergyBalance
    >(readEnergyBalance, {
      method: "GET",
      route: "/api/nutrients/energy-balance",
      auth: await makeSession(user),
      query: { days: "7" },
    });
    expect(read.status).toBe(200);
    const byDay = new Map(read.data.days.map((d) => [d.day, d]));
    for (const d of days) {
      expect(byDay.get(d.key)).toMatchObject({
        intakeKcal: 2200,
        activeKcal: 161,
      });
      expect(byDay.get(d.key)?.balanceKcal).not.toBeNull();
    }
    expect(read.data.summary.daysWithBalance).toBe(3);
  });
});

describe("hourly SpO2 before rawDenseFrom", () => {
  const TZ = "Europe/Berlin";
  const uuid = (n: number) =>
    `${n.toString(16).padStart(8, "0")}-5555-4bbb-8ccc-${n.toString(16).padStart(12, "0")}`;
  /** Local 03:00 of a Berlin day well past the window, as UTC and offset. */
  function pastHour(daysBack: number) {
    const dayKey = userDayKey(new Date(Date.now() - daysBack * DAY), TZ);
    const guess = Date.parse(`${dayKey}T03:00:00Z`);
    const offsetSeconds = tzOffsetMinutes(new Date(guess), TZ) * 60;
    return { dayKey, start: guess - offsetSeconds * 1000, offsetSeconds };
  }
  const reading = (n: number, at: number, offset: number, pct: number) => ({
    id: uuid(n),
    type: "OxygenSaturationRecord",
    time: new Date(at).toISOString(),
    zoneOffsetSeconds: offset,
    fields: { percentage: pct },
  });
  const SELECT = {
    type: true,
    source: true,
    unit: true,
    externalId: true,
    value: true,
    valueMin: true,
    valueMax: true,
    measuredAt: true,
  } as const;

  it("asks for it with the boundary the fold uses", async () => {
    const p = await pairDevice();
    const res = await callRoute<{
      wantedTypes: string[];
      wantedAggregates: string[];
      rawHeartRateFrom: string;
      rawDenseFrom: string;
      capabilities: string[];
    }>(readState, {
      method: "GET",
      route: "/api/health-connect/state",
      auth: p.auth,
    });
    expect(res.status).toBe(200);
    expect(res.data.wantedTypes).toContain("OxygenSaturationRecord");
    expect(res.data.wantedAggregates).toContain("OXYGEN_SATURATION_PCT");
    expect(res.data.rawDenseFrom).toBe(res.data.rawHeartRateFrom);
    expect(res.data.capabilities).toContain("gzip");
  });

  it("writes the row the nightly fold writes for the same readings", async () => {
    const db = getPrismaClient();
    const { dayKey, start, offsetSeconds } = pastHour(120);
    const values = [95, 96, 98];
    const times = [5, 20, 45].map((m) => start + m * 60_000);

    // An older app: raw readings, folded by the nightly pass.
    const raw = await pairDevice("install-raw-000000000001");
    const sent = await send(raw, {
      phase: "backfill",
      records: values.map((v, i) =>
        reading(i + 1, times[i]!, offsetSeconds, v),
      ),
    });
    expect(sent.data.results.every((r) => r.status === "inserted")).toBe(true);
    await runDenseIntradayRetention(db, { userId: raw.userId, log: () => {} });
    const folded = await db.measurement.findMany({
      where: { userId: raw.userId, type: "OXYGEN_SATURATION", deletedAt: null },
      select: SELECT,
    });

    // A current app: the hour as one aggregate.
    const agg = await pairDevice("install-agg-000000000002");
    const res = await send(agg, {
      phase: "backfill",
      aggregates: [
        {
          metric: "OXYGEN_SATURATION_PCT",
          hour: `${dayKey}T03`,
          zoneOffsetSeconds: offsetSeconds,
          avg: values.reduce((a, b) => a + b, 0) / values.length,
          min: Math.min(...values),
          max: Math.max(...values),
        },
      ],
    });
    expect(res.data.results).toEqual([
      { kind: "aggregate", index: 0, status: "inserted" },
    ]);
    const stored = await db.measurement.findMany({
      where: { userId: agg.userId, type: "OXYGEN_SATURATION", deletedAt: null },
      select: SELECT,
    });

    expect(folded).toHaveLength(1);
    expect(stored).toHaveLength(1);
    expect(folded[0]!.externalId).toBe(
      `stats:HKQuantityTypeIdentifierOxygenSaturation:${dayKey}T03`,
    );
    const { valueMin, valueMax, ...same } = stored[0]!;
    const { valueMin: foldMin, valueMax: foldMax, ...foldSame } = folded[0]!;
    expect(same).toEqual(foldSame);
    // The fold keeps the hour's extremes on the day rollup it takes from the
    // raw readings, not on the hourly row; the aggregate carries them.
    expect([foldMin, foldMax]).toEqual([null, null]);
    expect([valueMin, valueMax]).toEqual([95, 98]);

    // The aggregate's row is a folded hour: a late raw reading of it is
    // refused, and the aggregate re-sent overwrites as the heart-rate one.
    const late = await send(agg, {
      phase: "backfill",
      records: [reading(9, times[1]!, offsetSeconds, 90)],
    });
    expect(late.data.results[0]).toMatchObject({
      status: "skipped",
      reason: "folded_window",
    });
    const again = await send(agg, {
      phase: "backfill",
      aggregates: [
        {
          metric: "OXYGEN_SATURATION_PCT",
          hour: `${dayKey}T03`,
          zoneOffsetSeconds: offsetSeconds,
          avg: 97,
          min: 95,
          max: 99,
        },
      ],
    });
    expect(again.data.results[0]).toMatchObject({ status: "updated" });
    expect(
      await db.measurement.count({
        where: { userId: agg.userId, type: "OXYGEN_SATURATION" },
      }),
    ).toBe(1);
  });

  it("leaves an hour that already holds raw readings alone", async () => {
    const { dayKey, start, offsetSeconds } = pastHour(100);
    const p = await pairDevice();
    await send(p, {
      phase: "backfill",
      records: [reading(1, start + 10 * 60_000, offsetSeconds, 97)],
    });
    const res = await send(p, {
      phase: "backfill",
      aggregates: [
        {
          metric: "OXYGEN_SATURATION_PCT",
          hour: `${dayKey}T03`,
          zoneOffsetSeconds: offsetSeconds,
          avg: 96,
          min: 95,
          max: 97,
        },
        { metric: "OXYGEN_SATURATION_PCT", hour: `${dayKey}T04` },
      ],
    });
    expect(res.data.results).toEqual([
      {
        kind: "aggregate",
        index: 0,
        status: "skipped",
        reason: "hour_already_raw",
      },
      { kind: "aggregate", index: 1, status: "rejected", reason: "malformed" },
    ]);
  });
});

describe("batch: gzip bodies", () => {
  const MAX = 4 * 1024 * 1024;
  const t0 = Date.now() - 2 * DAY;
  const uuid = (n: number) =>
    `${n.toString(16).padStart(8, "0")}-6666-4bbb-8ccc-${n.toString(16).padStart(12, "0")}`;
  const batch = {
    phase: "live",
    records: Array.from({ length: 20 }, (_, i) => ({
      id: uuid(i + 1),
      type: "WeightRecord",
      time: new Date(t0 + i * 60_000).toISOString(),
      zoneOffsetSeconds: 3600,
      fields: { weight: 80_000 + i * 100 },
    })),
  };

  function sendBytes(
    p: Paired,
    bytes: Uint8Array,
    encoding = "gzip",
    key = `gzip-key-${++keySeq}-${Date.now()}`,
  ) {
    return callRoute<{ accepted: number; results: Result[] }>(postBatch, {
      method: "POST",
      route: "/api/health-connect/batch",
      auth: p.auth,
      headers: {
        "Idempotency-Key": key,
        "content-type": "application/json",
        "content-encoding": encoding,
      },
      bytes,
    });
  }

  it("answers a gzipped batch as the plain one, and replays its retry", async () => {
    const plain = await send(
      await pairDevice("install-plain-00000000001"),
      batch,
    );
    const p = await pairDevice("install-gzip-000000000002");
    const bytes = gzipSync(JSON.stringify(batch));
    const zipped = await sendBytes(p, bytes, "gzip", "gzip-retry-key-1");
    expect(zipped.status).toBe(200);
    expect(zipped.data).toEqual(plain.data);
    expect(
      await getPrismaClient().measurement.count({
        where: { userId: p.userId },
      }),
    ).toBe(20);

    const retry = await sendBytes(p, bytes, "gzip", "gzip-retry-key-1");
    expect(retry.status).toBe(200);
    expect(retry.headers.get("x-idempotent-replay")).toBe("true");
    expect(retry.data).toEqual(zipped.data);
  });

  it("refuses a body that inflates past the cap without inflating it", async () => {
    const p = await pairDevice();
    // 64 MiB of zeros packs to about 64 KiB.
    const bomb = gzipSync(Buffer.alloc(64 * 1024 * 1024));
    expect(bomb.byteLength).toBeLessThan(MAX / 16);
    const res = await sendBytes(p, bomb);
    expect(res.status).toBe(413);

    // Valid JSON padded past the cap: refused before it is parsed.
    const padded = gzipSync(`{"phase":"live","records":[]${" ".repeat(MAX)}}`);
    expect((await sendBytes(p, padded)).status).toBe(413);
    expect(
      await getPrismaClient().measurement.count({
        where: { userId: p.userId },
      }),
    ).toBe(0);
  });

  it("refuses a compressed body over the cap", async () => {
    const p = await pairDevice();
    const res = await sendBytes(p, randomBytes(MAX + 1));
    expect(res.status).toBe(413);
  });

  it("refuses a cut-short or corrupt stream and an unknown encoding", async () => {
    const p = await pairDevice();
    const bytes = gzipSync(JSON.stringify(batch));
    const cut = await sendBytes(p, bytes.subarray(0, bytes.byteLength - 20));
    expect(cut.status).toBe(400);
    expect(cut.meta?.errorCode).toBe("health-connect.batch.gzip_invalid");
    const junk = await sendBytes(p, new TextEncoder().encode("not gzip"));
    expect(junk.status).toBe(400);
    const br = await sendBytes(p, bytes, "br");
    expect(br.status).toBe(415);
    expect(br.meta?.errorCode).toBe(
      "health-connect.batch.encoding_unsupported",
    );
    // A gzip body that is not JSON is answered as a plain one would be.
    const notJson = await sendBytes(p, gzipSync("{not json"));
    expect(notJson.status).toBe(400);
  });
});
