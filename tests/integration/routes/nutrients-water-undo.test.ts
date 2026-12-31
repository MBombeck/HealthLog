/**
 * Undoing a day's water: `set` to 0 takes the hand-entered total away, so the
 * day reads as it did before the glass. Every reader (averages, correlations,
 * export, backup, MCP) works on the stored rows, so the rows themselves are
 * compared, beside the daily read and the correlation series.
 */
import { randomUUID } from "node:crypto";

import { beforeEach, expect, it } from "vitest";

import type { User } from "@/generated/prisma/client";
import { GET as GET_DAILY } from "@/app/api/nutrients/daily/route";
import { POST } from "@/app/api/nutrients/water/route";
import { fetchNutrientSeries } from "@/lib/insights/correlation-channel-series";
import { shiftDateKey, userDayKey } from "@/lib/tz/format";

import { callRoute, type RouteAuth } from "../../kit/call-route";
import { makeToken, makeUser } from "../../kit/factories";
import { getPrismaClient, truncateAllTables } from "../setup";

const prisma = getPrismaClient();
const TZ = "Europe/Berlin";

let user: User;
let auth: RouteAuth;
let yesterday: string;
let dayBefore: string;

beforeEach(async () => {
  await truncateAllTables(prisma);
  user = await makeUser({
    timezone: TZ,
    modulePreferencesJson: { nutrients: true },
  });
  auth = await makeToken(user);
  const today = userDayKey(new Date(), TZ);
  yesterday = shiftDateKey(today, -1);
  dayBefore = shiftDateKey(today, -2);
});

function water(
  amountMl: number,
  mode: "add" | "set",
  day: string,
  key?: string,
) {
  return callRoute<{ amount: number }>(POST, {
    method: "POST",
    route: "/api/nutrients/water",
    body: { amountMl, mode, day },
    auth,
    ...(key ? { headers: { "Idempotency-Key": key } } : {}),
  });
}

/** The water as stored and as read. */
async function seen() {
  const daily = await callRoute<{ days: unknown[]; summary: unknown }>(
    GET_DAILY,
    {
      method: "GET",
      route: "/api/nutrients/daily",
      query: { nutrient: "water", days: 7 },
      auth,
    },
  );
  return {
    rows: await prisma.nutrientIntakeDay.findMany({
      where: { userId: user.id },
      orderBy: [{ day: "asc" }, { source: "asc" }],
    }),
    days: daily.data.days,
    summary: daily.data.summary,
    series: await fetchNutrientSeries(
      user.id,
      TZ,
      new Date(Date.now() - 6 * 86_400_000),
    ),
  };
}

it("leaves a day as it was before its only glass", async () => {
  await water(2000, "add", dayBefore);
  const before = await seen();

  await water(300, "add", yesterday);
  const undone = await water(0, "set", yesterday);

  expect(undone.status).toBe(200);
  expect(undone.data).toEqual({
    day: yesterday,
    nutrient: "water",
    source: "MANUAL",
    amount: 0,
    unit: "ml",
  });
  expect(await seen()).toEqual(before);
});

it.each(["APPLE_HEALTH", "HEALTH_CONNECT"])(
  "keeps the day's total from %s",
  async (source) => {
    await prisma.nutrientIntakeDay.create({
      data: {
        userId: user.id,
        day: yesterday,
        nutrient: "water",
        unit: "ml",
        amount: 400,
        source,
      },
    });
    const before = await seen();
    await water(300, "add", yesterday);
    await water(0, "set", yesterday);
    expect(await seen()).toEqual(before);
  },
);

it("answers 0 for a day without hand-entered water and records nothing", async () => {
  const res = await water(0, "set", yesterday);
  expect(res.status).toBe(200);
  expect(res.data.amount).toBe(0);
  expect((await seen()).rows).toEqual([]);
});

it("answers a retried undo from the first one, so a later glass stays", async () => {
  const key = randomUUID();
  await water(300, "add", yesterday);
  const first = await water(0, "set", yesterday, key);
  await water(500, "add", yesterday);

  const retry = await water(0, "set", yesterday, key);
  expect(retry.status).toBe(200);
  expect(retry.data).toEqual(first.data);
  expect((await seen()).rows.map((r) => r.amount)).toEqual([500]);
});

it("refuses to add nothing", async () => {
  expect((await water(0, "add", yesterday)).status).toBe(422);
});
