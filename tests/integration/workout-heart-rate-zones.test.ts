/**
 * Apple's own workout zones, against real Postgres: sent with a new workout,
 * attached to a stored one, read back in the same shape, refused per entry
 * when they are malformed, and carried by a backup. A batch the database
 * refuses one workout of is written entry by entry, and the zones land there
 * too.
 */
import { gzipSync } from "node:zlib";

import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

process.env.ENCRYPTION_KEY =
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

import { buildWorkoutEvidenceSection } from "@/lib/ai/coach/workout-evidence-builder";
import { encrypt } from "@/lib/crypto";
import { buildFullBackupPayload } from "@/lib/export/full-backup-payload";
import { parseBackupPayload } from "@/lib/validations/backup";
import { POST as RESTORE } from "./restore-job-driver";

import { contractExample } from "./contract-example";
import { cookieJar, headerJar } from "./mock-next-headers";
import { getPrismaClient, truncateAllTables } from "./setup";

vi.mock("next/headers", async () => {
  const { cookieJar, headerJar } = await import("./mock-next-headers");
  return {
    headers: vi.fn(async () => ({
      get: (name: string) => headerJar.get(name.toLowerCase()) ?? null,
    })),
    cookies: vi.fn(async () => ({
      get: (name: string) => {
        const value = cookieJar.get(name);
        return value ? { name, value } : undefined;
      },
      set: (name: string, value: string) => cookieJar.set(name, value),
      delete: (name: string) => cookieJar.delete(name),
    })),
  };
});

const prisma = getPrismaClient();
let userId: string;

beforeEach(async () => {
  await truncateAllTables(prisma);
  cookieJar.clear();
  headerJar.clear();
  const owner = await prisma.user.create({
    data: {
      username: "apple-zones",
      email: "apple-zones@example.test",
      timezone: "UTC",
      role: "ADMIN",
    },
  });
  userId = owner.id;
  const session = await prisma.session.create({
    data: { userId, expiresAt: new Date(Date.now() + 3_600_000) },
  });
  cookieJar.set("healthlog_session", session.id);
});

/** A disaster-recovery backup of the account, restored over an emptied one. */
async function backupAndRestore(empty: () => Promise<unknown>): Promise<void> {
  const { payload } = await buildFullBackupPayload(prisma, userId, {
    purpose: "disaster-recovery",
  });
  const parsed = parseBackupPayload(JSON.stringify(payload));
  const backup = await prisma.dataBackup.create({
    data: {
      userId,
      type: "ZONES_ROUND_TRIP",
      data: encrypt(JSON.stringify(parsed)),
    },
  });
  await empty();
  const res = await RESTORE(
    new Request(`http://localhost/api/admin/backups/${backup.id}/restore`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ confirm: "RESTORE" }),
    }) as unknown as Parameters<typeof RESTORE>[0],
    { params: Promise.resolve({ id: backup.id }) },
  );
  expect(res.status).toBe(200);
}

const ZONES = {
  source: "user",
  zones: [
    { zone: 1, highBpm: 136.84, seconds: 310.4 },
    { zone: 2, lowBpm: 136.84, highBpm: 147.6, seconds: 820 },
    { zone: 3, lowBpm: 147.6, highBpm: 158.4, seconds: 940 },
    { zone: 4, lowBpm: 158.4, seconds: 0 },
  ],
};
const STORED = {
  source: "user",
  zones: [
    { zone: 1, highBpm: 136.8, seconds: 310 },
    { zone: 2, lowBpm: 136.8, highBpm: 147.6, seconds: 820 },
    { zone: 3, lowBpm: 147.6, highBpm: 158.4, seconds: 940 },
    { zone: 4, lowBpm: 158.4, seconds: 0 },
  ],
};

function run(
  externalId: string,
  extra: Record<string, unknown> = {},
  day = 20,
) {
  return {
    sportType: "running",
    startedAt: `2026-05-${day}T08:00:00.000Z`,
    endedAt: `2026-05-${day}T08:45:00.000Z`,
    source: "APPLE_HEALTH",
    externalId,
    ...extra,
  };
}

async function send(body: BodyInit, headers: Record<string, string> = {}) {
  const { POST } = await import("@/app/api/workouts/batch/route");
  return POST(
    new NextRequest("http://localhost/api/workouts/batch", {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body,
    }),
  );
}

async function post(...workouts: unknown[]) {
  return postAs(null, ...workouts);
}

/** As {@link post}, and hands both bodies on as the example `example`. */
async function postAs(example: string | null, ...workouts: unknown[]) {
  const res = await send(JSON.stringify({ workouts }));
  expect(res.status).toBe(200);
  const body = (await res.json()) as {
    data: { entries: Array<{ status: string; reason?: string }> };
  };
  if (example) {
    contractExample(example, "request", { workouts });
    contractExample(example, "response", body);
  }
  return body.data.entries.map((e) =>
    e.reason ? `${e.status}:${e.reason}` : e.status,
  );
}

