/**
 * What an integration keeps out of the sync (#1814), against a real Postgres:
 *
 *   - an ignored date range deletes, as the person's deletion, what the range
 *     already holds from that source and metric, and nothing else;
 *   - a provider write (the reconciler, Garmin's mode) drops a reading in the
 *     range and a metric switched off, re-scored or not, and writes the rest;
 *   - the bulk insert under the imports and the Health Connect write drop
 *     them too, Health Connect answering `skipped` / `excluded`;
 *   - `POST /api/measurements` drops a reading that names a synced source
 *     (410 `measurement.excluded` when nothing is left), while a hand entry
 *     is the person's own and always lands;
 *   - removing a rule lets new readings through again; what the range hid
 *     stays deleted;
 *   - the list answers the source's metrics with the rules, and another
 *     account's rule is 404.
 */
import { beforeEach, describe, expect, it } from "vitest";

import { dayBoundaryIso } from "@/components/measurements/list/list-model";
import { GET, POST } from "@/app/api/integrations/sync-exclusions/route";
import { DELETE } from "@/app/api/integrations/sync-exclusions/[id]/route";
import { POST as POST_MEASUREMENT } from "@/app/api/measurements/route";
import { insertNewMeasurementRows } from "@/lib/export/measurement-bulk-insert";
import { HealthConnectSink } from "@/lib/import/health-connect/sink";
import { syncExclusionBackupListSchema } from "@/lib/export/sync-exclusions-backup-schema";
import { reconcileExternalMeasurementsInChunks } from "@/lib/measurements/reconcile-in-chunks";
import { MAX_SYNC_EXCLUSIONS } from "@/lib/sync-exclusions/filter";

import { callRoute, type RouteAuth } from "../kit/call-route";
import { makeMeasurement, makeSession, makeUser } from "../kit/factories";
import { getPrismaClient, truncateAllTables } from "./setup";
import { whileDeleting } from "./write-while-deleting";

const prisma = getPrismaClient();
const ROUTE = "/api/integrations/sync-exclusions";
const FROM = "2026-06-10T00:00:00.000Z";
const TO = "2026-06-12T23:59:59.999Z";
const INSIDE = new Date("2026-06-11T03:00:00.000Z");
const OUTSIDE = new Date("2026-06-14T03:00:00.000Z");

beforeEach(() => truncateAllTables(prisma));

function add<T>(body: unknown, auth: RouteAuth) {
  return callRoute<T>(POST, { method: "POST", route: ROUTE, body, auth });
}

function garmin(
  userId: string,
  type: "SLEEP_DURATION" | "VO2_MAX",
  measuredAt: Date,
  value: number,
) {
  return reconcileExternalMeasurementsInChunks(
    prisma,
    [
      {
        userId,
        type,
        value,
        unit: type === "VO2_MAX" ? "mL/kg/min" : "minutes",
        source: "GARMIN",
        measuredAt,
        externalId: `garmin:${type}:${measuredAt.toISOString()}`,
        externalSourceVersion: null,
        sleepStage: null,
        deviceType: null,
      },
    ],
    { exactExternalMatch: "update" },
  );
}

