/**
 * Imaging exams and ECG recordings in the day view, the index of days and the
 * timeline, against Postgres and through the routes.
 *
 * Who may see them is what each has on its own page: the imaging routes read
 * under the labs section of a grant, the ECG routes ask for somebody who
 * manages the whole record. Neither view may show more than that. All data
 * invented.
 */
import { beforeEach, describe, expect, it } from "vitest";

import type { User } from "@/generated/prisma/client";
import { GET as getDay } from "@/app/api/day/[date]/route";
import { GET as getIndex } from "@/app/api/day/index/route";
import { GET as getTimeline } from "@/app/api/timeline/route";
import { GET as getReadiness } from "@/app/api/timeline/readiness/route";
import { encryptToBytes } from "@/lib/ai/coach/bytes-codec";
import type {
  DayIndexResponse,
  DayResponse,
  TimelineReadinessResponse,
  TimelineResponse,
} from "@/lib/day/contract";
import { readDayForTool } from "@/lib/ai/coach/tools/day-read";
import { UNBOUNDED_REACH } from "@/lib/ai/coach/history-reach";

import { callRoute, type RouteAuth } from "../kit/call-route";
import { makeGrant, makeSession, makeUser } from "../kit/factories";
import { getPrismaClient, switchSessionTo, truncateAllTables } from "./setup";

const prisma = getPrismaClient();
const DAY = "2026-11-10";
const BODY_PART = "Lumbar spine";

async function owner(modules: Record<string, boolean> = {}): Promise<User> {
  const user = await makeUser({
    timezone: "Europe/Berlin",
    modulePreferencesJson: { timeline: true, ...modules },
  });
  await prisma.imagingExam.create({
    data: {
      userId: user.id,
      modality: "MRI",
      side: "LEFT",
      performedAt: new Date(`${DAY}T12:00:00.000Z`),
      bodyPartEncrypted: encryptToBytes(BODY_PART),
      conclusionEncrypted: encryptToBytes("Nothing torn"),
    },
  });
  // Two strips on the day, and a third at 00:30 the next day in Berlin.
  for (const [at, verdict] of [
    [`${DAY}T07:15:00.000Z`, "NOT_DETECTED"],
    [`${DAY}T09:00:00.000Z`, null],
    [`${DAY}T23:30:00.000Z`, "IRREGULAR"],
  ] as const) {
    await prisma.ecgRecording.create({
      data: {
        userId: user.id,
        source: "APPLE_HEALTH",
        externalRecordingId: at,
        recordedAt: new Date(at),
        waveformEncrypted: Buffer.from([0]),
        samplingFrequency: 512,
        sampleCount: 0,
        averageHeartRate: 64,
        rhythmClassification: verdict,
      },
    });
  }
  return user;
}

async function day(auth: RouteAuth, date = DAY) {
  const res = await callRoute<DayResponse>(getDay, {
    method: "GET",
    route: "/api/day/{date}",
    params: { date },
    auth,
  });
  expect(res.status).toBe(200);
  return res.data;
}

async function lanes(auth: RouteAuth) {
  const res = await callRoute<TimelineResponse>(getTimeline, {
    method: "GET",
    route: "/api/timeline",
    auth,
    query: { zoom: "range", from: "2026-11-01", to: "2026-11-30" },
  });
  expect(res.status).toBe(200);
  return new Map(res.data.lanes.map((lane) => [lane.key, lane.items]));
}

async function indexed(auth: RouteAuth) {
  const res = await callRoute<DayIndexResponse>(getIndex, {
    method: "GET",
    route: "/api/day/index",
    auth,
    query: { from: "2026-11-01", to: "2026-11-30" },
  });
  expect(res.status).toBe(200);
  return res.data.days;
}

const kinds = (response: DayResponse) => response.events.map((e) => e.kind);

beforeEach(async () => {
  await truncateAllTables(prisma);
});