const stored = (externalId: string) =>
  prisma.workout.findFirstOrThrow({ where: { userId, externalId } });

async function detail(id: string) {
  const { GET } = await import("@/app/api/workouts/[id]/route");
  const res = await GET(
    new NextRequest(`http://localhost/api/workouts/${id}`),
    { params: Promise.resolve({ id }) },
  );
  expect(res.status).toBe(200);
  return ((await res.json()) as { data: Record<string, unknown> }).data;
}

describe("Apple's workout zones", () => {
  it("stores them with a new workout and hands them back, rounded", async () => {
    expect(
      await postAs("workouts-batch", run("a", { heartRateZones: ZONES })),
    ).toEqual(["inserted"]);
    const row = await stored("a");
    const body = await detail(row.id);
    contractExample("workouts-id", "response", { data: body, error: null });
    expect(body.heartRateZones).toEqual(STORED);
    // The five-zone field is as it was; without a pulse it stays null.
    expect(body.zones).toBeNull();
    expect(body.metadata).toBeNull();
    // The Coach speaks of the zones the page shows.
    expect(await buildWorkoutEvidenceSection(userId, row.id)).toMatchObject({
      zones: { model: "apple_health", setBy: "user" },
    });
  });

  it("answers null for a workout without them", async () => {
    await post(run("a"));
    expect((await detail((await stored("a")).id)).heartRateZones).toBeNull();
  });

  it("attaches them to a stored workout once and changes nothing else", async () => {
    await post(run("a", { totalDistanceM: 7000, avgHeartRate: 150 }));
    const before = await stored("a");
    expect(
      await postAs(
        "workouts-batch-enrich",
        run("a", {
          heartRateZones: ZONES,
          totalDistanceM: 9999,
          avgHeartRate: 99,
        }),
      ),
    ).toEqual(["enriched"]);
    const after = await stored("a");
    expect(after.heartRateZones).toEqual(STORED);
    expect({ ...after, heartRateZones: null, updatedAt: null }).toEqual({
      ...before,
      updatedAt: null,
    });
    expect(
      await post(run("a", { heartRateZones: { ...ZONES, source: "system" } })),
    ).toEqual(["duplicate"]);
    expect((await stored("a")).heartRateZones).toEqual(STORED);
  });

  it("stores a workout without its malformed zones and says so", async () => {
    const zone = (n: number, extra = {}) => ({ zone: n, seconds: 1, ...extra });
    const bad = [
      [zone(1), zone(2)],
      Array.from({ length: 10 }, (_, i) => zone(i + 1)),
      [zone(1), zone(3), zone(4)],
      [zone(1, { highBpm: 140 }), zone(2, { lowBpm: 130 }), zone(3)],
      [zone(1, { lowBpm: 150, highBpm: 140 }), zone(2), zone(3)],
      [zone(1, { seconds: -1 }), zone(2), zone(3)],
    ].map((zones, i) =>
      run(`bad-${i}`, { heartRateZones: { source: "user", zones } }, 10 + i),
    );
    const batch = [...bad, run("good", { heartRateZones: ZONES })];
    expect(await postAs("workouts-batch-zones-dropped", ...batch)).toEqual([
      ...bad.map(() => "inserted:invalid_heart_rate_zones"),
      "inserted",
    ]);
    expect(await prisma.workout.count({ where: { userId } })).toBe(7);
    expect((await stored("bad-0")).heartRateZones).toBeNull();
    expect((await stored("good")).heartRateZones).toEqual(STORED);
    // Sent again they are duplicates, never a reason to stop the sweep.
    expect(await post(bad[0])).toEqual(["duplicate:invalid_heart_rate_zones"]);
    // With a bad curve beside them, the curve is named first.
    expect(
      await post(
        run("both", {
          samples: [],
          heartRateZones: { source: "user", zones: [] },
        }),
      ),
    ).toEqual(["inserted:invalid_samples"]);
    expect((await stored("both")).heartRateZones).toBeNull();
  });

  it("takes them from the entry of the same workout that is not written", async () => {
    // The first of one external id is stored, the second only settled.
    expect(await post(run("a"), run("a", { heartRateZones: ZONES }))).toEqual([
      "inserted",
      "duplicate",
    ]);
    expect((await stored("a")).heartRateZones).toEqual(STORED);
  });

  it("reads a first zone from 0 as open and takes bounds that round onto one", async () => {
    expect(
      await post(
        run("a", {
          heartRateZones: {
            source: "system",
            zones: [
              { zone: 1, lowBpm: 0, highBpm: 120, seconds: 1 },
              { zone: 2, lowBpm: 120, highBpm: 120.04, seconds: 2 },
              { zone: 3, lowBpm: 120.04, seconds: 3 },
            ],
          },
        }),
      ),
    ).toEqual(["inserted"]);
    expect((await stored("a")).heartRateZones).toEqual({
      source: "system",
      zones: [
        { zone: 1, highBpm: 120, seconds: 1 },
        { zone: 2, lowBpm: 120, highBpm: 120, seconds: 2 },
        { zone: 3, lowBpm: 120, seconds: 3 },
      ],
    });
  });

  it("ignores them on a workout Apple did not record", async () => {
    await post(run("m", { source: "MANUAL", heartRateZones: ZONES }));
    expect((await stored("m")).heartRateZones).toBeNull();
  });

  it("carries them through a backup and a restore", async () => {
    await post(run("a", { heartRateZones: ZONES }));
    await backupAndRestore(() =>
      prisma.workout.deleteMany({ where: { userId } }),
    );
    expect((await stored("a")).heartRateZones).toEqual(STORED);
  });

  it("takes a gzip body and names its own route in a refusal", async () => {
    const body = JSON.stringify({
      workouts: [run("a", { heartRateZones: ZONES })],
    });
    const ok = await send(gzipSync(body), { "content-encoding": "gzip" });
    expect(ok.status).toBe(200);
    expect((await stored("a")).heartRateZones).toEqual(STORED);
    const bomb = await send(gzipSync(Buffer.alloc(6 * 1024 * 1024, " ")), {
      "content-encoding": "gzip",
    });
    expect(bomb.status).toBe(413);
    expect(
      ((await bomb.json()) as { meta?: { errorCode?: string } }).meta
        ?.errorCode,
    ).toBe("workout.batch.payload_too_large");
  });
});

