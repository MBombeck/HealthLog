/**
 * Which dose a take control names and records when more than one is in play.
 *
 * The rule, shared with the apps: the most recent past dose that is still open
 * comes first, its window closed or not (one of the evening before only while
 * it can still be taken); a coming dose wins only when it is at most an hour
 * ahead and nearer; with none behind, the next one up to
 * six hours ahead. The control records exactly the dose it names, for a take
 * and for a skip.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { GET as listGET } from "@/app/api/medications/route";
import { GET as complianceGET } from "@/app/api/medications/[id]/compliance/route";
import { POST as intakePOST } from "@/app/api/medications/[id]/intake/route";
import { opensIntakeForm } from "@/components/medications/use-card-intake";
import { cardIntakeBody } from "@/components/medications/use-medication-intake";
import {
  cardTakeSlot,
  type ResolvedDoseWire,
} from "@/lib/medications/dose-state/pill";

import { callRoute } from "../kit/call-route";
import { makeMedication, makeSession, makeUser } from "../kit/factories";
import { getPrismaClient, truncateAllTables } from "./setup";

vi.mock("@/lib/notifications/medication-intake-sync", () => ({
  queueMedicationIntakeSync: () => {},
}));

const prisma = getPrismaClient();

beforeEach(() => truncateAllTables(prisma));
afterEach(() => {
  vi.useRealTimers();
});

/** Berlin wall time on a December day, as an instant. */
const berlin = (local: string) => new Date(`${local}:00.000+01:00`);

const CASES: [string, string[], string, string][] = [
  ["last evening's open dose", ["23:30"], "10T00:10", "09T23:30"],
  ["the dose due in half an hour", ["08:00", "22:00"], "10T07:30", "10T08:00"],
  ["the open morning dose", ["08:00", "12:00"], "10T10:30", "10T08:00"],
  ["the latest of two due doses", ["07:00", "08:30"], "10T09:00", "10T08:30"],
  [
    "the due one, the next over an hour off",
    ["04:00", "08:00"],
    "10T06:45",
    "10T04:00",
  ],
  [
    "the due one, nearer than the next",
    ["06:30", "08:00"],
    "10T07:05",
    "10T06:30",
  ],
  [
    "the past dose, its window closed",
    ["08:00", "18:00"],
    "10T12:30",
    "10T08:00",
  ],
  [
    "the past dose, the next 90 minutes off",
    ["08:00", "14:00"],
    "10T12:30",
    "10T08:00",
  ],
  [
    "the next dose, 55 minutes off and nearer",
    ["08:00", "14:00"],
    "10T13:05",
    "10T14:00",
  ],
  [
    "the past dose, the next beyond an hour",
    ["08:00", "20:00"],
    "10T14:30",
    "10T08:00",
  ],
  [
    "the next dose, 55 minutes off, the past one still open",
    ["08:00", "12:00"],
    "10T11:05",
    "10T12:00",
  ],
  [
    "last evening's dose while it can still be taken",
    ["08:00", "23:30"],
    "10T03:30",
    "09T23:30",
  ],
  [
    "the next dose once last evening's can no longer be taken",
    ["08:00", "23:30"],
    "10T03:31",
    "10T08:00",
  ],
  [
    "the next dose an hour and a half later still",
    ["08:00", "23:30"],
    "10T05:00",
    "10T08:00",
  ],
];

