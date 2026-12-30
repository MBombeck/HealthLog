/**
 * The amount of a dose, on every read a client offers doses from.
 *
 * The today list, the dose history and `complianceDisplay.currentDose` resolve
 * it from the plan the slot belongs to. Each is called through its route
 * against the real tables, so the published contract is checked with it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cookieJar, headerJar } from "./mock-next-headers";
import { getPrismaClient, truncateAllTables } from "./setup";
import { GET as readToday } from "@/app/api/medications/intake/route";
import { GET as readHistory } from "@/app/api/medications/[id]/dose-history/route";
import { buildCompliancePayload } from "@/lib/medications/compliance-payload";
import { SLOT_DOSE_MEDICATION_SELECT } from "@/lib/medications/scheduling/slot-dose";
import type { SlotDose } from "@/lib/medications/slot-dose-text";
import {
  makeMedication,
  makeSession,
  makeToken,
  makeUser,
  type BearerFixture,
  type SessionFixture,
} from "../kit/factories";
import { callRoute } from "../kit/call-route";

vi.mock("next/headers", async () =>
  (await import("./medication-dose-state-fixtures")).nextHeadersMock(),
);

const TZ = "Europe/Berlin";
/** Tuesday 2026-01-13, 08:00 in Berlin. */
const SLOT = new Date("2026-01-13T07:00:00.000Z");
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

const at = (time: string) => new Date(`2026-01-13T${time}:00.000Z`);

beforeEach(async () => {
  vi.useFakeTimers({ now: at("07:10"), toFake: ["Date"] });
  await truncateAllTables(getPrismaClient());
  cookieJar.clear();
  headerJar.clear();
});

afterEach(() => {
  vi.useRealTimers();
});

type Plan = NonNullable<Parameters<typeof makeMedication>[2]>[number];

const daily = (plan: Plan = {}): Plan => ({
  windowStart: "08:00",
  windowEnd: "09:00",
  timesOfDay: ["08:00"],
  rrule: "FREQ=DAILY",
  ...plan,
});

/** A medication of one tablet since the start of the year, and its plans. */
async function medicationWith(plans: Plan[], dose = "1 tablets") {
  const user = await makeUser({ timezone: TZ });
  const medication = await makeMedication(
    user,
    {
      dose,
      unitsPerDose: 1,
      createdAt: new Date("2026-01-01T00:00:00Z"),
    },
    plans,
  );
  return { user, medication, auth: await makeSession(user) };
}

interface TodayRow {
  id: string;
  scheduledAt: string;
  slotDose: SlotDose | null;
  doseTaken: string | null;
}

async function today(auth: SessionFixture | BearerFixture) {
  return callRoute<TodayRow[]>(readToday, {
    method: "GET",
    route: "/api/medications/intake",
    query: { scope: "today" },
    auth,
  });
}

interface HistoryRow {
  timeOfDay: string;
  status: string;
  slotDose: SlotDose | null;
}

async function history(
  auth: SessionFixture,
  id: string,
): Promise<HistoryRow[]> {
  const { status, data } = await callRoute<{ rows: HistoryRow[] }>(
    readHistory,
    {
      method: "GET",
      route: "/api/medications/{id}/dose-history",
      params: { id },
      query: {
        from: at("00:00").toISOString(),
        to: at("22:30").toISOString(),
      },
      auth,
    },
  );
  expect(status).toBe(200);
  return data.rows;
}

async function currentDose(medicationId: string, userId: string) {
  const row = await getPrismaClient().medication.findUniqueOrThrow({
    where: { id: medicationId },
    select: {
      ...SLOT_DOSE_MEDICATION_SELECT,
      asNeeded: true,
      trackIntake: true,
      active: true,
      pausedAt: true,
      pauseEras: true,
    },
  });
  const { complianceDisplay } = await buildCompliancePayload(row, userId, TZ);
  return complianceDisplay!.currentDose;
}

