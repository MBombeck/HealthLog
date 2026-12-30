/**
 * Undoing a day's only glass of water: `set` takes 0, through the real route
 * and table, and leaves what the phone counted alone.
 */
import { beforeEach, expect, it } from "vitest";

import { GET as GET_DAILY } from "@/app/api/nutrients/daily/route";
import { POST } from "@/app/api/nutrients/water/route";
import { userDayKey } from "@/lib/tz/format";

import { callRoute } from "../../kit/call-route";
import { makeToken, makeUser } from "../../kit/factories";
import { getPrismaClient, truncateAllTables } from "../setup";

const prisma = getPrismaClient();
const TZ = "Europe/Berlin";

beforeEach(() => truncateAllTables(prisma));

it("takes back the only glass and keeps the phone's water", async () => {
  const user = await makeUser({
    timezone: TZ,
    modulePreferencesJson: { nutrients: true },
  });
  const auth = await makeToken(user);
  const day = userDayKey(new Date(), TZ);
  await prisma.nutrientIntakeDay.create({
    data: {
      userId: user.id,
      day,
      nutrient: "water",
      unit: "ml",
      amount: 400,
      source: "APPLE_HEALTH",
    },
  });
  const water = (amountMl: number, mode: "add" | "set") =>
    callRoute<{ amount: number }>(POST, {
      method: "POST",
      route: "/api/nutrients/water",
      body: { amountMl, mode, day },
      auth,
    });

  expect((await water(300, "add")).data.amount).toBe(300);
  const undone = await water(0, "set");
  expect(undone.status).toBe(200);
  expect(undone.data.amount).toBe(0);

  const daily = await callRoute<{
    days: Array<{ day: string; amount: number }>;
  }>(GET_DAILY, {
    method: "GET",
    route: "/api/nutrients/daily",
    query: { nutrient: "water", days: 3 },
    auth,
  });
  expect(daily.data.days.at(-1)).toMatchObject({ day, amount: 400 });

  expect((await water(0, "add")).status).toBe(422);
});
