/**
 * The score page's payload, `detail` on `GET /api/insights/derived`
 * (feature `insights.score-detail-v2`), pinned as the contract both clients
 * draw the page from.
 *
 * One representative record (`seedParityRecord`) and the readiness the
 * nightly job stored for the window's nights; each case snapshots the
 * status and the `detail` block: the newest day of readiness, the sleep
 * score and the health score, a picked past day of each of the first two,
 * stress without parts, and the two refusals of `day` (outside the window,
 * on a metric without a page).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { GET } from "@/app/api/insights/derived/route";
import { settleBackgroundTasks } from "@/lib/logging/background-tasks";

import { callRoute, type RouteAuth } from "../../../kit/call-route";
import { makeSession, makeUser } from "../../../kit/factories";
import {
  expectParity,
  FIXED_ANCHOR_DAY,
  relativeToAnchor,
  stable,
} from "../../../kit/parity";
import { getPrismaClient, truncateAllTables } from "../../setup";
import { parityId, seedParityRecord } from "./record-fixture";

vi.mock("@/lib/logging/transports", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/logging/transports")>();
  return { ...actual, emitIfSampled: () => {} };
});

const prisma = getPrismaClient();
const ANCHOR = FIXED_ANCHOR_DAY;
const NOW = new Date(ANCHOR.getTime() + 12 * 60 * 60 * 1000);
const TZ = "UTC";
const OWNER_ID = parityId("scoredetail", 1);
const DEVICE_ID = parityId("scoredetail", 2);
const DAY_MS = 86_400_000;

let owner: RouteAuth;
let deviceOnly: RouteAuth;

function dayKey(offset: number): string {
  return new Date(ANCHOR.getTime() - offset * DAY_MS)
    .toISOString()
    .slice(0, 10);
}

async function step(
  name: string,
  query: Record<string, string>,
  auth: () => RouteAuth = () => owner,
): Promise<{ status: number }> {
  const res = await callRoute(GET, {
    method: "GET",
    route: "/api/insights/derived",
    query,
    auth: auth(),
  });
  await settleBackgroundTasks();
  const body = res.body as { data?: { detail?: unknown } } | null;
  await expectParity(
    `insights-score-detail.${name}`,
    stable(
      relativeToAnchor(
        { status: res.status, detail: body?.data?.detail ?? null },
        ANCHOR,
      ),
      { since: NOW },
    ),
  );
  return { status: res.status };
}

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  await truncateAllTables(prisma);
  const row = await makeUser({
    id: OWNER_ID,
    timezone: TZ,
    locale: "en",
    heightCm: 178,
    dateOfBirth: new Date("1975-04-02T00:00:00.000Z"),
    gender: "male",
  });
  await seedParityRecord({ userId: OWNER_ID, now: NOW, tz: TZ, tag: "sd" });
  // The readiness the nightly job keeps, and a stress proxy, for each of
  // the window's nights before today: stamped at noon UTC of the day that
  // ended, the way the jobs write them.
  const stored = [];
  for (let d = 1; d <= 20; d += 1) {
    const stamp = new Date(ANCHOR.getTime() - (d + 1) * DAY_MS + DAY_MS / 2);
    stored.push(
      {
        userId: OWNER_ID,
        type: "RECOVERY_SCORE" as const,
        source: "COMPUTED" as const,
        value: 60 + ((d * 7) % 30),
        unit: "score",
        measuredAt: stamp,
      },
      {
        userId: OWNER_ID,
        type: "STRESS_SCORE" as const,
        source: "COMPUTED" as const,
        value: 20 + ((d * 11) % 50),
        unit: "score",
        measuredAt: new Date(stamp.getTime() + DAY_MS),
      },
    );
  }
  await prisma.measurement.createMany({ data: stored });
  owner = await makeSession(row);
  // An account whose strain only comes from its band: DAY_STRAIN on the
  // band's 0 to 21 scale, two cycles on some days, no computed strain.
  const deviceRow = await makeUser({
    id: DEVICE_ID,
    timezone: TZ,
    locale: "en",
  });
  const band = [];
  for (let d = 0; d <= 12; d += 1) {
    const start = new Date(ANCHOR.getTime() - d * DAY_MS + 6 * 60 * 60 * 1000);
    band.push({
      userId: DEVICE_ID,
      type: "DAY_STRAIN" as const,
      source: "WHOOP" as const,
      value: 6 + (d % 9),
      unit: "score",
      measuredAt: start,
    });
    if (d % 4 === 0) {
      band.push({
        userId: DEVICE_ID,
        type: "DAY_STRAIN" as const,
        source: "WHOOP" as const,
        value: 12,
        unit: "score",
        measuredAt: new Date(start.getTime() + 15 * 60 * 60 * 1000),
      });
    }
  }
  await prisma.measurement.createMany({ data: band });
  deviceOnly = await makeSession(deviceRow);
});

afterAll(() => {
  vi.useRealTimers();
});

describe("GET /api/insights/derived detail parity", { shuffle: false }, () => {
  it("01 readiness, newest day", async () => {
    expect((await step("01-readiness", { metric: "READINESS" })).status).toBe(
      200,
    );
  });

  it("02 readiness, a picked past day", async () => {
    await step("02-readiness-past-day", {
      metric: "READINESS",
      day: dayKey(5),
    });
  });

  it("03 sleep score, newest night", async () => {
    await step("03-sleep-score", { metric: "SLEEP_SCORE" });
  });

  it("04 sleep score, a picked past night", async () => {
    await step("04-sleep-score-past-night", {
      metric: "SLEEP_SCORE",
      day: dayKey(3),
    });
  });

  it("05 health score, newest day", async () => {
    await step("05-health-score", { metric: "HEALTH_SCORE" });
  });

  it("06 stress, a score without parts", async () => {
    await step("06-stress", { metric: "STRESS_SCORE" });
  });

  it("06b strain from the band alone draws the band's days", async () => {
    await step(
      "06b-strain-device",
      { metric: "STRAIN_SCORE" },
      () => deviceOnly,
    );
  });

  it("07 a day outside the window is refused", async () => {
    const { status } = await step("07-day-outside-window", {
      metric: "READINESS",
      day: dayKey(30),
    });
    expect(status).toBe(422);
  });

  it("08 a day on a metric without a page is refused", async () => {
    const { status } = await step("08-day-without-page", {
      metric: "VITALS_BASELINE",
      day: dayKey(1),
    });
    expect(status).toBe(422);
  });
});