async function setup(times: string[], at: string) {
  const now = berlin(`2026-12-${at}`);
  vi.useFakeTimers({ now, toFake: ["Date"] });
  const user = await makeUser({ timezone: "Europe/Berlin" });
  const auth = await makeSession(user);
  const medication = await makeMedication(
    user,
    { createdAt: new Date("2026-12-01T00:00:00.000Z") },
    [
      {
        windowStart: times[0],
        windowEnd: times[0],
        timesOfDay: times,
        scheduleType: "SCHEDULED",
      },
    ],
  );
  const record = async (body: Record<string, unknown>, status = 201) => {
    const res = await callRoute(intakePOST, {
      method: "POST",
      route: "/api/medications/{id}/intake",
      params: { id: medication.id },
      body,
      auth,
    });
    expect(res.status).toBe(status);
    const rows = await prisma.medicationIntakeEvent.findMany({
      where: {
        medicationId: medication.id,
        OR: [{ takenAt: { not: null } }, { skipped: true }],
      },
      select: { scheduledFor: true },
      orderBy: { scheduledFor: "asc" },
    });
    return rows.map((r) => r.scheduledFor.toISOString());
  };
  /** What the card's buttons record, from the reads the card makes. */
  const readControl = async () => {
    const list = await callRoute<{ nextDueAt: string | null }[]>(listGET, {
      method: "GET",
      route: "/api/medications",
      auth,
    });
    const compliance = await callRoute<{
      complianceDisplay: { currentDose: ResolvedDoseWire };
    }>(complianceGET, {
      method: "GET",
      route: "/api/medications/{id}/compliance",
      params: { id: medication.id },
      auth,
    });
    return cardTakeSlot(
      compliance.data.complianceDisplay.currentDose,
      list.data[0].nextDueAt,
      now,
    );
  };
  return { now, record, readControl };
}

describe("a take control names and records the dose that is due", () => {
  it.each(
    CASES.flatMap(([name, times, at, slot]) => [
      { name, times, at, slot, skipped: false },
      { name, times, at, slot, skipped: true },
    ]),
  )(
    "$name: $times at $at, skipped $skipped",
    async ({ times, at, slot, skipped }) => {
      const { readControl, record } = await setup(times, at);
      const named = await readControl();
      const expected = berlin(`2026-12-${slot}`).toISOString();
      const recorded = await record(cardIntakeBody(skipped, named));
      expect({ named: named?.at.toISOString(), recorded }).toEqual({
        named: expected,
        recorded: [expected],
      });
    },
  );
});

describe("with last evening's dose missed and the next beyond six hours", () => {
  // 23:30 can be taken until 03:30; at 05:00 the noon dose is seven hours off.
  const TIMES = ["12:00", "23:30"];

  it("the control records nothing and opens the form", async () => {
    const { now, readControl } = await setup(TIMES, "10T05:00");
    const slot = await readControl();
    expect(now < slot!.at).toBe(true);
    expect(opensIntakeForm(slot)).toBe(true);
  });

  it("while it can be taken the control records it", async () => {
    const { readControl } = await setup(TIMES, "10T03:30");
    const slot = await readControl();
    expect(slot?.at).toEqual(berlin("2026-12-09T23:30"));
    expect(opensIntakeForm(slot)).toBe(false);
  });

  it("a take that names no dose is kept as an extra one", async () => {
    const { now, record } = await setup(TIMES, "10T05:00");
    expect(await record({ skipped: false })).toEqual([now.toISOString()]);
  });
});

describe("a take that names no dose is filed by the server", () => {
  it.each(CASES)("%s: %s at %s", async (_name, times, at, slot) => {
    const { record } = await setup(times, at);
    expect(await record({ skipped: false })).toEqual([
      berlin(`2026-12-${slot}`).toISOString(),
    ]);
  });

  it("does not take the next dose when the late one is reported twice", async () => {
    const { record } = await setup(["08:00", "14:00"], "10T12:30");
    const morning = berlin("2026-12-10T08:00").toISOString();
    expect(await record({ skipped: false })).toEqual([morning]);
    vi.setSystemTime(berlin("2026-12-10T12:40"));
    expect(await record({ skipped: false }, 200)).toEqual([morning]);
    // Half an hour before 14:00 a take is the next dose, not a third report.
    vi.setSystemTime(berlin("2026-12-10T13:30"));
    expect(await record({ skipped: false })).toEqual([
      morning,
      berlin("2026-12-10T14:00").toISOString(),
    ]);
  });
});
