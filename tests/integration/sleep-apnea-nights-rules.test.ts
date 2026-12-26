/**
 * What a sleep apnea night keeps when it is written again: the person's note
 * and correction, its night after a change of the account's time zone, the
 * other values of an array when one was deleted. And that two sources of one
 * night are one night on every surface, by the person's source order.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { GET as analytics } from "@/app/api/analytics/route";
import { GET as dayView } from "@/app/api/day/[date]/route";
import { POST as importCsv } from "@/app/api/import/csv/route";
import { POST as importJson } from "@/app/api/import/route";
import {
  DELETE as deleteOne,
  PUT as editOne,
} from "@/app/api/measurements/[id]/route";
import { POST as undoDelete } from "@/app/api/measurements/restore/route";
import { POST as create } from "@/app/api/measurements/route";
import type { Prisma, User } from "@/generated/prisma/client";
import { encrypt } from "@/lib/crypto";
import { readNote } from "@/lib/crypto/note-cipher";
import { collectDoctorReportData } from "@/lib/doctor-report/collect";
import { buildFullBackupPayload } from "@/lib/export/full-backup-payload";
import { settleBackgroundTasks } from "@/lib/logging/background-tasks";
import { createManagedProfile } from "@/lib/managed-profiles/create";
import { readDailySeries } from "@/lib/measurements/daily-series-read";
import { MEASUREMENTS_WRITE_SCOPE } from "@/lib/measurements/scopes";
import { selectionFromLeaves } from "@/lib/report-selection/selection";
import { invalidateUserTimezone } from "@/lib/tz/resolver";
import { parseBackupPayload } from "@/lib/validations/backup";
import { DEFAULT_SOURCE_PRIORITY } from "@/lib/validations/source-priority";

import { callRoute, type RouteAuth } from "../kit/call-route";
import { makeGrant, makeSession, makeToken, makeUser } from "../kit/factories";
import { cookieJar, headerJar } from "./mock-next-headers";
import { POST as restoreBackup } from "./restore-job-driver";
import { getPrismaClient, switchSessionTo, truncateAllTables } from "./setup";

const prisma = getPrismaClient();
let user: User;
let web: RouteAuth;
let bridge: RouteAuth;

beforeEach(async () => {
  await truncateAllTables(prisma);
  cookieJar.clear();
  headerJar.clear();
  user = await makeUser({ timezone: "Europe/Berlin" });
  web = await makeSession(user);
  bridge = await makeToken(user, { permissions: [MEASUREMENTS_WRITE_SCOPE] });
});

afterAll(async () => {
  await settleBackgroundTasks();
  await truncateAllTables(prisma);
});

/** The account moves; the zone is cached for a minute, so the cache goes too. */
async function moveTo(timezone: string): Promise<void> {
  await prisma.user.update({ where: { id: user.id }, data: { timezone } });
  invalidateUserTimezone(user.id);
}

const post = <T = { id: string; value: number }>(
  auth: RouteAuth,
  body: unknown,
) =>
  callRoute<T>(create, {
    method: "POST",
    route: "/api/measurements",
    body,
    auth,
  });

const edit = (auth: RouteAuth, id: string, body: object) =>
  callRoute<{ value: number }>(editOne, {
    method: "PUT",
    route: "/api/measurements/{id}",
    params: { id },
    body,
    auth,
  });

const remove = (auth: RouteAuth, id: string) =>
  callRoute(deleteOne, {
    method: "DELETE",
    route: "/api/measurements/{id}",
    params: { id },
    auth,
  });

const uploadCsv = (lines: string[]) =>
  callRoute<{ inserted: number; updated: number; skipped: number }>(importCsv, {
    method: "POST",
    route: "/api/import/csv",
    text: ["type,value,unit,measuredAt", ...lines].join("\n"),
    headers: { "content-type": "text/csv" },
    auth: web,
  });

const usage = (measuredAt: string, value: number, extra: object = {}) => ({
  type: "PAP_USAGE",
  value,
  measuredAt,
  ...extra,
});

