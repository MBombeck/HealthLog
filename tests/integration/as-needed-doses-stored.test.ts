/**
 * Every dose taken when needed is recorded, on a medication for as needed and
 * beside a plan. One beside a daily or weekly plan was answered with the
 * planned dose and stored nowhere. Two taps within a minute are one dose.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { POST as intakePOST } from "@/app/api/medications/[id]/intake/route";
import { POST as bulkPOST } from "@/app/api/medications/intake/bulk/route";
import { markMedicationTaken } from "@/lib/telegram-dose-writes";

import { callRoute } from "../kit/call-route";
import { makeSession, makeUser } from "../kit/factories";
import { getPrismaClient, truncateAllTables } from "./setup";

vi.mock("@/lib/notifications/medication-intake-sync", () => ({
  queueMedicationIntakeSync: () => {},
}));

const TZ = "Europe/Berlin";
/** A time on 1 July 2026 in Berlin. */
const at = (time: string) => new Date(`2026-07-01T${time}:00+02:00`);

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  await truncateAllTables(getPrismaClient());
});
afterEach(() => {
  vi.useRealTimers();
});

const plan = (time: string) => ({
  windowStart: time,
  windowEnd: time,
  timesOfDay: [time],
});
const DAILY = plan("08:00");
const WEEKLY = { ...plan("08:00"), rollingIntervalDays: 7 };
const AS_NEEDED = { ...plan("09:00"), scheduleType: "PRN" as const };

async function medication(schedules: object[], asNeeded = false) {
  const prisma = getPrismaClient();
  vi.setSystemTime(at("00:00"));
  const user = await makeUser({ timezone: TZ });
  const auth = await makeSession(user);
  const { id } = await prisma.medication.create({
    data: {
      userId: user.id,
      name: "Tablet",
      dose: "1",
      asNeeded,
      createdAt: at("00:00"),
      startsOn: new Date("2026-07-01T00:00:00Z"),
      schedules: { create: schedules as never },
    },
  });
  const page = async (
    time: string,
    body: Record<string, unknown> = {},
    key = crypto.randomUUID(),
  ) => {
    vi.setSystemTime(at(time));
    const res = await callRoute(intakePOST, {
      method: "POST",
      route: "/api/medications/{id}/intake",
      params: { id },
      auth,
      headers: { "idempotency-key": key },
      body: { skipped: false, takenAt: at(time).toISOString(), ...body },
    });
    expect(res.status).toBeLessThan(300);
  };
  const batch = async (time: string, key = crypto.randomUUID()) => {
    vi.setSystemTime(at(time));
    const res = await callRoute(bulkPOST, {
      method: "POST",
      route: "/api/medications/intake/bulk",
      auth,
      body: {
        entries: [
          {
            medicationId: id,
            skipped: false,
            idempotencyKey: key,
            takenAt: at(time).toISOString(),
            // The app gives the take's own time when it names no dose.
            scheduledFor: at(time).toISOString(),
          },
        ],
      },
    });
    expect(res.status).toBeLessThan(300);
  };
  const telegram = async (time: string, key = crypto.randomUUID()) => {
    vi.setSystemTime(at(time));
    await markMedicationTaken(user.id, id, key, "en", TZ);
  };
  const taken = () =>
    prisma.medicationIntakeEvent.count({
      where: { medicationId: id, takenAt: { not: null }, deletedAt: null },
    });
  const ways = {
    page,
    "page, naming its own time": (time: string) =>
      page(time, { scheduledFor: at(time).toISOString() }),
    "page, as an extra dose": (time: string) => page(time, { extraDose: true }),
    batch: (time: string) => batch(time),
    Telegram: (time: string) => telegram(time),
  };
  /** The page's own tap: its time is the server's, and each has a new key. */
  const tap = async (when: Date) => {
    vi.setSystemTime(when);
    const res = await callRoute(intakePOST, {
      method: "POST",
      route: "/api/medications/{id}/intake",
      params: { id },
      auth,
      headers: { "idempotency-key": crypto.randomUUID() },
      body: { skipped: false },
    });
    expect(res.status).toBeLessThan(300);
  };
  /** An entry of the form, in whole minutes, sent without a key. */
  const type = async (time: string, body: Record<string, unknown>) => {
    vi.setSystemTime(at("15:00"));
    const when = at(time).toISOString();
    const res = await callRoute(intakePOST, {
      method: "POST",
      route: "/api/medications/{id}/intake",
      params: { id },
      auth,
      body: {
        ...body,
        ...(body.skipped ? { scheduledFor: when } : { takenAt: when }),
      },
    });
    expect(res.status).toBeLessThan(300);
  };
  return {
    id,
    userId: user.id,
    page,
    batch,
    telegram,
    taken,
    tap,
    type,
    ways,
  };
}
type Way = keyof Awaited<ReturnType<typeof medication>>["ways"];
const WAYS: Way[] = [
  "page",
  "page, naming its own time",
  "page, as an extra dose",
  "batch",
  "Telegram",
];

