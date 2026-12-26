/**
 * Berlin's clocks go forward from 02:00 to 03:00 on 2027-03-28, so 02:30 and
 * 03:30 are one moment. A schedule with both times has one dose there: the
 * database holds one row per instant, and a second slot could never be
 * answered and always read as missed.
 */
import { afterEach, beforeAll, expect, it, vi } from "vitest";

import { GET as listIntakes } from "@/app/api/medications/intake/route";
import { GET as getCompliance } from "@/app/api/medications/[id]/compliance/route";
import { GET as getDoseHistory } from "@/app/api/medications/[id]/dose-history/route";
import { POST as recordIntake } from "@/app/api/medications/[id]/intake/route";

import { callRoute } from "../kit/call-route";
import { makeMedication, makeSession, makeUser } from "../kit/factories";
import { getPrismaClient, truncateAllTables } from "./setup";

const prisma = getPrismaClient();
const SLOT = "2027-03-28T01:30:00.000Z";

beforeAll(async () => {
  await truncateAllTables(prisma);
});

afterEach(async () => {
  vi.useRealTimers();
  await truncateAllTables(prisma);
});

it("two times on one moment are one dose, and taking it answers the night", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2027-03-28T01:35:00.000Z"));
  const user = await makeUser({ timezone: "Europe/Berlin" });
  const auth = await makeSession(user);
  const med = await makeMedication(
    user,
    { createdAt: new Date("2027-03-27T20:00:00.000Z") },
    [
      {
        windowStart: "02:30",
        windowEnd: "02:30",
        timesOfDay: ["02:30", "03:30"],
      },
    ],
  );
  const taken = await callRoute<{ scheduledFor: string }>(recordIntake, {
    method: "POST",
    route: "/api/medications/{id}/intake",
    params: { id: med.id },
    body: { skipped: false, takenAt: "2027-03-28T01:35:00.000Z" },
    auth,
  });
  expect(taken.data.scheduledFor).toBe(SLOT);

  vi.setSystemTime(new Date("2027-03-28T20:00:00.000Z"));
  const list = await callRoute<Array<{ scheduledAt: string; status: string }>>(
    listIntakes,
    {
      method: "GET",
      route: "/api/medications/intake",
      query: { scope: "today" },
      auth,
    },
  );
  expect(list.data.map((r) => [r.scheduledAt, r.status])).toEqual([
    [SLOT, "taken"],
  ]);
  const history = await callRoute<{
    rows: Array<{ at: string; timeOfDay: string; status: string }>;
  }>(getDoseHistory, {
    method: "GET",
    route: "/api/medications/{id}/dose-history",
    params: { id: med.id },
    query: {
      from: "2027-03-27T23:00:00.000Z",
      to: "2027-03-28T20:00:00.000Z",
    },
    auth,
  });
  expect(history.data.rows.map((r) => [r.at, r.timeOfDay, r.status])).toEqual([
    [SLOT, "03:30", expect.stringMatching(/^taken/)],
  ]);
  const compliance = await callRoute<{ compliance7: { rate: number } }>(
    getCompliance,
    {
      method: "GET",
      route: "/api/medications/{id}/compliance",
      params: { id: med.id },
      auth,
    },
  );
  expect(compliance.data.compliance7.rate).toBe(100);
});

it.each([
  ["both times", ["02:30", "03:30"]],
  ["the skipped time alone", ["02:30"]],
])(
  "a plan with %s takes its own half tablet from the box, once",
  async (_name, timesOfDay) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2027-03-28T01:35:00.000Z"));
    const user = await makeUser({ timezone: "Europe/Berlin" });
    const auth = await makeSession(user);
    const med = await makeMedication(
      user,
      { createdAt: new Date("2027-03-27T20:00:00.000Z"), unitsPerDose: 1 },
      [
        {
          windowStart: "02:30",
          windowEnd: "02:30",
          timesOfDay,
          unitsPerDose: 0.5,
        },
      ],
    );
    const box = await prisma.medicationInventoryItem.create({
      data: {
        userId: user.id,
        medicationId: med.id,
        unitsTotal: 10,
        unitsRemaining: 10,
      },
    });
    const taken = await callRoute<{ scheduledFor: string }>(recordIntake, {
      method: "POST",
      route: "/api/medications/{id}/intake",
      params: { id: med.id },
      body: { skipped: false, takenAt: "2027-03-28T01:35:00.000Z" },
      auth,
    });
    expect(taken.data.scheduledFor).toBe(SLOT);
    const left = await prisma.medicationInventoryItem.findUniqueOrThrow({
      where: { id: box.id },
    });
    expect(Number(left.unitsRemaining)).toBe(9.5);
  },
);
