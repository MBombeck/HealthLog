/**
 * 1.51 — `GET/PUT /api/admin/dense-intraday-fold` against Postgres.
 *
 * Admin cookie session only: anonymous 401, a non-admin 403, an admin's own
 * wildcard Bearer token 401. The read answers the stored choice, the env
 * lock and a count per dense type and year; the write takes 90, 180 or 365
 * days and on/off, refuses anything else with 422 and writes nothing then.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

process.env.ENCRYPTION_KEY ??=
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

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
      set: (name: string, value: string) => {
        cookieJar.set(name, value);
      },
      delete: (name: string) => {
        cookieJar.delete(name);
      },
    })),
  };
});

const { hashToken } = await import("@/lib/auth/hmac");
import type { DenseIntradayFoldState } from "@/lib/validations/dense-intraday-fold";

let counter = 0;

async function makeUser(role: "ADMIN" | "USER") {
  const suffix = `${role.toLowerCase()}-${counter++}`;
  return getPrismaClient().user.create({
    data: {
      username: `fold-${suffix}`,
      email: `fold-${suffix}@example.test`,
      role,
    },
  });
}

async function signIn(userId: string) {
  const session = await getPrismaClient().session.create({
    data: { userId, expiresAt: new Date(Date.now() + 60_000) },
  });
  cookieJar.set("healthlog_session", session.id);
}

function request(method: string, body?: unknown): Request {
  return new Request("http://localhost/api/admin/dense-intraday-fold", {
    method,
    headers: body === undefined ? {} : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function get(): Promise<Response> {
  const { GET } = await import("@/app/api/admin/dense-intraday-fold/route");
  return (GET as (r: Request) => Promise<Response>)(request("GET"));
}

async function put(body: unknown): Promise<Response> {
  const { PUT } = await import("@/app/api/admin/dense-intraday-fold/route");
  return (PUT as (r: Request) => Promise<Response>)(request("PUT", body));
}

async function data(res: Response): Promise<DenseIntradayFoldState> {
  return ((await res.json()) as { data: DenseIntradayFoldState }).data;
}

async function storedRow() {
  return getPrismaClient().appSettings.findUniqueOrThrow({
    where: { id: "singleton" },
    select: { denseIntradayFoldEnabled: true, denseIntradayFoldDays: true },
  });
}

beforeEach(async () => {
  await truncateAllTables(getPrismaClient());
  // Only the id, as an install from before the columns: defaults fill in.
  await getPrismaClient()
    .$executeRaw`INSERT INTO "app_settings" ("id") VALUES ('singleton') ON CONFLICT ("id") DO NOTHING`;
  cookieJar.clear();
  headerJar.clear();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("who may read and write the fold setting", () => {
  it("refuses an anonymous request with 401", async () => {
    expect((await get()).status).toBe(401);
    expect((await put({ days: 180 })).status).toBe(401);
  });

  it("refuses a non-admin with 403 and writes nothing", async () => {
    const user = await makeUser("USER");
    await signIn(user.id);
    expect((await get()).status).toBe(403);
    expect((await put({ enabled: false })).status).toBe(403);
    expect(await storedRow()).toEqual({
      denseIntradayFoldEnabled: true,
      denseIntradayFoldDays: 90,
    });
  });

  it("refuses an admin's own wildcard Bearer token with 401", async () => {
    const admin = await makeUser("ADMIN");
    const raw = `hlk_fold${"0".repeat(60)}`;
    await getPrismaClient().apiToken.create({
      data: {
        userId: admin.id,
        name: "fold",
        tokenHash: hashToken(raw),
        permissions: ["*"],
        expiresAt: new Date("2099-01-01T00:00:00Z"),
      },
    });
    headerJar.set("authorization", `Bearer ${raw}`);
    expect((await get()).status).toBe(401);
    expect((await put({ days: 365 })).status).toBe(401);
  });
});

describe("the admin", () => {
  beforeEach(async () => {
    const admin = await makeUser("ADMIN");
    await signIn(admin.id);
  });

  it("reads an existing install as on and 90 days, with the year counts", async () => {
    const user = await makeUser("USER");
    const at = new Date(Date.UTC(2025, 5, 1, 12));
    await getPrismaClient().measurement.createMany({
      data: [0, 1, 2].map((i) => ({
        userId: user.id,
        type: "PULSE" as const,
        value: 60 + i,
        unit: "bpm",
        source: "APPLE_HEALTH" as const,
        measuredAt: new Date(at.getTime() + i * 60_000),
        externalId: `hk-fold-${i}`,
      })),
    });
    const res = await get();
    expect(res.status).toBe(200);
    const state = await data(res);
    expect(state).toMatchObject({
      enabled: true,
      days: 90,
      lockedByEnv: false,
      active: true,
    });
    expect(state.estimate?.years).toEqual([
      expect.objectContaining({ year: 2025, counts: { PULSE: 3 } }),
    ]);
  });

  it("shows the env lock beside the stored choice", async () => {
    vi.stubEnv("DENSE_INTRADAY_RETENTION_ENABLED", "false");
    const state = await data(await get());
    expect(state).toMatchObject({
      enabled: true,
      lockedByEnv: true,
      active: false,
    });
  });

  it("writes the window and the switch", async () => {
    const res = await put({ days: 365 });
    expect(res.status).toBe(200);
    expect(await data(res)).toMatchObject({ days: 365, active: true });
    await put({ enabled: false });
    expect(await storedRow()).toEqual({
      denseIntradayFoldEnabled: false,
      denseIntradayFoldDays: 365,
    });
  });

  it.each([
    [{ days: 30 }],
    [{ days: "90" }],
    [{}],
    [{ enabled: true, extra: 1 }],
  ])("refuses %j with 422 and writes nothing", async (body) => {
    expect((await put(body)).status).toBe(422);
    expect(await storedRow()).toEqual({
      denseIntradayFoldEnabled: true,
      denseIntradayFoldDays: 90,
    });
  });
});