describe.each(WAYS)("%s", (way) => {
  it.each([
    ["for as needed", [], true],
    ["with one plan for as needed", [AS_NEEDED], false],
  ])("a medication %s", async (_name, schedules, asNeeded) => {
    const { ways, taken } = await medication(schedules, asNeeded);
    for (const [n, time] of ["14:00", "14:02", "14:04", "15:00"].entries()) {
      await ways[way](time);
      expect(await taken(), time).toBe(n + 1);
    }
  });

  it.each([
    ["daily", DAILY],
    ["weekly", WEEKLY],
  ])("beside a %s plan", async (_name, planned) => {
    const { page, ways, taken } = await medication([planned, AS_NEEDED]);
    const named = { scheduledFor: at("08:00").toISOString() };
    await page("08:02", named);
    for (const [n, time] of ["09:10", "14:00", "14:02", "14:04"].entries()) {
      await ways[way](time);
      expect(await taken(), time).toBe(n + 2);
    }
  });
});

describe.each([
  ["a medication for as needed", [], true],
  ["a plan for as needed", [AS_NEEDED], false],
  ["a plan for as needed beside a daily one", [DAILY, AS_NEEDED], false],
])("two taps on %s", (_name, schedules, asNeeded) => {
  it.each([
    [2, 1],
    [59, 1],
    [60, 2],
    [61, 2],
  ])("%i seconds apart are %i", async (seconds, doses) => {
    const { id, userId, taken, tap } = await medication(schedules, asNeeded);
    const { id: stock } =
      await getPrismaClient().medicationInventoryItem.create({
        data: {
          userId,
          medicationId: id,
          state: "IN_USE",
          containerType: "BOTTLE",
          unitsTotal: 100,
          unitsRemaining: 100,
          firstUseAt: at("00:00"),
        },
      });
    for (const start of [at("08:02"), at("14:00")]) {
      await tap(start);
      await tap(new Date(start.getTime() + seconds * 1000));
    }
    expect(await taken()).toBe(2 * doses);
    const left = await getPrismaClient().medicationInventoryItem.findUnique({
      where: { id: stock },
    });
    expect(Number(left?.unitsRemaining)).toBe(100 - 2 * doses);
  });
});

describe("two entries typed for 14:00 and 14:01", () => {
  const typed = async (body: Record<string, unknown>, second = "14:01") => {
    const { id, type } = await medication([], true);
    await type("14:00", body);
    await type(second, body);
    return getPrismaClient().medicationIntakeEvent.count({
      where: {
        medicationId: id,
        deletedAt: null,
        OR: [{ takenAt: { not: null } }, { skipped: true }],
      },
    });
  };

  it.each([
    ["doses", { skipped: false }],
    ["extra doses", { skipped: false, extraDose: true }],
    ["skips", { skipped: true }],
  ])("are two %s", async (_name, body) => {
    expect(await typed(body)).toBe(2);
  });

  it.each([
    ["dose", { skipped: false }],
    ["extra dose", { skipped: false, extraDose: true }],
    ["skip", { skipped: true }],
  ])("are one %s when the minute is the same", async (_name, body) => {
    expect(await typed(body, "14:00")).toBe(1);
  });
});

it("the same request sent twice is one dose", async () => {
  const { page, batch, telegram, taken } = await medication([AS_NEEDED]);
  for (const key of ["first-request", "first-request"]) {
    await page("14:00", {}, key);
  }
  expect(await taken()).toBe(1);
  for (const key of ["second-request", "second-request"]) {
    await batch("15:00", key);
  }
  expect(await taken()).toBe(2);
  for (const key of ["third-request", "third-request"]) {
    await telegram("16:00", key);
  }
  expect(await taken()).toBe(3);
});

describe.each(["page", "batch", "Telegram"] as Way[])(
  "without a plan for as needed, %s",
  (way) => {
    it.each([
      ["a daily", [DAILY]],
      ["a weekly", [WEEKLY]],
    ])("a second tap on %s plan stays one dose", async (_name, schedules) => {
      const { page, ways, taken } = await medication(schedules);
      await page("08:02", { scheduledFor: at("08:00").toISOString() });
      await ways[way]("08:10");
      expect(await taken()).toBe(1);
    });
  },
);
