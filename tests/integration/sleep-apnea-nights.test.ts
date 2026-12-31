/**
 * The four figures of a sleep apnea device, through the paths a value can
 * take: typed in, posted by a bridge with its narrow token, and read from a
 * file. Each night holds one value per figure and source, a night nobody sent
 * stays unknown, and no path hands them to a model.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { GET as analytics } from "@/app/api/analytics/route";
import { GET as exportJson } from "@/app/api/export/route";
import { GET as observations } from "@/app/api/fhir/Observation/route";
import { POST as importCsv } from "@/app/api/import/csv/route";
import { POST as importJson } from "@/app/api/import/route";
import {
  DELETE as deleteOne,
  PUT as editOne,
} from "@/app/api/measurements/[id]/route";
import { POST as deleteMatching } from "@/app/api/measurements/delete-matching/route";
import { GET as list, POST as create } from "@/app/api/measurements/route";
import type { User } from "@/generated/prisma/client";
import { buildFullBackupPayload } from "@/lib/export/full-backup-payload";
import { settleBackgroundTasks } from "@/lib/logging/background-tasks";
import { MEASUREMENTS_WRITE_SCOPE } from "@/lib/measurements/scopes";
import { FHIR_READ_SCOPE } from "@/lib/fhir/rest";
import { PAP_TYPES } from "@/lib/sleep/pap-nights";

import { callRoute, type RouteAuth } from "../kit/call-route";
import { makeSession, makeToken, makeUser } from "../kit/factories";
import { cookieJar } from "./mock-next-headers";
import { getPrismaClient, truncateAllTables } from "./setup";

const prisma = getPrismaClient();
const TZ = "Europe/Berlin";
let user: User;
let web: RouteAuth;
let bridge: RouteAuth;

beforeEach(async () => {
  await truncateAllTables(prisma);
  cookieJar.clear();
  user = await makeUser({ timezone: TZ });
  web = await makeSession(user);
  bridge = await makeToken(user, { permissions: [MEASUREMENTS_WRITE_SCOPE] });
});

afterAll(async () => {
  await settleBackgroundTasks();
  await truncateAllTables(prisma);
});

const post = (auth: RouteAuth, body: unknown) =>
  callRoute<{ id: string; value: number }>(create, {
    method: "POST",
    route: "/api/measurements",
    body,
    auth,
  });

const rows = (where: object = {}) =>
  prisma.measurement.findMany({
    where: { userId: user.id, deletedAt: null, ...where },
    orderBy: [{ measuredAt: "asc" }, { type: "asc" }],
    select: {
      type: true,
      value: true,
      unit: true,
      source: true,
      externalId: true,
    },
  });

const night = (at: string, usage: number) => [
  { type: "PAP_USAGE", value: usage, measuredAt: at },
  { type: "PAP_AHI", value: 2.4, measuredAt: at },
  { type: "PAP_LEAK", value: 10.7, measuredAt: at },
  { type: "PAP_PRESSURE", value: 9.8, measuredAt: at },
];

describe("a night sent by a bridge", () => {
  it("is one value per figure, however often it is sent", async () => {
    const first = await post(bridge, night("2026-12-20T05:40:00Z", 400));
    expect(first.status).toBe(201);
    // Sent again with another end, as a device does once it has synced.
    const again = await post(bridge, night("2026-12-20T06:10:00Z", 430));
    expect(again.status).toBe(200);

    expect(await rows()).toEqual(
      [
        ["PAP_USAGE", 430, "minutes"],
        ["PAP_AHI", 2.4, "events/h"],
        ["PAP_LEAK", 10.7, "L/min"],
        ["PAP_PRESSURE", 9.8, "cmH2O"],
      ].map(([type, value, unit]) => ({
        type,
        value,
        unit,
        source: "EXTERNAL",
        externalId: "pap-night:2026-12-20",
      })),
    );
  });

  it("keeps two nights apart and leaves the night between them unknown", async () => {
    await post(bridge, night("2026-12-20T05:40:00Z", 400));
    await post(bridge, night("2026-12-22T05:40:00Z", 420));
    const usage = await rows({ type: "PAP_USAGE" });
    expect(usage.map((r) => [r.externalId, r.value])).toEqual([
      ["pap-night:2026-12-20", 400],
      ["pap-night:2026-12-22", 420],
    ]);
    const summary = await callRoute<{
      summaries: Record<string, { count: number; mean: number }>;
    }>(analytics, {
      method: "GET",
      route: "/api/analytics",
      query: { slice: "summaries" },
      auth: web,
    });
    // Two nights, not three with a zero.
    expect(summary.data.summaries.PAP_USAGE).toMatchObject({
      count: 2,
      mean: 410,
    });
  });

  it("moves the day's rollup along when the end crosses midnight UTC", async () => {
    // 00:30 in Berlin, still the day before in UTC.
    await post(bridge, {
      type: "PAP_USAGE",
      value: 60,
      measuredAt: "2026-12-19T23:30:00Z",
    });
    await post(bridge, {
      type: "PAP_USAGE",
      value: 420,
      measuredAt: "2026-12-20T06:00:00Z",
    });
    const days = await prisma.measurementRollup.findMany({
      where: { userId: user.id, type: "PAP_USAGE", granularity: "DAY" },
      select: { bucketStart: true, mean: true },
    });
    expect(
      days.map((d) => [d.bucketStart.toISOString().slice(0, 10), d.mean]),
    ).toEqual([["2026-12-20", 420]]);
  });

  it("stays deleted when the person deleted it, and comes back by hand", async () => {
    const body = {
      type: "PAP_AHI",
      value: 3,
      measuredAt: "2026-12-20T05:40:00Z",
    };
    const sent = await post(bridge, body);
    await callRoute(deleteOne, {
      method: "DELETE",
      route: "/api/measurements/{id}",
      params: { id: sent.data.id },
      auth: web,
    });
    expect((await post(bridge, body)).status).toBe(409);
    expect(await rows()).toEqual([]);

    const typed = await post(web, body);
    expect(typed.status).toBe(201);
    await callRoute(deleteOne, {
      method: "DELETE",
      route: "/api/measurements/{id}",
      params: { id: typed.data.id },
      auth: web,
    });
    expect((await post(web, { ...body, value: 4 })).status).toBe(201);
    expect((await rows()).map((r) => [r.source, r.value])).toEqual([
      ["MANUAL", 4],
    ]);
  });
});

describe("a night typed in", () => {
  it("replaces its value when the same night is entered again", async () => {
    const at = "2026-12-20T07:00:00Z";
    const a = await post(web, { type: "PAP_AHI", value: 2, measuredAt: at });
    const b = await post(web, {
      type: "PAP_AHI",
      value: 2.6,
      measuredAt: "2026-12-20T19:00:00Z",
    });
    expect([a.status, b.status]).toEqual([201, 200]);
    expect(b.data.id).toBe(a.data.id);
    expect((await rows()).map((r) => r.value)).toEqual([2.6]);
  });

  it("says per figure whether another value was there before", async () => {
    // The entry form offers Undo, which deletes, only for a save without one.
    const at = "2026-12-20T07:00:00Z";
    const versions = (answer: { data: unknown }) =>
      (answer.data as Array<{ syncVersion: number }>).map(
        (row) => row.syncVersion,
      );
    const [usage, ...rest] = night(at, 400);
    expect(versions(await post(web, [usage]))).toEqual([1]);
    expect(versions(await post(web, [usage, ...rest]))).toEqual([1, 1, 1, 1]);
    // The version counts changes: the same value again is none.
    expect(versions(await post(web, night(at, 430)))).toEqual([2, 1, 1, 1]);
  });

  it("moves to the night its edited time names, unless that one is taken", async () => {
    const a = await post(web, {
      type: "PAP_AHI",
      value: 2,
      measuredAt: "2026-12-20T07:00:00Z",
    });
    const edit = (measuredAt: string) =>
      callRoute(editOne, {
        method: "PUT",
        route: "/api/measurements/{id}",
        params: { id: a.data.id },
        body: { measuredAt },
        auth: web,
      });
    expect((await edit("2026-12-21T07:00:00Z")).status).toBe(200);
    expect((await rows()).map((r) => r.externalId)).toEqual([
      "pap-night:2026-12-21",
    ]);
    await post(web, {
      type: "PAP_AHI",
      value: 5,
      measuredAt: "2026-12-22T07:00:00Z",
    });
    expect((await edit("2026-12-22T09:00:00Z")).status).toBe(409);
  });

  it("refuses a value no device shows", async () => {
    const res = await post(web, {
      type: "PAP_PRESSURE",
      value: 100,
      measuredAt: "2026-12-20T07:00:00Z",
    });
    expect(res.status).toBe(422);
  });
});

describe("a night read from a file", () => {
  it("from a CSV, in the device's units, stays one value over two uploads", async () => {
    const csv = (usage: string) =>
      [
        "type,value,unit,measuredAt",
        `PAP_USAGE,${usage},h,2026-12-20T06:30:00+01:00`,
        "PAP_PRESSURE,10,hPa,2026-12-20T06:30:00+01:00",
        "PAP_AHI,1.9,/h,2026-12-20T06:30:00+01:00",
        // The same night a second time in one file: the later line wins.
        "PAP_AHI,2.1,/h,2026-12-20T07:30:00+01:00",
      ].join("\n");
    const upload = (text: string) =>
      callRoute<{ inserted: number; updated: number }>(importCsv, {
        method: "POST",
        route: "/api/import/csv",
        text,
        headers: { "content-type": "text/csv" },
        auth: web,
      });
    expect((await upload(csv("7.5"))).data).toMatchObject({
      inserted: 3,
      updated: 1,
    });
    await upload(csv("7"));
    expect(
      Object.fromEntries((await rows()).map((r) => [r.type, r.value])),
    ).toEqual({ PAP_USAGE: 420, PAP_PRESSURE: 10.2, PAP_AHI: 2.1 });
  });

  it("comes back once from the account's own export, into itself and into a new account", async () => {
    await post(web, night("2026-12-20T05:40:00Z", 400));
    const file = await callRoute<unknown>(exportJson, {
      method: "GET",
      route: "/api/export",
      query: { format: "json", type: "all" },
      auth: web,
    });
    const upload = (auth: RouteAuth) =>
      callRoute<{ measurements: number; skipped: number }>(importJson, {
        method: "POST",
        route: "/api/import",
        body: file.body,
        auth,
      });
    expect((await upload(web)).data).toMatchObject({
      measurements: 0,
      skipped: 4,
    });
    expect(await rows()).toHaveLength(4);

    const other = await makeUser({ timezone: TZ });
    const otherWeb = await makeSession(other);
    await upload(otherWeb);
    await upload(otherWeb);
    const theirs = await prisma.measurement.findMany({
      where: { userId: other.id },
    });
    expect(theirs).toHaveLength(4);
    expect(new Set(theirs.map((r) => r.externalId))).toEqual(
      new Set(["pap-night:2026-12-20"]),
    );
  });

  it("is in the backup with its night", async () => {
    await post(web, night("2026-12-20T05:40:00Z", 400));
    const { payload } = await buildFullBackupPayload(prisma, user.id, {
      purpose: "disaster-recovery",
    });
    const saved = payload.measurements as {
      type: string;
      externalId: string;
    }[];
    expect(saved.map((m) => [m.type, m.externalId]).sort()).toEqual(
      ["PAP_AHI", "PAP_LEAK", "PAP_PRESSURE", "PAP_USAGE"].map((type) => [
        type,
        "pap-night:2026-12-20",
      ]),
    );
  });
});

describe("who reads the figures", () => {
  it("an app without the names gets them only when asked by type", async () => {
    await post(web, night("2026-12-20T05:40:00Z", 400));
    const app = await makeToken(user);
    type Page = { measurements: { type: string }[]; meta: { total: number } };
    const read = async (
      auth: RouteAuth,
      query: Record<string, string> = {},
      kinds?: string,
    ) =>
      (
        await callRoute<Page>(list, {
          method: "GET",
          route: "/api/measurements",
          query,
          auth,
          headers: kinds ? { "X-HealthLog-Hero-Item-Kinds": kinds } : {},
        })
      ).data;
    expect((await read(app)).meta.total).toBe(0);
    expect((await read(app, {}, "sleep.pap-nights")).meta.total).toBe(4);
    expect((await read(app, { type: "PAP_AHI" })).meta.total).toBe(1);
    expect((await read(web)).meta.total).toBe(4);
  });

  it("an app that was not shown them does not delete them with a filter", async () => {
    await post(web, night("2026-12-20T05:40:00Z", 400));
    const app = await makeToken(user);
    const preview = async (kinds?: string) =>
      (
        await callRoute<{ count: number }>(deleteMatching, {
          method: "POST",
          route: "/api/measurements/delete-matching",
          body: { sourceEq: "MANUAL", preview: true },
          auth: app,
          headers: kinds ? { "X-HealthLog-Hero-Item-Kinds": kinds } : {},
        })
      ).data.count;
    expect(await preview()).toBe(0);
    expect(await preview("sleep.pap-nights")).toBe(4);
  });

  it("FHIR carries them once the person released them, usage and index by LOINC, leak and pressure in words", async () => {
    await post(web, night("2026-12-20T05:40:00Z", 400));
    const reader = await makeToken(user, { permissions: [FHIR_READ_SCOPE] });
    const seen = async () => {
      const res = await callRoute(observations, {
        method: "GET",
        route: "/api/fhir/Observation",
        query: { date: "ge2026-12-01", _count: "100" },
        auth: reader,
      });
      const bundle = res.body as {
        entry?: Array<{
          resource: {
            code: { text?: string; coding?: Array<{ code: string }> };
            valueQuantity?: { value: number; code?: string };
          };
        }>;
      };
      return (bundle.entry ?? []).map(({ resource: r }) => [
        r.code.coding?.[0]?.code ?? r.code.text,
        r.valueQuantity?.value,
        r.valueQuantity?.code,
      ]);
    };
    // A report part nobody ticked stays home.
    expect(await seen()).toEqual([]);

    await prisma.user.update({
      where: { id: user.id },
      data: {
        reportSelectionJson: {
          v: 2,
          leaves: [...PAP_TYPES],
          format: "pdf",
          rangeDays: 90,
          includeCharts: false,
        },
      },
    });
    const released = await seen();
    expect(released).toHaveLength(4);
    expect(released).toEqual(
      expect.arrayContaining([
        ["69988-4", 400, "min"],
        ["69990-0", 2.4, "{events}/h"],
        ["Leak reported by the positive airway pressure device", 10.7, "L/min"],
        [
          "Pressure reported by the positive airway pressure device",
          9.8,
          "cm[H2O]",
        ],
      ]),
    );
  });
});