/** The live rows as `[instant, value]`, and that no night stands twice. */
async function live(
  where: object = {},
): Promise<Array<[instant: string, value: number]>> {
  const found = await prisma.measurement.findMany({
    where: { userId: user.id, deletedAt: null, ...where },
    orderBy: { measuredAt: "asc" },
  });
  return found.map((r) => [r.measuredAt.toISOString().slice(0, 16), r.value]);
}

async function noteOf(id: string): Promise<string | null> {
  const row = await prisma.measurement.findUniqueOrThrow({ where: { id } });
  return readNote(row.notesEncrypted, row.notes);
}

describe("what the person wrote on a night", () => {
  it("keeps its note when a script sends the night again", async () => {
    const sent = await post(bridge, usage("2026-12-20T05:40:00Z", 400));
    await edit(web, sent.data.id, { notes: "New mask" });

    await post(bridge, usage("2026-12-20T05:40:00Z", 410));
    expect(await noteOf(sent.data.id)).toBe("New mask");
    await post(
      bridge,
      usage("2026-12-20T05:40:00Z", 420, { notes: "from the script" }),
    );
    expect(await noteOf(sent.data.id)).toBe("New mask");
    expect(await live()).toEqual([["2026-12-20T05:40", 420]]);
  });

  it("keeps its note when the night is typed in again without one, and takes a new one", async () => {
    const first = await post(
      web,
      usage("2026-12-20T05:40:00Z", 400, { notes: "New mask" }),
    );
    await post(web, usage("2026-12-20T06:00:00Z", 410));
    expect(await noteOf(first.data.id)).toBe("New mask");
    await post(web, usage("2026-12-20T06:00:00Z", 410, { notes: "Cold" }));
    expect(await noteOf(first.data.id)).toBe("Cold");
  });

  it("starts without the old note when a deleted night is typed in again", async () => {
    const first = await post(
      web,
      usage("2026-12-20T05:40:00Z", 400, { notes: "New mask" }),
    );
    await remove(web, first.data.id);
    const again = await post(web, usage("2026-12-20T05:40:00Z", 410));
    expect(again.data.id).toBe(first.data.id);
    expect(await noteOf(first.data.id)).toBeNull();
  });

  it("keeps its corrected value when a script sends the night again", async () => {
    const sent = await post(bridge, usage("2026-12-20T05:40:00Z", 400));
    expect((await edit(web, sent.data.id, { value: 380 })).status).toBe(200);

    const again = await post(bridge, usage("2026-12-20T06:10:00Z", 430));
    expect(again.status).toBe(200);
    // The answer is the row as it stands, so the script sees what counts.
    expect(again.data).toMatchObject({ id: sent.data.id, value: 380 });
    expect(await live()).toEqual([["2026-12-20T05:40", 380]]);
  });

  it("does not count a note as a correction of the value", async () => {
    const sent = await post(bridge, usage("2026-12-20T05:40:00Z", 400));
    await edit(web, sent.data.id, { notes: "New mask", value: 400 });
    await post(bridge, usage("2026-12-20T05:40:00Z", 430));
    expect(await live()).toEqual([["2026-12-20T05:40", 430]]);
  });
});

