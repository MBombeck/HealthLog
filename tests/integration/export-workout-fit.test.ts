/**
 * `GET /api/export/workouts/{id}/fit` against a real database: the route
 * hands out a Garmin workout's original FIT file, unwrapped from the ZIP
 * Garmin serves, and nothing else.
 *
 * Garmin itself is stubbed at the session's `getFile` and the stored
 * credentials; everything between (auth, the module gate, the ownership
 * read, the rate bucket, the audit row, the unwrap) is the real code.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { buildWatchActivity, zipOne } from "../fixtures/fit/build-fit";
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

vi.mock("@/lib/garmin/credentials", () => ({
  getGarminCredentials: vi.fn(async () => ({
    apiKey: "test-key",
    region: "global",
  })),
}));

const FIT = buildWatchActivity({
  start: new Date("2026-10-01T08:00:00Z"),
  seconds: 120,
});

const getFile = vi.fn<(...args: unknown[]) => Promise<Uint8Array | null>>();

beforeEach(async () => {
  await truncateAllTables(getPrismaClient());
  cookieJar.clear();
  headerJar.clear();
  getFile.mockReset();
  const { GarminSession } = await import("@/lib/garmin/client");
  vi.spyOn(GarminSession.prototype, "getFile").mockImplementation(
    (...args: unknown[]) => getFile(...args),
  );
});

async function seedUserSession(username: string) {
  const prisma = getPrismaClient();
  const user = await prisma.user.create({
    data: { username, email: `${username}@example.test`, role: "USER" },
  });
  const session = await prisma.session.create({
    data: { userId: user.id, expiresAt: new Date(Date.now() + 60_000) },
  });
  cookieJar.set("healthlog_session", session.id);
  return user;
}

async function seedWorkout(
  userId: string,
  source: "GARMIN" | "APPLE_HEALTH",
  externalId: string,
) {
  return getPrismaClient().workout.create({
    data: {
      userId,
      sportType: "running",
      startedAt: new Date("2026-10-01T08:00:00Z"),
      endedAt: new Date("2026-10-01T09:00:00Z"),
      durationSec: 3600,
      source,
      externalId,
    },
  });
}

async function get(id: string) {
  const { GET } = await import("@/app/api/export/workouts/[id]/fit/route");
  return GET(
    new Request(`http://localhost/api/export/workouts/${id}/fit`) as Parameters<
      typeof GET
    >[0],
    { params: Promise.resolve({ id }) },
  );
}

describe("GET /api/export/workouts/{id}/fit", () => {
  it("answers 401 without a session", async () => {
    const res = await get("any");
    expect(res.status).toBe(401);
    expect(getFile).not.toHaveBeenCalled();
  });

  it("hands out the FIT file inside Garmin's ZIP, and audits it", async () => {
    const me = await seedUserSession("alice");
    const workout = await seedWorkout(me.id, "GARMIN", "18234567890");
    getFile.mockResolvedValue(
      new Uint8Array(zipOne("18234567890_ACTIVITY.fit", FIT)),
    );

    const res = await get(workout.id);

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/vnd.ant.fit");
    expect(res.headers.get("content-disposition")).toBe(
      'attachment; filename="garmin-18234567890.fit"',
    );
    expect(Buffer.from(await res.arrayBuffer()).equals(FIT)).toBe(true);
    expect(getFile).toHaveBeenCalledWith(
      "activity_file",
      "/download-service/files/activity/18234567890",
      expect.any(Number),
    );
    const audit = await getPrismaClient().auditLog.findFirst({
      where: { userId: me.id, action: "user.export.workout_fit" },
    });
    expect(audit).not.toBeNull();
  });

  it("answers 404 for another account's workout and never asks Garmin", async () => {
    const prisma = getPrismaClient();
    await seedUserSession("alice");
    const bob = await prisma.user.create({
      data: { username: "bob", email: "bob@example.test", role: "USER" },
    });
    const theirs = await seedWorkout(bob.id, "GARMIN", "111");

    const res = await get(theirs.id);

    expect(res.status).toBe(404);
    expect(getFile).not.toHaveBeenCalled();
  });

  it("answers 422 for a workout from another source", async () => {
    const me = await seedUserSession("alice");
    const workout = await seedWorkout(me.id, "APPLE_HEALTH", "w-1");

    const res = await get(workout.id);

    expect(res.status).toBe(422);
    expect((await res.json()).meta?.errorCode).toBe("workout.no_garmin_file");
    expect(getFile).not.toHaveBeenCalled();
  });

  it("answers 502 when Garmin's file holds no FIT file", async () => {
    const me = await seedUserSession("alice");
    const workout = await seedWorkout(me.id, "GARMIN", "222");
    getFile.mockResolvedValue(
      new Uint8Array(zipOne("notes.txt", Buffer.from("not a fit file"))),
    );

    const res = await get(workout.id);

    expect(res.status).toBe(502);
  });
});
