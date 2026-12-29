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
import { GET as detailGET } from "@/app/api/medications/[id]/route";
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
  ["the midnight dose, nearer", ["00:00", "12:00"], "10T23:50", "11T00:00"],
  [
    "the midnight dose, an hour off",
    ["00:00", "12:00"],
    "10T23:00",
    "11T00:00",
  ],
  ["the noon dose at 22:59", ["00:00", "12:00"], "10T22:59", "10T12:00"],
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

interface ControlRead {
  nextDueAt: string | null;
  lastTakenAt: string | null;
}

interface DoseWindow {
  timeOfDay: string;
  start: string;
  end: string;
}

async function setup(times: string[], at: string, doseWindows?: DoseWindow[]) {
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
        ...(doseWindows && { doseWindows: doseWindows as never }),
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
    const list = await callRoute<ControlRead[]>(listGET, {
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
    const detail = await callRoute<ControlRead>(detailGET, {
      method: "GET",
      route: "/api/medications/{id}",
      params: { id: medication.id },
      auth,
    });
    // The list feeds the card and the table, the single read the detail page.
    const [listed, onPage] = [list.data[0], detail.data].map((read) =>
      cardTakeSlot(
        compliance.data.complianceDisplay.currentDose,
        read,
        new Date(),
      ),
    );
    expect(onPage).toEqual(listed);
    return listed;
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

describe("a second tap within 15 minutes of a take", () => {
  const TIMES = ["08:00", "12:00"];
  const at = (clock: string) => vi.setSystemTime(berlin(`2026-12-10T${clock}`));

  it("opens the form for a dose hours ahead, then records it", async () => {
    const { readControl, record } = await setup(TIMES, "10T08:00");
    await record(cardIntakeBody(false, await readControl()));
    at("08:02");
    expect(opensIntakeForm(await readControl())).toBe(true);
    at("08:15");
    expect(opensIntakeForm(await readControl())).toBe(true);
    at("08:16");
    const noon = await readControl();
    expect(noon?.at).toEqual(berlin("2026-12-10T12:00"));
    expect(opensIntakeForm(noon)).toBe(false);
  });

  it("does not count a take that was undone", async () => {
    const { readControl, record } = await setup(TIMES, "10T08:00");
    await record(cardIntakeBody(false, await readControl()));
    await prisma.medicationIntakeEvent.updateMany({
      where: { takenAt: { not: null } },
      data: { deletedAt: new Date() },
    });
    at("08:02");
    const slot = await readControl();
    expect(slot?.at).toEqual(berlin("2026-12-10T08:00"));
    expect(opensIntakeForm(slot)).toBe(false);
  });

  it("counts from when it was taken, not from when it was entered", async () => {
    const { readControl, record } = await setup(TIMES, "10T08:30");
    const takenAt = berlin("2026-12-10T08:00").toISOString();
    await record({ skipped: false, takenAt });
    const slot = await readControl();
    expect(slot?.at).toEqual(berlin("2026-12-10T12:00"));
    expect(opensIntakeForm(slot)).toBe(false);
  });

  it("records a past dose at once, however recent the last take", async () => {
    const { readControl, record } = await setup(["08:00", "09:00"], "10T09:05");
    await record(cardIntakeBody(false, await readControl()));
    at("09:07");
    const morning = await readControl();
    expect(morning?.at).toEqual(berlin("2026-12-10T08:00"));
    expect(opensIntakeForm(morning)).toBe(false);
  });
});

describe("a take that names no dose is filed by the server", () => {
  it.each(CASES)("%s: %s at %s", async (_name, times, at, slot) => {
    const { record } = await setup(times, at);
    expect(await record({ skipped: false })).toEqual([
      berlin(`2026-12-${slot}`).toISOString(),
    ]);
    // Finding the dose writes no other: no row for the later ones.
    expect(await prisma.medicationIntakeEvent.count()).toBe(1);
  });

  describe("after the 08:00 dose was taken at 12:30", () => {
    const morning = berlin("2026-12-10T08:00").toISOString();
    const afternoon = berlin("2026-12-10T14:00").toISOString();
    const lateTake = async (doseWindows?: DoseWindow[]) => {
      const fixture = await setup(["08:00", "14:00"], "10T12:30", doseWindows);
      expect(await fixture.record({ skipped: false })).toEqual([morning]);
      return fixture;
    };

    it.each(["12:35", "12:59"])("a report at %s repeats it", async (clock) => {
      const { record } = await lateTake();
      vi.setSystemTime(berlin(`2026-12-10T${clock}`));
      expect(await record({ skipped: false }, 200)).toEqual([morning]);
    });

    it.each(["13:10", "14:05"])("a take at %s is the 14:00 dose", async (c) => {
      const { record } = await lateTake();
      vi.setSystemTime(berlin(`2026-12-10T${c}`));
      expect(await record({ skipped: false })).toEqual([morning, afternoon]);
      // Reported again it is that dose, not the morning one or an extra.
      vi.setSystemTime(berlin(`2026-12-10T${c}`).getTime() + 5 * 60_000);
      expect(await record({ skipped: false }, 200)).toEqual([
        morning,
        afternoon,
      ]);
    });

    it("the same with a narrow window that opens after the take", async () => {
      const { record } = await lateTake([
        { timeOfDay: "14:00", start: "13:55", end: "14:05" },
      ]);
      // Before the early grace of the window: no band holds 12:35 or 13:10.
      vi.setSystemTime(berlin("2026-12-10T12:35"));
      expect(await record({ skipped: false }, 200)).toEqual([morning]);
      vi.setSystemTime(berlin("2026-12-10T13:10"));
      expect(await record({ skipped: false })).toEqual([morning, afternoon]);
    });
  });

  it("reaches the midnight dose in the evening, whatever its window", async () => {
    // At 23:15 the midnight dose's own window and grace have not begun.
    const { record, readControl } = await setup(
      ["00:00", "12:00"],
      "10T23:15",
      [{ timeOfDay: "00:00", start: "00:00", end: "00:05" }],
    );
    const midnight = berlin("2026-12-11T00:00");
    expect((await readControl())?.at).toEqual(midnight);
    expect(await record({ skipped: false })).toEqual([midnight.toISOString()]);
  });

  it("with none open behind it is the midnight dose from 18:00 on", async () => {
    const { record } = await setup(["00:00", "12:00"], "10T12:00");
    const noon = berlin("2026-12-10T12:00").toISOString();
    expect(await record({ skipped: false })).toEqual([noon]);
    vi.setSystemTime(berlin("2026-12-10T18:00"));
    // The dose of 00:00 this morning is the open one behind it.
    const first = berlin("2026-12-10T00:00").toISOString();
    expect(await record({ skipped: false })).toEqual([first, noon]);
    vi.setSystemTime(berlin("2026-12-10T20:30"));
    expect(await record({ skipped: false })).toEqual([
      first,
      noon,
      berlin("2026-12-11T00:00").toISOString(),
    ]);
  });

  describe("with narrow windows of 08:00 and 09:30", () => {
    // The 08:00 dose's late tail runs until 09:25, over the 09:30 dose's hour.
    const NARROW: DoseWindow[] = [
      { timeOfDay: "08:00", start: "07:55", end: "08:05" },
      { timeOfDay: "09:30", start: "09:25", end: "09:35" },
    ];

    it.each([
      ["08:40", "08:00"],
      ["08:50", "09:30"],
      ["09:10", "09:30"],
    ])("at %s it is the %s dose", async (clock, slot) => {
      const { record } = await setup(["08:00", "09:30"], `10T${clock}`, NARROW);
      const expected = berlin(`2026-12-10T${slot}`);
      expect(await record({ skipped: false })).toEqual([
        expected.toISOString(),
      ]);
    });
  });
});
