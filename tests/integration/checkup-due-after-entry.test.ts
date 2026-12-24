/**
 * A check-up answered by hand stops being due with the save that answers it.
 *
 * The page refetches its due counts the moment a save returns, and the
 * resolver used to run seconds later in the worker, so the navigation and the
 * start page went on asking for the measurement just made. No worker runs
 * here: whatever is resolved, the route resolved it.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { cookieJar, headerJar } from "./mock-next-headers";
import { getPrismaClient, truncateAllTables } from "./setup";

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
      set: (name: string, value: string) => {
        cookieJar.set(name, value);
      },
      delete: (name: string) => {
        cookieJar.delete(name);
      },
    })),
  };
});

const DAY_MS = 86_400_000;
let userId: string;

beforeEach(async () => {
  const prisma = getPrismaClient();
  await truncateAllTables(prisma);
  cookieJar.clear();
  headerJar.clear();
  const user = await prisma.user.create({
    data: {
      username: "checkup-entry",
      email: "checkup-entry@example.test",
      timezone: "Europe/Berlin",
    },
  });
  userId = user.id;
  const session = await prisma.session.create({
    data: { userId, expiresAt: new Date(Date.now() + DAY_MS) },
  });
  cookieJar.set("healthlog_session", session.id);
});

async function dueReminder(measurementType: "WEIGHT" | null) {
  return getPrismaClient().measurementReminder.create({
    data: {
      userId,
      label: "Check-up",
      measurementType,
      intervalDays: 7,
      notifyHour: 9,
      createdAt: new Date(Date.now() - 20 * DAY_MS),
      nextDueAt: new Date(Date.now() - DAY_MS),
    },
  });
}

async function post(
  route: { POST: unknown },
  path: string,
  body: unknown,
): Promise<number> {
  const response = await (
    route.POST as (request: NextRequest) => Promise<Response>
  )(
    new NextRequest(`http://localhost${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
  return response.status;
}

const nextDue = async (id: string) =>
  (
    await getPrismaClient().measurementReminder.findUniqueOrThrow({
      where: { id },
    })
  ).nextDueAt;

describe("a check-up answered by hand", () => {
  it("is no longer due when the measurement's save returns", async () => {
    const reminder = await dueReminder("WEIGHT");
    const status = await post(
      await import("@/app/api/measurements/route"),
      "/api/measurements",
      {
        type: "WEIGHT",
        value: 80,
        measuredAt: new Date(Date.now() - 60_000).toISOString(),
      },
    );
    expect(status).toBe(201);
    expect((await nextDue(reminder.id))!.getTime()).toBeGreaterThan(Date.now());
  });

  it("is no longer due when the lab value's save returns", async () => {
    const reminder = await dueReminder(null);
    const status = await post(
      await import("@/app/api/labs/route"),
      "/api/labs",
      {
        analyte: "Ferritin",
        value: 80,
        unit: "ng/mL",
        takenAt: new Date(Date.now() - 60_000).toISOString(),
      },
    );
    expect(status).toBe(201);
    expect((await nextDue(reminder.id))!.getTime()).toBeGreaterThan(Date.now());
  });
});
