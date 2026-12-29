/**
 * Every way to set an account's zone, against a running home blood pressure
 * week: the profile and the week's last noted zone have to say the same, also
 * when a write fails halfway or two of them overlap.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { cookieJar } from "./mock-next-headers";
import { getPrismaClient, switchSessionTo, truncateAllTables } from "./setup";
import { applyProfileUpdate } from "@/lib/auth/profile-update";
import { startBpHomeWeek } from "@/lib/bp-home-week/service";
import * as zoneHistory from "@/lib/bp-home-week/zone-history";
import { createManagedProfile } from "@/lib/managed-profiles/create";
import { updateManagedProfile } from "@/lib/managed-profiles/lifecycle";
import { invalidateUserTimezone } from "@/lib/tz/resolver";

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
const HOME = "Europe/Berlin";
const AWAY = "Asia/Tokyo";
const GUARDIAN = "bpzone-guardian";
/** The record whose zone moves: a managed profile, so every way applies. */
let record = "";

const json = (path: string, method: string, body: unknown) =>
  new NextRequest(`http://localhost${path}`, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
/** A refused or failed write is an error, whichever way it was sent. */
const ok = async (response: Promise<Response>) => {
  const { status } = await response;
  if (status !== 200) throw new Error(`answered ${status}`);
};

const WAYS: Record<string, (timezone: string) => Promise<unknown>> = {
  "the timezone picker": async (timezone) => {
    await signIn(record);
    const { PUT } = await import("@/app/api/auth/me/timezone/route");
    await ok(PUT(json("/api/auth/me/timezone", "PUT", { timezone })));
  },
  "the profile": (timezone) =>
    applyProfileUpdate(record, { timezone }, null, {
      authorizeEmailChange: async () => "ok",
    }),
  "the managed profile": (timezone) =>
    updateManagedProfile({
      profileId: record,
      guardianId: GUARDIAN,
      patch: { timezone },
    }),
  "the setup": async (timezone) => {
    await signIn(record);
    const { PATCH } = await import("@/app/api/onboarding/answers/route");
    await ok(
      PATCH(
        json("/api/onboarding/answers", "PATCH", {
          step: "units",
          units: { timezone },
        }),
      ),
    );
  },
  "the record's settings": async (timezone) => {
    await signIn(GUARDIAN, record);
    const { PATCH } = await import("@/app/api/record-settings/[family]/route");
    await ok(
      PATCH(json("/api/record-settings/profile", "PATCH", { timezone }), {
        params: Promise.resolve({ family: "profile" }),
      }),
    );
  },
};

/** Signs in, for the guardian with the record's page open. */
async function signIn(userId: string, openRecord?: string) {
  const session = await prisma.session.create({
    data: { userId, expiresAt: new Date(Date.now() + 3_600_000) },
  });
  cookieJar.clear();
  cookieJar.set("healthlog_session", session.id);
  if (openRecord) await switchSessionTo(session.id, openRecord);
}

const profileZone = async () =>
  (await prisma.user.findUniqueOrThrow({ where: { id: record } })).timezone;
/** The zone the week reads a reading of right now on. */
async function weekZone() {
  const week = await prisma.bpHomeWeek.findFirstOrThrow({
    where: { userId: record },
  });
  return (
    zoneHistory.bpWeekZoneChanges(week.zoneChanges).at(-1)?.timeZone ??
    week.timeZone
  );
}
const start = (zone: string) =>
  startBpHomeWeek(
    record,
    { startDay: "today", morningHour: 7, eveningHour: 20, reminders: false },
    zone,
    new Date(),
  );

/** Until a statement waits for a lock another transaction holds. */
async function untilBlocked() {
  for (let i = 0; i < 200; i += 1) {
    const [{ waiting }] = await prisma.$queryRaw<{ waiting: bigint }[]>`
      SELECT count(*) AS waiting FROM pg_locks WHERE NOT granted`;
    if (waiting > BigInt(0)) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error("nothing waited for the row");
}

beforeEach(async () => {
  vi.restoreAllMocks();
  await truncateAllTables(prisma);
  await prisma.user.create({
    data: { id: GUARDIAN, username: GUARDIAN, timezone: HOME },
  });
  const { profile } = await createManagedProfile({
    creatorId: GUARDIAN,
    displayName: "Example",
    dateOfBirth: null,
    locale: "en",
    timezone: HOME,
    gender: null,
  });
  record = profile.id;
  invalidateUserTimezone(record);
});

describe.each(Object.keys(WAYS))("a zone set over %s", (way) => {
  it("is noted on the running week", async () => {
    await start(HOME);
    await WAYS[way](AWAY);
    expect([await profileZone(), await weekZone()]).toEqual([AWAY, AWAY]);
  });

  it("is not stored at all when the week cannot be told", async () => {
    await start(HOME);
    vi.spyOn(zoneHistory, "noteBpWeekZone").mockRejectedValueOnce(
      new Error("down"),
    );
    await expect(WAYS[way](AWAY)).rejects.toThrow();
    expect([await profileZone(), await weekZone()]).toEqual([HOME, HOME]);

    await WAYS[way](AWAY);
    expect([await profileZone(), await weekZone()]).toEqual([AWAY, AWAY]);
  });

  it("ends on the zone the profile has when another write overlaps", async () => {
    await start(HOME);
    let sent: Promise<unknown> = Promise.resolve();
    await prisma.$transaction(
      async (tx) => {
        await tx.user.update({
          where: { id: record },
          data: { timezone: AWAY },
        });
        await zoneHistory.noteBpWeekZone(tx, record, new Date());
        // Reads the zone from before this commit, and writes that one.
        sent = WAYS[way](HOME);
        sent.catch(() => {});
        await untilBlocked();
      },
      { timeout: 15_000 },
    );
    await sent;
    expect([await profileZone(), await weekZone()]).toEqual([HOME, HOME]);
  });
});

describe("a week that starts", () => {
  it("on a zone read before the profile moved follows the profile", async () => {
    await WAYS["the timezone picker"](AWAY);
    const week = await start(HOME);
    expect(week).toMatchObject({ status: "active" });
    expect([await profileZone(), await weekZone()]).toEqual([AWAY, AWAY]);
  });

  it("while the zone moves learns of the move", async () => {
    await signIn(record);
    let started: Promise<unknown> = Promise.resolve();
    await prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT 1 FROM users WHERE id = ${record} FOR UPDATE`;
        await tx.user.update({
          where: { id: record },
          data: { timezone: AWAY },
        });
        await zoneHistory.noteBpWeekZone(tx, record, new Date());
        started = start(HOME);
        started.catch(() => {});
        await untilBlocked();
      },
      { timeout: 15_000 },
    );
    await started;
    expect([await profileZone(), await weekZone()]).toEqual([AWAY, AWAY]);
  });
});