describe("zones in a batch the database refuses a workout of", () => {
  const allow = () =>
    prisma.$executeRawUnsafe(
      `DROP FUNCTION IF EXISTS test_refuse_workout() CASCADE`,
    );
  /** Fail every write of the workout `bad` with `sqlstate`. */
  async function refuse(sqlstate: string) {
    await prisma.$executeRawUnsafe(`
      CREATE FUNCTION test_refuse_workout() RETURNS trigger LANGUAGE plpgsql AS $fn$
      BEGIN
        IF NEW.external_id = 'bad' THEN
          RAISE EXCEPTION 'refused' USING ERRCODE = '${sqlstate}';
        END IF;
        RETURN NEW;
      END $fn$`);
    await prisma.$executeRawUnsafe(
      `CREATE TRIGGER test_refuse_workout BEFORE INSERT OR UPDATE ON "workouts"
         FOR EACH ROW EXECUTE FUNCTION test_refuse_workout()`,
    );
  }
  beforeEach(allow);
  afterEach(allow);

  const batch = [
    run("bad", { heartRateZones: ZONES }, 11),
    run("old", { heartRateZones: ZONES }, 12),
    run("new", { heartRateZones: ZONES }, 13),
    run("had", { heartRateZones: { ...ZONES, source: "system" } }, 14),
  ];

  it("attaches them to the stored neighbour and says so", async () => {
    await post(run("old", {}, 12), run("had", { heartRateZones: ZONES }, 14));
    await refuse("23514");
    expect(await post(...batch)).toEqual([
      "skipped:unwritable",
      "enriched",
      "inserted",
      "duplicate",
    ]);
    for (const id of ["old", "new", "had"]) {
      expect((await stored(id)).heartRateZones).toEqual(STORED);
    }
    expect(await prisma.workout.count({ where: { userId } })).toBe(3);
  });

  it("leaves out only the workout whose late zones are refused", async () => {
    await post(run("bad", {}, 11), run("old", {}, 12));
    await refuse("23514");
    expect(await post(batch[0], batch[1])).toEqual([
      "skipped:unwritable",
      "enriched",
    ]);
    expect((await stored("bad")).heartRateZones).toBeNull();
    expect((await stored("old")).heartRateZones).toEqual(STORED);
  });

  it("answers 5xx on a passing failure and lands them on the next send", async () => {
    await post(run("old", {}, 12), run("had", { heartRateZones: ZONES }, 14));
    await refuse("40P01");
    const failed = await send(JSON.stringify({ workouts: batch }));
    expect(failed.status).toBeGreaterThanOrEqual(500);
    expect((await stored("old")).heartRateZones).toBeNull();
    await allow();
    expect(await post(...batch)).toEqual([
      "inserted",
      "enriched",
      "inserted",
      "duplicate",
    ]);
    expect((await stored("old")).heartRateZones).toEqual(STORED);
  });
});