describe("what a write-only token is answered", () => {
  const AT = "2026-12-20T05:40:00Z";
  const kept = [
    { index: 0, type: "PAP_USAGE", reason: "corrected_in_healthlog" },
  ];

  it("is what it sent, never the stored note or value", async () => {
    const other = await makeToken(user, {
      permissions: [MEASUREMENTS_WRITE_SCOPE],
    });
    const sent = await post(bridge, usage(AT, 400));
    await edit(web, sent.data.id, { notes: "private note" });

    const again = await post(bridge, usage(AT, 410));
    expect(again.meta?.kept).toBeUndefined();
    expect(JSON.stringify(again)).not.toContain("private note");

    // Corrected and moved within the night: a guess by another token at
    // another minute learns neither the value, the instant nor the note.
    await edit(web, sent.data.id, {
      value: 377,
      measuredAt: "2026-12-20T06:11:00Z",
    });
    for (const auth of [bridge, other]) {
      const guess = await post(auth, usage("2026-12-20T09:00:00Z", 1));
      expect(guess.status).toBe(200);
      expect(guess.data).toEqual({
        id: sent.data.id,
        type: "PAP_USAGE",
        value: 1,
        unit: "minutes",
        measuredAt: "2026-12-20T09:00:00.000Z",
        source: "EXTERNAL",
        notes: null,
        glucoseContext: null,
        deviceType: null,
      });
      expect(guess.meta).toMatchObject({ kept });
      const array = await post<unknown[]>(auth, [
        usage("2026-12-20T09:00:00Z", 1, { notes: "from the script" }),
      ]);
      expect(array.data).toEqual([{ ...guess.data, notes: "from the script" }]);
      expect(array.meta).toMatchObject({ kept });
    }
    expect(await live()).toEqual([["2026-12-20T06:11", 377]]);
  });

  it("does not come out of the replay of a request either", async () => {
    const sent = await post(bridge, usage(AT, 400));
    await edit(web, sent.data.id, { value: 377, notes: "private note" });
    const replay = () =>
      callRoute(create, {
        method: "POST",
        route: "/api/measurements",
        body: usage(AT, 400),
        headers: { "idempotency-key": "night-2026-12-20" },
        auth: bridge,
      });
    for (const res of [await replay(), await replay()]) {
      expect(res.data).toMatchObject({ value: 400, notes: null });
      expect(res.meta).toMatchObject({ kept });
    }
  });

  it("stays the stored row for the person's own session", async () => {
    await post(web, usage(AT, 400, { notes: "New mask" }));
    const again = await post(web, usage(AT, 410));
    expect(again.data).toMatchObject({
      value: 410,
      notes: "New mask",
      timeZone: "Europe/Berlin",
    });
  });
});