describe("imaging exams and ECG recordings on their day", () => {
  it("lists them for the owner, each on the local day", async () => {
    const auth = await makeSession(await owner());
    const read = await day(auth);
    expect(read.events).toHaveLength(3);
    expect(read.events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "ecgRecording",
          meta: "NOT_DETECTED 64",
          href: "/insights/ecg",
        }),
        expect.objectContaining({ kind: "ecgRecording", meta: "NONE 64" }),
        expect.objectContaining({
          kind: "imagingExam",
          at: null,
          title: BODY_PART,
          meta: "MRI LEFT",
          note: "Nothing torn",
        }),
      ]),
    );
    expect((await day(auth, "2026-11-11")).events).toMatchObject([
      { kind: "ecgRecording", meta: "IRREGULAR 64" },
    ]);
    expect(await indexed(auth)).toEqual({
      "2026-11-10": ["imaging", "ecg"],
      "2026-11-11": ["ecg"],
    });
  });

  it("draws an exam and one point per ECG day on the timeline", async () => {
    const auth = await makeSession(await owner());
    const drawn = await lanes(auth);
    expect(drawn.get("imaging")).toMatchObject([
      { kind: "imagingExam", start: DAY, label: BODY_PART, sub: "MRI LEFT" },
    ]);
    expect(drawn.get("ecg")).toMatchObject([
      { kind: "ecgDay", start: DAY, sub: "2" },
      { kind: "ecgDay", start: "2026-11-11", sub: "1" },
    ]);
  });

  it("lists the two lanes in the inventory only once they hold something", async () => {
    const keys = async (auth: RouteAuth) => {
      const res = await callRoute<TimelineReadinessResponse>(getReadiness, {
        method: "GET",
        route: "/api/timeline/readiness",
        auth,
      });
      return res.data.lanes.map((lane) => lane.key);
    };
    expect(await keys(await makeSession(await owner()))).toEqual(
      expect.arrayContaining(["imaging", "ecg"]),
    );
    const empty = await makeUser({
      modulePreferencesJson: { timeline: true },
    });
    const listed = await keys(await makeSession(empty));
    expect(listed).toContain("labs");
    expect(listed).not.toContain("imaging");
    expect(listed).not.toContain("ecg");
  });
});

describe("who sees them", () => {
  it("nobody with the imaging module off, and the lab module does not matter", async () => {
    const off = await makeSession(await owner({ imaging: false }));
    expect(kinds(await day(off))).not.toContain("imagingExam");
    expect((await lanes(off)).has("imaging")).toBe(false);
    expect((await indexed(off))[DAY]).toEqual(["ecg"]);

    const noLabs = await makeSession(await owner({ labs: false }));
    expect(kinds(await day(noLabs))).toContain("imagingExam");
  });

  it("follows the level and the sections of a grant", async () => {
    const record = await owner();
    const as = async (grant: Parameters<typeof makeGrant>[2]) => {
      const delegate = await makeUser();
      await makeGrant(record, delegate, grant);
      const auth = await makeSession(delegate);
      await switchSessionTo(auth.sessionId, record.id);
      return auth;
    };

    const manager = await as({ access: "MANAGE" });
    expect(new Set(kinds(await day(manager)))).toEqual(
      new Set(["ecgRecording", "imagingExam"]),
    );
    expect((await lanes(manager)).has("ecg")).toBe(true);

    // Looking at the whole record opens the exams, as on their page, and not
    // the ECG recordings, which 403 there.
    for (const access of ["READ", "WRITE"] as const) {
      const reader = await as({ access });
      const read = await day(reader);
      expect(kinds(read)).toEqual(["imagingExam"]);
      expect(read.sections).toMatchObject({ ecg: { reason: "not_shared" } });
      expect((await indexed(reader))[DAY]).toEqual(["imaging"]);
      const drawn = await lanes(reader);
      expect(drawn.has("imaging")).toBe(true);
      expect(drawn.has("ecg")).toBe(false);
    }

    // One section: readings alone show neither, with the labs the exams.
    const readings = await as({
      access: "MANAGE",
      scopeJson: ["measurements"],
    });
    expect(kinds(await day(readings))).toEqual([]);
    expect(await indexed(readings)).toEqual({});
    const labs = await as({
      access: "MANAGE",
      scopeJson: ["measurements", "labs"],
    });
    expect(kinds(await day(labs))).toEqual(["imagingExam"]);
  });

  it("keeps both out of the day a model reads", async () => {
    const record = await owner();
    expect(
      await readDayForTool({
        userId: record.id,
        date: DAY,
        reach: UNBOUNDED_REACH,
        now: new Date("2026-11-20T12:00:00.000Z"),
      }),
    ).toEqual({ present: false, reason: "no_data" });
  });
});