describe("sync exclusions", () => {
  // The range the settings page sends for one picked day (#2279): on a device
  // elsewhere it used to reach hours into a neighbouring day and delete there.
  it.each(["Asia/Tokyo", "America/Los_Angeles"])(
    "deletes exactly the profile's day when the device is in %s",
    async (device) => {
      const zone = "Europe/Berlin";
      const user = await makeUser({ timezone: zone });
      const session = await makeSession(user);
      const at = async (iso: string) => {
        const row = await makeMeasurement(user, {
          type: "SLEEP_DURATION",
          value: 300,
          unit: "minutes",
          source: "GARMIN",
          externalId: `garmin:SLEEP_DURATION:${iso}`,
          measuredAt: new Date(iso),
        });
        return row.id;
      };
      // 11 June in Berlin runs from 22:00Z to 22:00Z.
      const before = await at("2026-06-10T21:59:59.999Z");
      const first = await at("2026-06-10T22:00:00.000Z");
      const last = await at("2026-06-11T21:59:59.999Z");
      const after = await at("2026-06-11T22:00:00.000Z");

      const suiteZone = process.env.TZ;
      process.env.TZ = device;
      const from = dayBoundaryIso("2026-06-11", "start", zone);
      const to = dayBoundaryIso("2026-06-11", "end", zone);
      process.env.TZ = suiteZone;

      const res = await add<{ hidden: number }>(
        { source: "GARMIN", type: "SLEEP_DURATION", from, to },
        session,
      );
      expect(res.data.hidden).toBe(2);
      const deleted = await prisma.measurement.findMany({
        where: { userId: user.id, deletedAt: { not: null } },
        select: { id: true },
      });
      expect(deleted.map((r) => r.id).sort()).toEqual([first, last].sort());
      expect(
        await prisma.measurement.count({
          where: { id: { in: [before, after] }, deletedAt: null },
        }),
      ).toBe(2);
    },
  );

  it("hides what an ignored range holds and keeps every later write of it out", async () => {
    const user = await makeUser();
    const session = await makeSession(user);
    const inRange = await makeMeasurement(user, {
      type: "SLEEP_DURATION",
      value: 300,
      unit: "minutes",
      source: "GARMIN",
      externalId: `garmin:SLEEP_DURATION:${INSIDE.toISOString()}`,
      measuredAt: INSIDE,
    });
    const otherSource = await makeMeasurement(user, {
      type: "SLEEP_DURATION",
      value: 420,
      unit: "minutes",
      source: "OURA",
      measuredAt: INSIDE,
    });
    const outside = await makeMeasurement(user, {
      type: "SLEEP_DURATION",
      value: 410,
      unit: "minutes",
      source: "GARMIN",
      measuredAt: OUTSIDE,
    });

    const res = await add<{ id: string; hidden: number }>(
      { source: "GARMIN", type: "SLEEP_DURATION", from: FROM, to: TO },
      session,
    );
    expect(res.status).toBe(201);
    expect(res.data.hidden).toBe(1);

    const hidden = await prisma.measurement.findUniqueOrThrow({
      where: { id: inRange.id },
    });
    expect(hidden.deletedAt).not.toBeNull();
    expect(hidden.deletedByPersonAt?.getTime()).toBe(
      hidden.deletedAt?.getTime(),
    );
    for (const id of [otherSource.id, outside.id]) {
      expect(
        (await prisma.measurement.findUniqueOrThrow({ where: { id } }))
          .deletedAt,
      ).toBeNull();
    }

    // Garmin sends the night again, then corrects it: neither lands.
    for (const value of [300, 290]) {
      const [verdict] = await garmin(user.id, "SLEEP_DURATION", INSIDE, value);
      expect(verdict?.status).toBe("excluded");
    }
    // A new night in the range is dropped too; one after it is written.
    const later = new Date("2026-06-12T02:00:00.000Z");
    expect(
      (await garmin(user.id, "SLEEP_DURATION", later, 380))[0]?.status,
    ).toBe("excluded");
    const after = new Date("2026-06-15T02:00:00.000Z");
    expect(
      (await garmin(user.id, "SLEEP_DURATION", after, 380))[0]?.status,
    ).toBe("inserted");

    // Removing the rule lets new readings through; the hidden one stays.
    const removed = await callRoute(DELETE, {
      method: "DELETE",
      route: `${ROUTE}/{id}`,
      params: { id: res.data.id },
      auth: session,
    });
    expect(removed.status).toBe(200);
    expect(
      (await garmin(user.id, "SLEEP_DURATION", later, 380))[0]?.status,
    ).toBe("inserted");
    const [again] = await garmin(user.id, "SLEEP_DURATION", INSIDE, 290);
    expect(again).toMatchObject({ status: "duplicate", tombstoned: true });
  });

  it("hides what a sync still adds to the range while it is being hidden", async () => {
    const user = await makeUser();
    const session = await makeSession(user);
    await makeMeasurement(user, {
      type: "PULSE",
      unit: "bpm",
      source: "GARMIN",
      measuredAt: INSIDE,
    });
    // Behind the row the walk has already passed.
    const res = await whileDeleting(
      { userId: user.id, measuredAt: new Date(INSIDE.getTime() - 3_600_000) },
      () =>
        add<{ hidden: number }>(
          { source: "GARMIN", type: "PULSE", from: FROM, to: TO },
          session,
        ),
    );
    expect(res.data.hidden).toBe(2);
    expect(await prisma.measurement.count({ where: { deletedAt: null } })).toBe(
      0,
    );
  });

  it("takes the intraday profile of every day an ignored range touches", async () => {
    const user = await makeUser();
    const session = await makeSession(user);
    const profile = (
      type: "ACTIVITY_STEPS" | "FLIGHTS_CLIMBED",
      dateKey: string,
      timezone: string,
    ) =>
      prisma.intradayCumulativeProfile.create({
        data: {
          userId: user.id,
          type,
          dateKey,
          timezone,
          hourlyCumulative: Array.from({ length: 24 }, (_, h) => h * 10),
          dayTotal: 230,
          sampleCount: 24,
        },
        select: { id: true },
      });
    const before = await profile("ACTIVITY_STEPS", "2026-06-09", "UTC");
    const inside = await profile("ACTIVITY_STEPS", "2026-06-11", "UTC");
    // Its local day starts at 22:00 UTC on the range's last day.
    const edge = await profile("ACTIVITY_STEPS", "2026-06-13", "Europe/Berlin");
    const after = await profile("ACTIVITY_STEPS", "2026-06-14", "UTC");
    const otherMetric = await profile("FLIGHTS_CLIMBED", "2026-06-11", "UTC");

    const res = await add(
      { source: "APPLE_HEALTH", type: "ACTIVITY_STEPS", from: FROM, to: TO },
      session,
    );
    expect(res.status).toBe(201);

    const left = await prisma.intradayCumulativeProfile.findMany({
      where: { userId: user.id },
      select: { id: true },
    });
    expect(left.map((r) => r.id).sort()).toEqual(
      [before.id, after.id, otherMetric.id].sort(),
    );
    expect(left.map((r) => r.id)).not.toContain(inside.id);
    expect(left.map((r) => r.id)).not.toContain(edge.id);
  });

  it("drops a metric switched off from every write path, keeping what is stored", async () => {
    const user = await makeUser();
    const session = await makeSession(user);
    const stored = await makeMeasurement(user, {
      type: "VO2_MAX",
      value: 44,
      unit: "mL/kg/min",
      source: "HEALTH_CONNECT",
      externalId: "hc:vo2-old",
      measuredAt: OUTSIDE,
    });
    const res = await add<{ id: string; hidden: number }>(
      { source: "HEALTH_CONNECT", type: "VO2_MAX" },
      session,
    );
    expect(res.status).toBe(201);
    expect(res.data.hidden).toBe(0);
    expect(
      (await prisma.measurement.findUniqueOrThrow({ where: { id: stored.id } }))
        .deletedAt,
    ).toBeNull();

    // The bulk insert under the imports.
    const inserted = await insertNewMeasurementRows(prisma, [
      {
        userId: user.id,
        type: "VO2_MAX",
        value: 45,
        unit: "mL/kg/min",
        source: "HEALTH_CONNECT",
        measuredAt: INSIDE,
        externalId: "hc:vo2-new",
        externalSourceVersion: null,
        sleepStage: null,
        deviceType: null,
      },
      {
        userId: user.id,
        type: "VO2_MAX",
        value: 45,
        unit: "mL/kg/min",
        source: "GARMIN",
        measuredAt: INSIDE,
        externalId: "garmin:vo2-new",
        externalSourceVersion: null,
        sleepStage: null,
        deviceType: null,
      },
    ]);
    expect(inserted.map((row) => row.externalId)).toEqual(["garmin:vo2-new"]);

    // The Health Connect write answers it.
    const sink = new HealthConnectSink(prisma, user.id, "sync");
    const outcomes = await sink.writeRows(
      [
        {
          type: "VO2_MAX",
          value: 46,
          measuredAt: INSIDE,
          externalId: "hc:vo2-old",
          sleepStage: null,
          deviceType: null,
        },
      ],
      { sameReadingCheck: false, hourlyPulse: false },
    );
    expect(outcomes[0]).toEqual({ status: "skipped", reason: "excluded" });
    // The stored reading with that id is not touched either.
    expect(
      (await prisma.measurement.findUniqueOrThrow({ where: { id: stored.id } }))
        .value,
    ).toBe(44);

    // Switching it off twice keeps one rule.
    const twice = await add<{ id: string }>(
      { source: "HEALTH_CONNECT", type: "VO2_MAX" },
      session,
    );
    expect(twice.status).toBe(200);
    expect(twice.data.id).toBe(res.data.id);
  });

  it("keeps a singly posted Apple Health reading out, and lets a hand entry in", async () => {
    const user = await makeUser();
    const session = await makeSession(user);
    const res = await add<{ id: string }>(
      { source: "APPLE_HEALTH", type: "PULSE", from: FROM, to: TO },
      session,
    );
    expect(res.status).toBe(201);

    const post = (body: unknown) =>
      callRoute<unknown[]>(POST_MEASUREMENT, {
        method: "POST",
        route: "/api/measurements",
        body,
        auth: session,
      });
    const reading = (source: "APPLE_HEALTH" | "MANUAL", at: Date) => ({
      type: "PULSE",
      value: 61,
      measuredAt: at.toISOString(),
      source,
    });

    const single = await post(reading("APPLE_HEALTH", INSIDE));
    expect(single.status).toBe(410);
    expect(single.meta).toMatchObject({
      errorCode: "measurement.excluded",
      reason: "excluded",
    });

    // The array arm leaves the kept-out reading out and writes the rest.
    const array = await post([
      reading("APPLE_HEALTH", INSIDE),
      reading("APPLE_HEALTH", OUTSIDE),
    ]);
    expect(array.status).toBe(201);
    expect(array.data).toHaveLength(1);
    const onlyInside = await post([reading("APPLE_HEALTH", INSIDE)]);
    expect(onlyInside.status).toBe(410);

    const manual = await post(reading("MANUAL", INSIDE));
    expect(manual.status).toBe(201);

    const rows = await prisma.measurement.findMany({
      where: { userId: user.id, type: "PULSE" },
      select: { source: true, measuredAt: true },
      orderBy: { measuredAt: "asc" },
    });
    expect(rows).toEqual([
      { source: "MANUAL", measuredAt: INSIDE },
      { source: "APPLE_HEALTH", measuredAt: OUTSIDE },
    ]);
  });

  it("keeps one rule from two quick identical adds", async () => {
    const user = await makeUser();
    const session = await makeSession(user);
    const range = { source: "GARMIN", type: "VO2_MAX", from: FROM, to: TO };
    const off = { source: "GARMIN", type: "VO2_MAX" };
    const answers = await Promise.all([
      add<{ id: string }>(range, session),
      add<{ id: string }>(range, session),
      add<{ id: string }>(off, session),
      add<{ id: string }>(off, session),
    ]);
    expect(answers.map((a) => a.status).sort()).toEqual([200, 200, 201, 201]);
    expect(answers[0]!.data.id).toBe(answers[1]!.data.id);
    expect(answers[2]!.data.id).toBe(answers[3]!.data.id);
    expect(await prisma.syncExclusion.count()).toBe(2);
  });

  it("refuses a rule past the bound, and a backup past it", async () => {
    const user = await makeUser();
    const session = await makeSession(user);
    const start = Date.parse(FROM);
    await prisma.syncExclusion.createMany({
      data: Array.from({ length: MAX_SYNC_EXCLUSIONS }, (_, i) => ({
        userId: user.id,
        source: "GARMIN" as const,
        type: "VO2_MAX" as const,
        fromAt: new Date(start + i * 86_400_000),
        toAt: new Date(start + i * 86_400_000 + 3_600_000),
      })),
    });
    const refused = await add(
      { source: "GARMIN", type: "SLEEP_DURATION" },
      session,
    );
    expect(refused.status).toBe(409);
    expect(refused.meta).toMatchObject({
      errorCode: "integrations.sync-exclusions.limit_reached",
    });
    expect(await prisma.syncExclusion.count()).toBe(MAX_SYNC_EXCLUSIONS);

    const rule = {
      source: "GARMIN",
      type: "VO2_MAX",
      fromAt: null,
      toAt: null,
    };
    const list = (n: number) => Array.from({ length: n }, () => rule);
    expect(
      syncExclusionBackupListSchema.safeParse(list(MAX_SYNC_EXCLUSIONS))
        .success,
    ).toBe(true);
    expect(
      syncExclusionBackupListSchema.safeParse(list(MAX_SYNC_EXCLUSIONS + 1))
        .success,
    ).toBe(false);
  });

  it("lists the source's metrics with the rules, and keeps other accounts out", async () => {
    const user = await makeUser();
    const session = await makeSession(user);
    await makeMeasurement(user, {
      type: "PULSE",
      value: 61,
      unit: "bpm",
      source: "GARMIN",
      measuredAt: OUTSIDE,
    });
    const rule = await add<{ id: string }>(
      { source: "GARMIN", type: "VO2_MAX" },
      session,
    );

    const list = await callRoute<{
      types: string[];
      rules: Array<{ id: string; type: string; from: null; to: null }>;
    }>(GET, {
      method: "GET",
      route: ROUTE,
      query: { source: "GARMIN" },
      auth: session,
    });
    expect(list.status).toBe(200);
    expect(list.data.types).toEqual(["PULSE", "VO2_MAX"]);
    expect(list.data.rules).toEqual([
      { id: rule.data.id, type: "VO2_MAX", from: null, to: null },
    ]);

    const stranger = await makeSession(await makeUser());
    const foreign = await callRoute(DELETE, {
      method: "DELETE",
      route: `${ROUTE}/{id}`,
      params: { id: rule.data.id },
      auth: stranger,
    });
    expect(foreign.status).toBe(404);
    expect(await prisma.syncExclusion.count()).toBe(1);
  });
});