describe("a night sent while the person changes it", () => {
  const AT = "2026-12-20T05:40:00Z";

  /** Send the night while `change` is written but not committed yet. */
  async function sendDuring(change: Prisma.MeasurementUpdateInput) {
    const { data } = await post(bridge, usage(AT, 400));
    let sending!: ReturnType<typeof post>;
    await prisma.$transaction(
      async (tx) => {
        await tx.measurement.update({ where: { id: data.id }, data: change });
        sending = post(bridge, usage(AT, 430));
        // Until the script's write waits for this row.
        for (;;) {
          const [{ waiting }] = await prisma.$queryRaw<
            Array<{ waiting: number }>
          >`SELECT count(*)::int AS waiting FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`;
          if (waiting > 0) break;
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
      },
      { timeout: 20_000 },
    );
    return sending;
  }

  it("does not write over a correction", async () => {
    const res = await sendDuring({ value: 380, recordingMethod: "MANUAL" });
    expect(res.status).toBe(200);
    expect(await live()).toEqual([["2026-12-20T05:40", 380]]);
  });

  it("does not bring a deleted night back", async () => {
    const res = await sendDuring({ deletedAt: new Date() });
    expect(res.status).toBe(409);
    expect(await live()).toEqual([]);
  });
});

describe("a night after the account's time zone changed", () => {
  // 23:30 and 22:15 in New York, so both nights lie on another day there.
  const FIRST = "2026-12-19T04:30:00Z";
  const SECOND = "2026-12-20T03:15:00Z";

  it("is the same night when a script sends it again", async () => {
    await post(bridge, usage(FIRST, 300));
    await post(bridge, usage(SECOND, 420));
    await moveTo("America/New_York");

    expect((await post(bridge, usage(SECOND, 425))).status).toBe(200);
    expect((await post(bridge, usage(FIRST, 305))).status).toBe(200);
    // Sent with a slightly later end, as a device does once it has synced.
    expect(
      (await post(bridge, usage("2026-12-20T03:40:00Z", 430))).status,
    ).toBe(200);
    expect(await live()).toEqual([
      ["2026-12-19T04:30", 305],
      ["2026-12-20T03:40", 430],
    ]);
  });

  it("stands beside a new night that ends on the same day elsewhere", async () => {
    await moveTo("Pacific/Auckland");
    // The morning of the 21st in Auckland.
    await post(bridge, usage("2026-12-20T17:00:00Z", 400));
    await moveTo("America/New_York");
    // The morning of the 21st in New York, 18 hours later.
    expect(
      (await post(bridge, usage("2026-12-21T11:00:00Z", 380))).status,
    ).toBe(201);
    expect(await live()).toEqual([
      ["2026-12-20T17:00", 400],
      ["2026-12-21T11:00", 380],
    ]);
  });

  it("stands beside the next night after a journey east", async () => {
    await moveTo("America/New_York");
    // 05:00 on the 20th in New York, then 05:30 on the 21st in Berlin, which
    // is still the 20th in New York.
    await post(bridge, usage("2026-12-20T10:00:00Z", 400));
    await moveTo("Europe/Berlin");
    for (const status of [201, 200]) {
      expect(
        (await post(bridge, usage("2026-12-21T04:30:00Z", 380))).status,
      ).toBe(status);
    }
    expect(
      (await post(bridge, usage("2026-12-20T10:00:00Z", 405))).status,
    ).toBe(200);
    expect(await live()).toEqual([
      ["2026-12-20T10:00", 405],
      ["2026-12-21T04:30", 380],
    ]);
  });

  it("keeps its day when only its value or note is edited", async () => {
    await post(web, usage(FIRST, 300));
    const second = await post(web, usage(SECOND, 420));
    const before = await prisma.measurement.findUniqueOrThrow({
      where: { id: second.data.id },
    });
    await moveTo("America/New_York");
    // The edit sheet sends the instant along, unchanged.
    const res = await edit(web, second.data.id, {
      value: 415,
      notes: "New mask",
      measuredAt: SECOND,
    });
    expect(res.status).toBe(200);
    const after = await prisma.measurement.findUniqueOrThrow({
      where: { id: second.data.id },
    });
    expect([after.value, after.externalId, after.timeZone]).toEqual([
      415,
      before.externalId,
      "Europe/Berlin",
    ]);
  });

  it("is a duplicate when the same file is read again, and a changed value lands on it", async () => {
    const lines = [`PAP_USAGE,300,min,${FIRST}`, `PAP_USAGE,420,min,${SECOND}`];
    expect((await uploadCsv(lines)).data).toMatchObject({ inserted: 2 });
    await moveTo("America/New_York");
    const again = await uploadCsv(lines);
    expect(again.status).toBe(200);
    expect(again.data).toMatchObject({ inserted: 0, updated: 0, skipped: 2 });
    expect(
      (await uploadCsv([lines[0], `PAP_USAGE,425,min,${SECOND}`])).data,
    ).toMatchObject({ updated: 1, skipped: 1 });
    expect(await live()).toEqual([
      ["2026-12-19T04:30", 300],
      ["2026-12-20T03:15", 425],
    ]);
  });
});

describe("a file read again", () => {
  it("keeps the note the person wrote", async () => {
    const line = "PAP_USAGE,420,min,2026-12-20T05:40:00Z";
    await uploadCsv([line]);
    const { id } = await prisma.measurement.findFirstOrThrow({
      where: { userId: user.id },
    });
    await edit(web, id, { notes: "New mask" });
    expect((await uploadCsv([line])).data).toMatchObject({ skipped: 1 });
    await uploadCsv(["PAP_USAGE,430,min,2026-12-20T05:40:00Z"]);
    expect(await noteOf(id)).toBe("New mask");
    expect(await live()).toEqual([["2026-12-20T05:40", 430]]);
  });
});

describe("a JSON file read again", () => {
  const upload = (value: number) =>
    callRoute(importJson, {
      method: "POST",
      route: "/api/import",
      body: {
        measurements: [
          {
            type: "PAP_USAGE",
            value,
            unit: "min",
            measuredAt: "2026-12-20T05:40:00Z",
          },
        ],
      },
      auth: web,
    });

  it("finds its night after a change of zone and keeps the note", async () => {
    await upload(420);
    const { id } = await prisma.measurement.findFirstOrThrow({
      where: { userId: user.id },
    });
    await edit(web, id, { notes: "New mask" });
    await moveTo("America/New_York");
    await upload(420);
    await upload(430);
    expect(await live()).toEqual([["2026-12-20T05:40", 430]]);
    expect(await noteOf(id)).toBe("New mask");
  });
});

describe("a deleted night", () => {
  const AT = "2026-12-20T05:40:00Z";
  const four = [
    usage(AT, 400),
    { type: "PAP_AHI", value: 2.4, measuredAt: AT },
    { type: "PAP_LEAK", value: 10.7, measuredAt: AT },
    { type: "PAP_PRESSURE", value: 9.8, measuredAt: AT },
  ];

  it("is left out of an array and named, and the rest is written", async () => {
    const sent = await post<Array<{ id: string; type: string }>>(bridge, four);
    const ahi = sent.data.find((r) => r.type === "PAP_AHI")!;
    await remove(web, ahi.id);

    const again = await post<Array<{ type: string; value: number }>>(
      bridge,
      four.map((r) => (r.type === "PAP_USAGE" ? { ...r, value: 430 } : r)),
    );
    expect(again.status).toBe(200);
    expect(again.data.map((r) => [r.type, r.value])).toEqual([
      ["PAP_USAGE", 430],
      ["PAP_LEAK", 10.7],
      ["PAP_PRESSURE", 9.8],
    ]);
    expect(again.meta).toEqual({
      skipped: [{ index: 1, type: "PAP_AHI", reason: "deleted_in_healthlog" }],
    });
    expect(await live({ type: "PAP_AHI" })).toEqual([]);
  });

  it("answers 409 when every value of the array was deleted", async () => {
    const sent = await post<Array<{ id: string }>>(bridge, four.slice(0, 2));
    for (const row of sent.data) await remove(web, row.id);
    expect((await post(bridge, four.slice(0, 2))).status).toBe(409);
  });

  it("makes room for another entry moved onto it", async () => {
    const gone = await post(web, usage("2026-12-20T07:00:00Z", 400));
    const moved = await post(web, usage("2026-12-21T07:00:00Z", 410));
    await remove(web, gone.data.id);
    // Onto the same day, and onto the very same instant.
    for (const at of ["2026-12-20T09:00:00Z", "2026-12-20T07:00:00Z"]) {
      expect(
        (await edit(web, moved.data.id, { measuredAt: at })).status,
        at,
      ).toBe(200);
      expect(await live()).toEqual([[at.slice(0, 16), 410]]);
    }
    // The deletion stays on record, for a phone that has not heard of it.
    const tombstone = await prisma.measurement.findUniqueOrThrow({
      where: { id: gone.data.id },
    });
    expect(tombstone.deletedAt).not.toBeNull();
    // Its undo comes too late: the night has another entry by now.
    const undo = await callRoute<{ restored: number }>(undoDelete, {
      method: "POST",
      route: "/api/measurements/restore",
      body: { ids: [gone.data.id] },
      auth: web,
    });
    expect(undo.data.restored).toBe(0);
    expect(await live()).toEqual([["2026-12-20T07:00", 410]]);
    // And the night is one entry when it is typed in again.
    expect((await post(web, usage("2026-12-20T07:00:00Z", 420))).data.id).toBe(
      moved.data.id,
    );
  });
});

describe("a night two sources report", () => {
  const range = {
    start: new Date("2026-12-01T00:00:00Z"),
    end: new Date("2026-12-31T00:00:00Z"),
    days: 30,
  };

  /** What each surface says about the usage: nights, mean and latest. */
  async function everywhere(day: string) {
    const { sourcePriorityJson } = await prisma.user.findUniqueOrThrow({
      where: { id: user.id },
    });
    const summary = await callRoute<{
      summaries: Record<
        string,
        { count: number; mean: number; latest: number }
      >;
    }>(analytics, {
      method: "GET",
      route: "/api/analytics",
      query: { slice: "summaries" },
      auth: web,
    });
    const report = await collectDoctorReportData(
      user.id,
      range,
      selectionFromLeaves(["PAP_USAGE"]),
    );
    const daily = (to: string, from: string) =>
      readDailySeries({
        userId: user.id,
        type: "PAP_USAGE",
        from: new Date(from),
        to: new Date(to),
        priorityJson: sourcePriorityJson,
      });
    const month = await daily("2026-12-31T00:00:00Z", "2026-12-01T00:00:00Z");
    const years = await daily("2026-12-31T00:00:00Z", "2024-12-01T00:00:00Z");
    const shown = summary.data.summaries.PAP_USAGE;
    const shownDay = await callRoute<{
      values: Array<{ type: string; value: number }>;
    }>(dayView, {
      method: "GET",
      route: "/api/day/{date}",
      params: { date: day },
      auth: web,
    });
    return {
      summary: [shown.count, shown.mean, shown.latest],
      report: [
        report.stats.PAP_USAGE?.count,
        report.stats.PAP_USAGE?.avg,
        report.stats.PAP_USAGE?.latest,
      ],
      daily: month.map((r) => [r.count, r.value]),
      years: years.map((r) => [r.count, r.value]),
      day: shownDay.data.values
        .filter((v) => v.type === "PAP_USAGE")
        .map((v) => v.value),
    };
  }

  it("is one night with the hand entry's value, on every surface", async () => {
    await uploadCsv(["PAP_USAGE,360,min,2026-12-20T05:30:00Z"]);
    await post(bridge, usage("2026-12-20T05:40:00Z", 400));
    await post(web, usage("2026-12-20T06:00:00Z", 420));
    expect(await everywhere("2026-12-20")).toEqual({
      summary: [1, 420, 420],
      report: [1, 420, 420],
      daily: [[1, 420]],
      years: [[1, 420]],
      day: [420],
    });
  });

  it("follows the order the person set", async () => {
    await prisma.user.update({
      where: { id: user.id },
      data: {
        sourcePriorityJson: {
          metricPriority: {
            ...DEFAULT_SOURCE_PRIORITY,
            sleepApnea: ["EXTERNAL", "MANUAL"],
          },
        },
      },
    });
    await post(bridge, usage("2026-12-20T05:40:00Z", 400));
    await post(web, usage("2026-12-20T06:00:00Z", 420));
    expect(await everywhere("2026-12-20")).toEqual({
      summary: [1, 400, 400],
      report: [1, 400, 400],
      daily: [[1, 400]],
      years: [[1, 400]],
      day: [400],
    });
  });

  it("is one night when the two instants fall on different UTC days", async () => {
    await moveTo("America/New_York");
    // 06:00 in New York, and typed in at 20:00 the same day: the 21st in UTC.
    await post(bridge, usage("2026-12-20T11:00:00Z", 400));
    await post(web, usage("2026-12-21T01:00:00Z", 420));
    expect(await everywhere("2026-12-20")).toEqual({
      summary: [1, 420, 420],
      report: [1, 420, 420],
      daily: [[1, 420]],
      years: [[1, 420]],
      day: [420],
    });
  });

  it("stays one night when the second source reports it after a move", async () => {
    await post(bridge, usage("2026-12-20T03:15:00Z", 400));
    await moveTo("America/New_York");
    await post(web, usage("2026-12-20T03:15:00Z", 420));
    const nights = await prisma.measurement.findMany({
      where: { userId: user.id },
      select: { externalId: true, timeZone: true },
    });
    expect(nights).toEqual([
      { externalId: "pap-night:2026-12-20", timeZone: "Europe/Berlin" },
      { externalId: "pap-night:2026-12-20", timeZone: "Europe/Berlin" },
    ]);
  });
});

describe("somebody else's record", () => {
  async function inside(actor: User, recordId: string): Promise<RouteAuth> {
    const session = await makeSession(actor);
    await switchSessionTo(session.sessionId, recordId);
    return session;
  }

  /** Enter, correct and move a night, then read it back off the record. */
  async function correctsANight(auth: RouteAuth, ownerId: string) {
    const typed = await post(auth, usage("2026-12-20T05:40:00Z", 400));
    expect(typed.status).toBe(201);
    expect(
      (await edit(auth, typed.data.id, { value: 410, notes: "New mask" }))
        .status,
    ).toBe(200);
    expect(
      (await edit(auth, typed.data.id, { measuredAt: "2026-12-21T05:40:00Z" }))
        .status,
    ).toBe(200);
    const rows = await prisma.measurement.findMany({
      where: { type: "PAP_USAGE" },
      select: { userId: true, value: true, externalId: true, timeZone: true },
    });
    expect(rows).toEqual([
      {
        userId: ownerId,
        value: 410,
        externalId: "pap-night:2026-12-21",
        timeZone: "America/New_York",
      },
    ]);
    expect(await noteOf(typed.data.id)).toBe("New mask");
  }

  it("a guardian corrects a night of the managed profile, in the profile's zone", async () => {
    const { profile } = await createManagedProfile({
      creatorId: user.id,
      displayName: "Managed record",
      dateOfBirth: null,
      locale: "en",
      timezone: "America/New_York",
    });
    await correctsANight(await inside(user, profile.id), profile.id);
  });

  it("a manager of a shared record does too, a reader does not", async () => {
    const owner = await makeUser({ timezone: "America/New_York" });
    await makeGrant(owner, user, { access: "MANAGE" });
    await correctsANight(await inside(user, owner.id), owner.id);

    const reader = await makeUser({ timezone: "Europe/Berlin" });
    await makeGrant(owner, reader, { access: "READ" });
    const row = await prisma.measurement.findFirstOrThrow({
      where: { userId: owner.id },
    });
    const refused = await edit(await inside(reader, owner.id), row.id, {
      value: 1,
    });
    expect(refused.status).toBe(403);
  });
});

describe("the portable backup", () => {
  it("brings every night back as one night, which takes the next send", async () => {
    await prisma.user.update({
      where: { id: user.id },
      data: { role: "ADMIN" },
    });
    await post(bridge, usage("2026-12-20T05:40:00Z", 400));
    await post(web, usage("2026-12-20T06:00:00Z", 420, { notes: "New mask" }));
    await post(bridge, usage("2026-12-21T05:40:00Z", 390));
    const select = {
      type: true,
      value: true,
      source: true,
      externalId: true,
      timeZone: true,
    } as const;
    const read = () =>
      prisma.measurement.findMany({
        where: { userId: user.id },
        orderBy: { measuredAt: "asc" },
        select,
      });
    const before = await read();

    const { payload } = await buildFullBackupPayload(prisma, user.id);
    const file = JSON.stringify(parseBackupPayload(JSON.stringify(payload)));
    expect(file).not.toContain("pap-night:");
    const backup = await prisma.dataBackup.create({
      data: { userId: user.id, type: "PORTABLE", data: encrypt(file) },
    });
    const session = await makeSession(user);
    cookieJar.set("healthlog_session", session.cookie);
    const response = await restoreBackup(
      new Request(`http://localhost/api/admin/backups/${backup.id}/restore`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ confirm: "RESTORE" }),
      }) as unknown as Parameters<typeof restoreBackup>[0],
      { params: Promise.resolve({ id: backup.id }) },
    );
    expect(response.status).toBe(200);
    expect(await read()).toEqual(before);

    const sender = await makeToken(user, {
      permissions: [MEASUREMENTS_WRITE_SCOPE],
    });
    expect(
      (await post(sender, usage("2026-12-21T06:10:00Z", 395))).status,
    ).toBe(200);
    expect(await live({ source: "EXTERNAL" })).toEqual([
      ["2026-12-20T05:40", 400],
      ["2026-12-21T06:10", 395],
    ]);
  });
});
