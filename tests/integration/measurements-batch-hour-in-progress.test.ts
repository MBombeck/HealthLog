/**
 * A stand hour sent while it runs is stored at the time it arrived, and the
 * same sample sent again neither doubles nor moves it, across midnight
 * included (healthlog-iOS#65).
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { POST } from "@/app/api/measurements/batch/route";

import { callRoute } from "../kit/call-route";
import { makeSession, makeUser } from "../kit/factories";
import { getPrismaClient, truncateAllTables } from "./setup";

beforeEach(async () => {
  await truncateAllTables(getPrismaClient());
});
afterEach(() => {
  vi.useRealTimers();
});

const stored = (userId: string) =>
  getPrismaClient().measurement.findMany({
    where: { userId },
    select: { measuredAt: true, value: true, deletedAt: true },
  });

it.each([
  [
    "20:00 to 21:00",
    "2026-10-06T20:00:00.000Z",
    "2026-10-06T21:00:00.000Z",
    "2026-10-06T20:24:00.000Z",
    ["2026-10-06T20:40:00.000Z", "2026-10-06T21:05:00.000Z"],
  ],
  [
    "23:00 to 24:00",
    "2026-10-06T23:00:00.000Z",
    "2026-10-07T00:00:00.000Z",
    "2026-10-06T23:24:00.000Z",
    ["2026-10-07T00:05:00.000Z", "2026-10-09T08:00:00.000Z"],
  ],
])("keeps the running hour %s once, where it was", async (...args) => {
  const [, startDate, endDate, first, again] = args;
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(first) });
  const user = await makeUser({ timezone: "UTC" });
  const send = async () => {
    const res = await callRoute(POST, {
      method: "POST",
      route: "/api/measurements/batch",
      auth: await makeSession(user),
      body: {
        entries: [
          {
            hkIdentifier: "HKCategoryTypeIdentifierAppleStandHour",
            value: 1,
            unit: "count",
            startDate,
            endDate,
            externalId: "6F1C0B52-0E6B-4B57-9C07-0A4F6C5B1E11",
          },
        ],
      },
    });
    expect(res.status).toBe(200);
  };
  await send();
  const row = { measuredAt: new Date(first), value: 1, deletedAt: null };
  expect(await stored(user.id)).toEqual([row]);
  for (const at of again) {
    vi.setSystemTime(new Date(at));
    await send();
    expect(await stored(user.id)).toEqual([row]);
  }
});
