/**
 * A plan with several times of day in one schedule row, through the create
 * and edit routes.
 *
 * An app that groups 08:00 and 20:00 into one row creates it with
 * `windowStart === windowEnd`. The first edit pulls that window to the first
 * and the last time, whatever it changed. How long a dose stays on time must
 * not follow it.
 */
import { beforeEach, describe, expect, it } from "vitest";

import { POST } from "@/app/api/medications/route";
import { PUT } from "@/app/api/medications/[id]/route";
import { effectiveGraceMinutes } from "@/lib/medications/scheduling/grace";

import { callRoute, type RouteAuth } from "../kit/call-route";
import { makeSession, makeUser } from "../kit/factories";
import { getPrismaClient, truncateAllTables } from "./setup";

const prisma = getPrismaClient();
let auth: RouteAuth;

const plan = {
  windowStart: "08:00",
  windowEnd: "08:00",
  timesOfDay: ["08:00", "20:00"],
  rrule: "FREQ=DAILY",
};

beforeEach(async () => {
  await truncateAllTables(prisma);
  auth = await makeSession(await makeUser({ timezone: "Europe/Berlin" }));
});

const stored = () => prisma.medicationSchedule.findFirstOrThrow();

async function create() {
  const res = await callRoute<{ id: string }>(POST, {
    method: "POST",
    route: "/api/medications",
    body: { name: "Example", dose: "5 mg", schedules: [plan] },
    auth,
  });
  expect(res.status).toBe(201);
  return res.data.id;
}

async function edit(id: string, schedule: Record<string, unknown>) {
  const res = await callRoute(PUT, {
    method: "PUT",
    route: "/api/medications/{id}",
    params: { id },
    body: { schedules: [schedule] },
    auth,
  });
  expect(res.status).toBe(200);
  return stored();
}

describe("several times of day in one row", () => {
  it("keeps an hour per dose after an edit that leaves the times alone", async () => {
    const id = await create();
    expect(effectiveGraceMinutes(await stored())).toBe(60);

    const edited = await edit(id, { ...plan, dose: "10 mg" });
    expect([edited.windowStart, edited.windowEnd]).toEqual(["08:00", "20:00"]);
    expect(edited.timesOfDay).toEqual(["08:00", "20:00"]);
    expect(effectiveGraceMinutes(edited)).toBe(60);
  });

  it("lets a set value win, through the edit as well", async () => {
    const edited = await edit(await create(), {
      ...plan,
      reminderGraceMinutes: 180,
    });
    expect(edited.windowEnd).toBe("20:00");
    expect(effectiveGraceMinutes(edited)).toBe(180);
  });

  it("keeps the span of a single time, across midnight too", async () => {
    const id = await create();
    const morning = { ...plan, windowEnd: "09:30", timesOfDay: ["08:00"] };
    expect(effectiveGraceMinutes(await edit(id, morning))).toBe(90);
    const late = {
      ...plan,
      windowStart: "23:00",
      windowEnd: "01:00",
      timesOfDay: ["23:00"],
    };
    expect(effectiveGraceMinutes(await edit(id, late))).toBe(120);
  });

  it("leaves a window set for one dose where it is", async () => {
    const doseWindows = [{ timeOfDay: "08:00", start: "07:00", end: "10:00" }];
    const edited = await edit(await create(), { ...plan, doseWindows });
    expect(edited.doseWindows).toEqual(doseWindows);
    expect(effectiveGraceMinutes(edited)).toBe(60);
  });
});
