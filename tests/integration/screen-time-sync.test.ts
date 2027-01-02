/**
 * Screen time from the Android sync against a real Postgres.
 *
 * Pinned here: a `SCREEN_TIME_DAY` aggregate lands as the three day figures
 * and a `ScreenTimeDay` row; the running day is overwritten in place and a
 * later complete send replaces it; an older computation is answered `stale`;
 * the per-app level is sealed at rest, served to the owner only, and cleared
 * on every day by a send with the app switch off, and a restore made while
 * the switch is off brings no app names back; a day whose figure was
 * deleted leaves the backup files with its app names; `state` lists the metric;
 * an unknown metric from a newer phone is still skipped, not refused; and
 * deleting the account takes the rows with it.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { getPrismaClient, switchSessionTo, truncateAllTables } from "./setup";
import { callRoute, anonymous } from "../kit/call-route";
import { makeGrant, makeSession, makeUser } from "../kit/factories";
import { POST as mintPairing } from "@/app/api/health-connect/pairing/route";
import { POST as pair } from "@/app/api/health-connect/pair/route";
import { GET as readState } from "@/app/api/health-connect/state/route";
import { POST as postBatch } from "@/app/api/health-connect/batch/route";
import { GET as readScreenTime } from "@/app/api/screen-time/route";
import { DELETE as deleteDevice } from "@/app/api/auth/me/devices/[id]/route";
import { POST as addExclusion } from "@/app/api/integrations/sync-exclusions/route";
import {
  screenTimeResponseSchema,
  type ScreenTimeResponse,
} from "@/lib/validations/screen-time";
import { userDayKey, shiftDateKey } from "@/lib/tz/format";
import { streamFullBackupJson } from "@/lib/export/full-backup-stream";
import { restoreBackup } from "@/lib/export/restore-backup";
import { STORED_BACKUP_SELECT } from "@/lib/export/stored-backup";
import { legacyStreamedBlobFrom } from "@/__tests__/helpers/legacy-backup-blob";

vi.mock("@/lib/insights/status-invalidation", () => ({
  invalidateStatusInsightsForTypes: vi.fn().mockResolvedValue(undefined),
}));

const TZ = "Europe/Berlin";

beforeEach(async () => {
  await truncateAllTables(getPrismaClient());
});

type Result = { kind: string; index: number; status: string; reason?: string };

async function pairDevice() {
  const user = await makeUser({ timezone: TZ });
  const session = await makeSession(user);
  const minted = await callRoute<{ code: string }>(mintPairing, {
    method: "POST",
    route: "/api/health-connect/pairing",
    auth: session,
  });
  const paired = await callRoute<{ token: string; deviceId: string }>(pair, {
    method: "POST",
    route: "/api/health-connect/pair",
    auth: anonymous,
    body: { code: minted.data.code, installId: "install-screen-time-0001" },
  });
  expect(paired.status).toBe(200);
  const row = await getPrismaClient().apiToken.findFirstOrThrow({
    where: { userId: user.id, permissions: { has: "health-connect:write" } },
  });
  return {
    userId: user.id,
    session,
    deviceId: paired.data.deviceId,
    auth: {
      kind: "bearer" as const,
      userId: user.id,
      token: paired.data.token,
      tokenId: row.id,
      permissions: row.permissions,
    },
  };
}

type Paired = Awaited<ReturnType<typeof pairDevice>>;

let keySeq = 0;
async function send(p: Paired, aggregates: unknown[]) {
  return callRoute<{ accepted: number; results: Result[] }>(postBatch, {
    method: "POST",
    route: "/api/health-connect/batch",
    auth: p.auth,
    headers: { "Idempotency-Key": `screen-time-${++keySeq}-${Date.now()}` },
    body: { phase: "live", aggregates },
  });
}

const today = () => userDayKey(new Date(), TZ);

function day(
  key: string,
  over: Partial<Record<string, unknown>> = {},
): Record<string, unknown> {
  return {
    metric: "SCREEN_TIME_DAY",
    day: key,
    partial: false,
    computedAt: new Date().toISOString(),
    totalMinutes: 180,
    eveningMinutes: 40,
    unlocks: 55,
    categories: { social: 90, video: 60, other: 30 },
    appLevel: false,
    ...over,
  };
}

async function figures(userId: string) {
  const rows = await getPrismaClient().measurement.findMany({
    where: {
      userId,
      type: { in: ["SCREEN_TIME", "SCREEN_TIME_EVENING", "PHONE_UNLOCKS"] },
      deletedAt: null,
    },
    select: { type: true, value: true, source: true, externalId: true },
    orderBy: { type: "asc" },
  });
  return rows;
}

describe("screen time over the Android sync", () => {
  it("is listed by state", async () => {
    const p = await pairDevice();
    const state = await callRoute<{ wantedAggregates: string[] }>(readState, {
      method: "GET",
      route: "/api/health-connect/state",
      auth: p.auth,
    });
    expect(state.status).toBe(200);
    expect(state.data.wantedAggregates).toContain("SCREEN_TIME_DAY");
  });

  it("lands as three day figures and a day row, and overwrites the running day", async () => {
    const p = await pairDevice();
    const yesterday = shiftDateKey(today(), -1);
    const first = await send(p, [
      day(yesterday),
      day(today(), {
        partial: true,
        totalMinutes: 30,
        eveningMinutes: 0,
        unlocks: 9,
        categories: { social: 30 },
      }),
    ]);
    expect(first.status).toBe(200);
    expect(first.data.results.map((r) => r.status)).toEqual([
      "inserted",
      "inserted",
    ]);
    const rows = await figures(p.userId);
    expect(rows).toHaveLength(6);
    expect(new Set(rows.map((r) => r.source))).toEqual(
      new Set(["HEALTH_CONNECT"]),
    );
    expect(rows.every((r) => r.externalId?.startsWith("stats:"))).toBe(true);

    // The running day, later in the day: overwritten in place.
    const later = await send(p, [
      day(today(), {
        partial: true,
        computedAt: new Date(Date.now() + 60_000).toISOString(),
        totalMinutes: 95,
        unlocks: 20,
        categories: { social: 60, video: 35 },
      }),
    ]);
    expect(later.data.results[0]!.status).toBe("updated");
    expect(await figures(p.userId)).toHaveLength(6);
    const dayRow = await getPrismaClient().screenTimeDay.findFirstOrThrow({
      where: { userId: p.userId, partial: true },
    });
    expect(dayRow.categories).toEqual({ social: 60, video: 35 });

    // A computation older than the stored one is stale as a whole.
    const stale = await send(p, [
      day(today(), {
        partial: true,
        computedAt: new Date(Date.now() - 3_600_000).toISOString(),
        totalMinutes: 5,
      }),
    ]);
    expect(stale.data.results[0]).toMatchObject({
      status: "skipped",
      reason: "stale",
    });
    const total = (await figures(p.userId)).filter(
      (r) => r.type === "SCREEN_TIME",
    );
    expect(total.map((r) => r.value).sort((a, b) => a - b)).toEqual([95, 180]);
  });

  it("seals the app level, serves it to the owner only, and clears it when the switch goes off", async () => {
    const p = await pairDevice();
    const yesterday = shiftDateKey(today(), -1);
    const apps = [
      {
        package: "org.example.chat",
        label: "Chat",
        category: "social",
        minutes: 50,
      },
      { package: "org.example.tube", category: "video", minutes: 40 },
    ];
    const sent = await send(p, [day(yesterday, { appLevel: true, apps })]);
    expect(sent.data.results[0]!.status).toBe("inserted");

    const raw = await getPrismaClient().$queryRaw<
      Array<{ apps: Uint8Array | null }>
    >`SELECT apps_encrypted AS apps FROM screen_time_days WHERE user_id = ${p.userId}`;
    expect(raw[0]!.apps).not.toBeNull();
    expect(Buffer.from(raw[0]!.apps!).toString("utf8")).not.toContain(
      "org.example.chat",
    );

    const read = await callRoute<ScreenTimeResponse>(readScreenTime, {
      method: "GET",
      route: "/api/screen-time",
      auth: p.session,
      query: { days: "7" },
    });
    expect(read.status).toBe(200);
    expect(read.data.days).toHaveLength(1);
    expect(read.data.days[0]).toMatchObject({
      day: yesterday,
      totalMinutes: 180,
      eveningMinutes: 40,
      unlocks: 55,
      categories: { social: 90, video: 60, other: 30 },
    });
    expect(read.data.days[0]!.apps).toEqual([
      {
        package: "org.example.chat",
        label: "Chat",
        category: "social",
        minutes: 50,
      },
      {
        package: "org.example.tube",
        label: null,
        category: "video",
        minutes: 40,
      },
    ]);

    // The switch goes off on the phone: today's send clears every day.
    await send(p, [day(today(), { partial: true })]);
    const left = await getPrismaClient().screenTimeDay.count({
      where: { userId: p.userId, appsEncrypted: { not: null } },
    });
    expect(left).toBe(0);
  });

  it("restores no app names while the switch is off, and restores them while it is on", async () => {
    const p = await pairDevice();
    const apps = [
      { package: "org.example.chat", category: "social", minutes: 50 },
    ];
    await send(p, [day(shiftDateKey(today(), -1), { appLevel: true, apps })]);
    const backupOf = async (
      purpose: "portable-export" | "disaster-recovery",
    ) => {
      let json = "";
      await streamFullBackupJson(
        getPrismaClient(),
        p.userId,
        (chunk) => {
          json += chunk;
        },
        { purpose },
      );
      return getPrismaClient().dataBackup.create({
        data: {
          userId: p.userId,
          type: `SCREEN_TIME_${purpose === "portable-export" ? "PORTABLE" : "DR"}`,
          data: await legacyStreamedBlobFrom(async (write) => {
            await write(json);
          }),
        },
        select: STORED_BACKUP_SELECT,
      });
    };
    const withApps = async () =>
      getPrismaClient().screenTimeDay.count({
        where: { userId: p.userId, appsEncrypted: { not: null } },
      });

    for (const purpose of ["portable-export", "disaster-recovery"] as const) {
      const backup = await backupOf(purpose);
      // The switch goes off on the phone: the server holds no names.
      await send(p, [day(today(), { partial: true, appLevel: false })]);
      expect(await withApps()).toBe(0);
      const off = await restoreBackup({
        backup,
        actorUserId: p.userId,
        ipAddress: null,
        restoreInstanceSettings: false,
      });
      expect(off, purpose).toMatchObject({ ok: true });
      expect(await withApps(), purpose).toBe(0);

      // Back on: the same file brings the names back.
      await send(p, [
        day(shiftDateKey(today(), -1), {
          appLevel: true,
          apps,
          computedAt: new Date(Date.now() + 1000).toISOString(),
        }),
      ]);
      await send(p, [
        day(today(), {
          partial: true,
          appLevel: true,
          apps,
          computedAt: new Date(Date.now() + 2000).toISOString(),
        }),
      ]);
      const on = await restoreBackup({
        backup,
        actorUserId: p.userId,
        ipAddress: null,
        restoreInstanceSettings: false,
      });
      expect(on, purpose).toMatchObject({ ok: true });
      expect(await withApps(), purpose).toBe(1);
      // The restore asks the phone for what it sent since the backup.
      const asked = await getPrismaClient().healthConnectReread.findUnique({
        where: {
          userId_kind: { userId: p.userId, kind: "STEPS_COUNT_TOTAL" },
        },
      });
      expect(asked?.fromAt?.getTime(), purpose).toBeLessThan(
        Date.now() - 86_000_000,
      );
    }
  });

  it("ignores apps without the switch, and skips a metric it does not know", async () => {
    const p = await pairDevice();
    const res = await send(p, [
      day(today(), {
        appLevel: false,
        apps: [{ package: "a.b", category: "other", minutes: 3 }],
      }),
      { metric: "SCREEN_TIME_SOMETHING_NEWER", day: today(), value: 1 },
    ]);
    expect(res.status).toBe(200);
    expect(res.data.results).toEqual([
      { kind: "aggregate", index: 0, status: "inserted" },
      {
        kind: "aggregate",
        index: 1,
        status: "skipped",
        reason: "type_not_wanted",
      },
    ]);
    expect(
      await getPrismaClient().screenTimeDay.count({
        where: { appsEncrypted: { not: null } },
      }),
    ).toBe(0);
  });

  it("stores no app names from a batch where one day says the switch is off", async () => {
    const p = await pairDevice();
    const apps = [
      { package: "org.example.chat", category: "social", minutes: 5 },
    ];
    // A backlog sent across the toggle: the older day still on, today off,
    // and the on-day last so a per-day decision would seal it again.
    const res = await send(p, [
      day(today(), { partial: true, appLevel: false }),
      day(shiftDateKey(today(), -1), { appLevel: true, apps }),
    ]);
    expect(res.data.results.map((r) => r.status)).toEqual([
      "inserted",
      "inserted",
    ]);
    expect(
      await getPrismaClient().screenTimeDay.count({
        where: { userId: p.userId, appsEncrypted: { not: null } },
      }),
    ).toBe(0);
  });

  it("writes no day row, and no app names, for a day whose screen time the person keeps out", async () => {
    const prisma = getPrismaClient();
    const p = await pairDevice();
    const yesterday = shiftDateKey(today(), -1);
    const before = shiftDateKey(today(), -2);
    const apps = [
      { package: "org.example.chat", category: "social", minutes: 50 },
    ];
    // Screen time switched off for Health Connect.
    await prisma.syncExclusion.create({
      data: { userId: p.userId, source: "HEALTH_CONNECT", type: "SCREEN_TIME" },
    });
    const off = await send(p, [day(yesterday, { appLevel: true, apps })]);
    // The other figures follow their own rules: none here, so they land.
    expect(off.data.results[0]!.status).toBe("inserted");
    expect(
      await prisma.screenTimeDay.count({ where: { userId: p.userId } }),
    ).toBe(0);
    expect((await figures(p.userId)).map((r) => r.type).sort()).toEqual([
      "PHONE_UNLOCKS",
      "SCREEN_TIME_EVENING",
    ]);

    // All three switched off: the day is kept out as a whole.
    await prisma.syncExclusion.createMany({
      data: (["SCREEN_TIME_EVENING", "PHONE_UNLOCKS"] as const).map((type) => ({
        userId: p.userId,
        source: "HEALTH_CONNECT" as const,
        type,
      })),
    });
    await prisma.measurement.deleteMany({ where: { userId: p.userId } });
    const all = await send(p, [day(yesterday, { appLevel: true, apps })]);
    expect(all.data.results[0]).toMatchObject({
      status: "skipped",
      reason: "excluded",
    });
    expect(
      await prisma.screenTimeDay.count({ where: { userId: p.userId } }),
    ).toBe(0);

    // A range covering one day keeps only that day's row out.
    await prisma.syncExclusion.deleteMany({ where: { userId: p.userId } });
    await prisma.syncExclusion.create({
      data: {
        userId: p.userId,
        source: "HEALTH_CONNECT",
        type: "SCREEN_TIME",
        fromAt: new Date(`${before}T00:00:00.000Z`),
        toAt: new Date(`${before}T23:59:59.999Z`),
      },
    });
    const range = await send(p, [
      day(before, { appLevel: true, apps }),
      day(yesterday, { appLevel: true, apps }),
    ]);
    expect(range.data.results.map((r) => r.status)).toEqual([
      "inserted",
      "inserted",
    ]);
    const rows = await prisma.screenTimeDay.findMany({
      where: { userId: p.userId },
      select: { day: true },
    });
    expect(rows.map((r) => r.day.toISOString().slice(0, 10))).toEqual([
      yesterday,
    ]);
  });

  it("keeps the newest computation of a day sent twice in one batch", async () => {
    const p = await pairDevice();
    const yesterday = shiftDateKey(today(), -1);
    const res = await send(p, [
      day(yesterday, {
        computedAt: new Date(Date.now() - 60_000).toISOString(),
        totalMinutes: 200,
        categories: { social: 200 },
      }),
      day(yesterday, {
        computedAt: new Date(Date.now() - 3_600_000).toISOString(),
        totalMinutes: 100,
        categories: { video: 100 },
      }),
    ]);
    expect(res.data.results.map((r) => r.status)).toEqual([
      "inserted",
      "skipped",
    ]);
    expect(res.data.results[1]).toMatchObject({ reason: "stale" });
    const row = await getPrismaClient().screenTimeDay.findFirstOrThrow({
      where: { userId: p.userId },
    });
    expect(row.categories).toEqual({ social: 200 });
    const total = (await figures(p.userId)).filter(
      (r) => r.type === "SCREEN_TIME",
    );
    expect(total.map((r) => r.value)).toEqual([200]);
  });

  it("takes the day rows, app names included, with a range of screen time hidden later", async () => {
    const prisma = getPrismaClient();
    const p = await pairDevice();
    const apps = [
      { package: "org.example.chat", category: "social", minutes: 50 },
    ];
    const days = [-3, -2, -1].map((n) => shiftDateKey(today(), n));
    await send(
      p,
      days.map((d) => day(d, { appLevel: true, apps })),
    );
    expect(
      await prisma.screenTimeDay.count({ where: { userId: p.userId } }),
    ).toBe(3);

    // Hide the middle day's screen time from Health Connect.
    const added = await callRoute<{ id: string; hidden: number }>(
      addExclusion,
      {
        method: "POST",
        route: "/api/integrations/sync-exclusions",
        auth: p.session,
        body: {
          source: "HEALTH_CONNECT",
          type: "SCREEN_TIME",
          from: `${days[1]}T00:00:00.000Z`,
          to: `${days[1]}T23:59:59.999Z`,
        },
      },
    );
    expect(added.status).toBe(201);
    expect(added.data.hidden).toBe(1);
    const rows = await prisma.screenTimeDay.findMany({
      where: { userId: p.userId },
      select: { day: true },
      orderBy: { day: "asc" },
    });
    expect(rows.map((r) => r.day.toISOString().slice(0, 10))).toEqual([
      days[0],
      days[2],
    ]);

    // Another source's range leaves the rows alone.
    await callRoute(addExclusion, {
      method: "POST",
      route: "/api/integrations/sync-exclusions",
      auth: p.session,
      body: {
        source: "GARMIN",
        type: "SCREEN_TIME",
        from: `${days[0]}T00:00:00.000Z`,
        to: `${days[2]}T23:59:59.999Z`,
      },
    });
    expect(
      await prisma.screenTimeDay.count({ where: { userId: p.userId } }),
    ).toBe(2);
  });

  it("clears app names when the phone is removed in the settings", async () => {
    const p = await pairDevice();
    const apps = [
      { package: "org.example.chat", category: "social", minutes: 5 },
    ];
    await send(p, [day(shiftDateKey(today(), -1), { appLevel: true, apps })]);
    expect(
      await getPrismaClient().screenTimeDay.count({
        where: { appsEncrypted: { not: null } },
      }),
    ).toBe(1);
    const removed = await callRoute(deleteDevice, {
      method: "DELETE",
      route: "/api/auth/me/devices/{id}",
      params: { id: p.deviceId },
      auth: p.session,
    });
    expect(removed.status).toBe(200);
    const rows = await getPrismaClient().screenTimeDay.findMany({
      where: { userId: p.userId },
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.appsEncrypted).toBeNull();
  });

  it("leaves out a day whose screen time was deleted, and a day from a clock far ahead", async () => {
    const p = await pairDevice();
    const yesterday = shiftDateKey(today(), -1);
    const res = await send(p, [
      day(yesterday),
      day(today(), {
        partial: true,
        computedAt: new Date(Date.now() + 3 * 86_400_000).toISOString(),
      }),
    ]);
    expect(res.data.results[1]).toMatchObject({
      status: "skipped",
      reason: "out_of_range",
    });
    await getPrismaClient().measurement.updateMany({
      where: { userId: p.userId, type: "SCREEN_TIME" },
      data: { deletedAt: new Date() },
    });
    const read = await callRoute<ScreenTimeResponse>(readScreenTime, {
      method: "GET",
      route: "/api/screen-time",
      auth: p.session,
    });
    expect(read.data.days).toEqual([]);
  });

  it("leaves a day whose screen time was deleted out of both backup files", async () => {
    const p = await pairDevice();
    const yesterday = shiftDateKey(today(), -1);
    const earlier = shiftDateKey(today(), -2);
    const apps = [
      { package: "org.example.gone", category: "social", minutes: 50 },
    ];
    await send(p, [
      day(earlier, { appLevel: true, apps }),
      day(yesterday, { appLevel: true, apps: [] }),
    ]);
    // The person deletes the earlier day's screen time.
    await getPrismaClient().measurement.updateMany({
      where: {
        userId: p.userId,
        type: "SCREEN_TIME",
        externalId: { endsWith: earlier },
      },
      data: { deletedAt: new Date() },
    });

    for (const purpose of ["portable-export", "disaster-recovery"] as const) {
      let json = "";
      await streamFullBackupJson(
        getPrismaClient(),
        p.userId,
        (chunk) => {
          json += chunk;
        },
        { purpose },
      );
      const file = JSON.parse(json) as {
        screenTimeDays: Array<{ day: string }>;
      };
      expect(
        file.screenTimeDays.map((d) => d.day),
        purpose,
      ).toEqual([yesterday]);
      expect(json, purpose).not.toContain("org.example.gone");
    }
  });

  it("keeps the days when a portable restore drops the figures' ids, in the view and the next export", async () => {
    const p = await pairDevice();
    const yesterday = shiftDateKey(today(), -1);
    await send(p, [day(yesterday)]);
    const exportOf = async () => {
      let json = "";
      await streamFullBackupJson(
        getPrismaClient(),
        p.userId,
        (chunk) => {
          json += chunk;
        },
        { purpose: "portable-export" },
      );
      return json;
    };
    const json = await exportOf();
    // A figure the account still holds keeps its id. Gone from the account,
    // it comes back from the file alone, which carries none.
    await getPrismaClient().measurement.deleteMany({
      where: { userId: p.userId },
    });
    const backup = await getPrismaClient().dataBackup.create({
      data: {
        userId: p.userId,
        type: "SCREEN_TIME_PORTABLE_IDS",
        data: await legacyStreamedBlobFrom(async (write) => {
          await write(json);
        }),
      },
      select: STORED_BACKUP_SELECT,
    });
    const restored = await restoreBackup({
      backup,
      actorUserId: p.userId,
      ipAddress: null,
      restoreInstanceSettings: false,
    });
    expect(restored).toMatchObject({ ok: true });
    // The portable file carries no external ids: the figures come back bare.
    const total = await getPrismaClient().measurement.findFirstOrThrow({
      where: { userId: p.userId, type: "SCREEN_TIME", deletedAt: null },
      select: { externalId: true },
    });
    expect(total.externalId).toBeNull();

    const read = await callRoute<ScreenTimeResponse>(readScreenTime, {
      method: "GET",
      route: "/api/screen-time",
      auth: p.session,
    });
    expect(read.data.days.map((d) => [d.day, d.totalMinutes])).toEqual([
      [yesterday, 180],
    ]);
    const again = JSON.parse(await exportOf()) as {
      screenTimeDays: Array<{ day: string }>;
    };
    expect(again.screenTimeDays.map((d) => d.day)).toEqual([yesterday]);
  });

  it("gives somebody who reads a shared record the day, never the app names", async () => {
    const p = await pairDevice();
    const yesterday = shiftDateKey(today(), -1);
    const apps = [
      { package: "org.example.chat", category: "social", minutes: 50 },
    ];
    await send(p, [day(yesterday, { appLevel: true, apps })]);
    const reader = await makeUser({ timezone: TZ });
    await makeGrant({ id: p.userId }, reader);
    const auth = await makeSession(reader);
    await switchSessionTo(auth.sessionId, p.userId);

    const read = await callRoute<ScreenTimeResponse>(readScreenTime, {
      method: "GET",
      route: "/api/screen-time",
      auth,
    });
    expect(read.status).toBe(200);
    expect(read.data.days).toHaveLength(1);
    expect(read.data.days[0]).toMatchObject({
      day: yesterday,
      totalMinutes: 180,
      apps: null,
    });
    expect(JSON.stringify(read.data)).not.toContain("org.example.chat");
  });

  it("reads an empty list for an account without screen time", async () => {
    const p = await pairDevice();
    const read = await callRoute<ScreenTimeResponse>(readScreenTime, {
      method: "GET",
      route: "/api/screen-time",
      auth: p.session,
    });
    expect(read.status).toBe(200);
    expect(screenTimeResponseSchema.parse(read.data)).toEqual({ days: [] });
  });

  it("goes with the account", async () => {
    const p = await pairDevice();
    await send(p, [
      day(shiftDateKey(today(), -1), { appLevel: true, apps: [] }),
    ]);
    expect(await getPrismaClient().screenTimeDay.count()).toBe(1);
    await getPrismaClient().user.delete({ where: { id: p.userId } });
    expect(await getPrismaClient().screenTimeDay.count()).toBe(0);
    expect(await figures(p.userId)).toHaveLength(0);
  });
});