describe("the today list", () => {
  it("names the amount of the plan whose weekday it is", async () => {
    const { auth } = await medicationWith([
      daily({ rrule: "FREQ=WEEKLY;BYDAY=MO", dose: "1 tablets" }),
      daily({ rrule: "FREQ=WEEKLY;BYDAY=TU", dose: "0.5 tablets" }),
    ]);
    const { status, data } = await today(auth);
    expect(status).toBe(200);
    expect(data).toHaveLength(1);
    expect(data[0].slotDose).toMatchObject({
      dose: "0.5 tablets",
      differs: true,
      ambiguous: false,
    });
  });

  it("carries the amount written with a dose, or null", async () => {
    const { user, medication, auth } = await medicationWith([
      daily(),
      daily({ windowStart: "07:00", timesOfDay: ["07:00"] }),
    ]);
    const taken = (scheduledFor: Date, doseTaken: string | null) => ({
      userId: user.id,
      medicationId: medication.id,
      scheduledFor,
      takenAt: scheduledFor,
      doseTaken,
    });
    await getPrismaClient().medicationIntakeEvent.createMany({
      data: [taken(at("06:00"), "2 tablets"), taken(SLOT, null)],
    });
    const { data } = await today(auth);
    expect(data.map((row) => [row.doseTaken, row.slotDose])).toEqual([
      ["2 tablets", null],
      [null, null],
    ]);
  });

  it("answers no token that may only write", async () => {
    const { user } = await medicationWith([daily()]);
    const auth = await makeToken(user, { permissions: ["medication:ingest"] });
    const { status, data } = await today(auth);
    expect(status).toBe(403);
    expect(data).toBeNull();
  });

  const two = { dose: "2 tablets", units: 2, ambiguous: false };
  it.each([
    ["due", "07:10", [["2 tablets", 2]], two],
    ["missed for hours", "15:00", [["2 tablets", 2]], two],
    [
      "one of two plans that disagree",
      "15:00",
      [
        ["2 tablets", 2],
        ["3 tablets", 3],
      ],
      { dose: null, ambiguous: true },
    ],
  ] as const)(
    "gives a dose that is %s the amount the current dose has",
    async (_name, time, plans, expected) => {
      vi.setSystemTime(at(time));
      const { user, medication, auth } = await medicationWith(
        plans.map(([dose, unitsPerDose]) => daily({ dose, unitsPerDose })),
      );
      const { data } = await today(auth);
      const row = data.find((r) => r.scheduledAt === SLOT.toISOString());
      expect(row?.slotDose).toMatchObject(expected);

      const current = await currentDose(medication.id, user.id);
      expect(current.pastOpenAt).toEqual(SLOT);
      expect(current.slotDose).toEqual(row?.slotDose);
    },
  );
});

describe("the dose history", () => {
  it("names the amount of a dose still to record, and of no other", async () => {
    const { user, medication, auth } = await medicationWith(
      [daily({ timesOfDay: ["08:00", "20:00"], dose: "3 tablets" })],
      "10 mg",
    );
    await getPrismaClient().medicationIntakeEvent.create({
      data: {
        userId: user.id,
        medicationId: medication.id,
        scheduledFor: SLOT,
        takenAt: at("07:05"),
      },
    });
    const amounts = async (now: Date) => {
      vi.setSystemTime(now);
      const rows = await history(auth, medication.id);
      return ["08:00", "20:00"].map(
        (time) => rows.find((r) => r.timeOfDay === time)!.slotDose?.dose,
      );
    };
    // The evening dose is missed: that night, the morning after, two days on.
    const night = at("22:30");
    expect(await amounts(night)).toEqual([undefined, "3 tablets"]);
    expect(await amounts(new Date(night.getTime() + 6 * HOUR))).toEqual([
      undefined,
      "3 tablets",
    ]);
    expect(await amounts(new Date(night.getTime() + 2 * DAY))).toEqual([
      undefined,
      undefined,
    ]);
  });

  it.each([
    [
      "points to the plan where the plan of that day had another amount",
      "2 tablets",
      { dose: null, units: null, unit: null, differs: true, ambiguous: false },
    ],
    // The same amount as today, but nobody knows it held on that day.
    ["says nothing where it had the same", "3 tablets", null],
  ])("%s", async (_name, dose, expected) => {
    const { medication, auth } = await medicationWith(
      [daily({ dose: "3 tablets" })],
      "10 mg",
    );
    await getPrismaClient().medicationScheduleRevision.create({
      data: {
        medicationId: medication.id,
        validFrom: new Date("2026-01-01T00:00:00Z"),
        validUntil: at("12:00"),
        payload: [
          {
            timesOfDay: ["08:00"],
            windowStart: "08:00",
            windowEnd: "08:00",
            dose,
          },
        ],
      },
    });
    vi.setSystemTime(new Date(SLOT.getTime() + 3 * DAY));
    const row = (await history(auth, medication.id)).find(
      (r) => r.timeOfDay === "08:00",
    )!;
    expect(row.status).toBe("missed");
    expect(row.slotDose).toEqual(expected);
  });
});
