/**
 * A plan "every N days after the last dose": the next dose is recorded when it
 * is due. The window of a dose reaches five days back, over the whole interval
 * of a plan of two to five days, and the tap on the dose due was answered with
 * the one before it: "already taken", nothing stored, and the list kept asking.
 * The tap is the card's own: its hook and body, on the server's own answers.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ post: vi.fn() }));
vi.mock("@/lib/api/api-fetch", async (original) => ({
  ...(await original<typeof import("@/lib/api/api-fetch")>()),
  apiPost: api.post,
}));
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), info: vi.fn(), error: vi.fn() },
}));
vi.mock("@/lib/notifications/medication-intake-sync", () => ({
  queueMedicationIntakeSync: () => {},
}));

import { QueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import { GET as complianceGET } from "@/app/api/medications/[id]/compliance/route";
import { POST as intakePOST } from "@/app/api/medications/[id]/intake/route";
import { POST as bulkPOST } from "@/app/api/medications/intake/bulk/route";
import { GET as listGET } from "@/app/api/medications/route";
import { runRecordIntake } from "@/components/medications/use-medication-intake";
import { cardTakeSlot } from "@/lib/medications/dose-state/pill";
import { markMedicationTaken } from "@/lib/telegram-dose-writes";

import { callRoute } from "../kit/call-route";
import { makeSession, makeUser } from "../kit/factories";
import { getPrismaClient, truncateAllTables } from "./setup";

const TZ = "Europe/Berlin";
const DAY_MS = 24 * 60 * 60 * 1000;
/** A time in Berlin, `day` days into July 2026. */
const at = (day: number, time: string) =>
  new Date(Date.parse(`2026-07-01T${time}:00+02:00`) + (day - 1) * DAY_MS);

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.mocked(toast.info).mockClear();
  await truncateAllTables(getPrismaClient());
});
afterEach(() => {
  vi.useRealTimers();
});

async function every(days: number, time = "09:00") {
  const prisma = getPrismaClient();
  vi.setSystemTime(at(1, "00:00"));
  const user = await makeUser({ timezone: TZ });
  const auth = await makeSession(user);
  const { id } = await prisma.medication.create({
    data: {
      userId: user.id,
      name: "Tablet",
      dose: "1",
      createdAt: at(1, "00:00"),
      startsOn: new Date("2026-07-01T00:00:00Z"),
      schedules: {
        create: [
          {
            windowStart: time,
            windowEnd: time,
            timesOfDay: [time],
            rollingIntervalDays: days,
          },
        ],
      },
    },
  });
  api.post.mockImplementation(async (_url: string, body: object) => {
    const res = await callRoute(intakePOST, {
      method: "POST",
      route: "/api/medications/{id}/intake",
      params: { id },
      auth,
      headers: { "idempotency-key": crypto.randomUUID() },
      body,
    });
    expect(res.status).toBeLessThan(300);
    return res.data;
  });
  /** What the list and the card's block say now. */
  const shown = async () => {
    const list = await callRoute(listGET, {
      method: "GET",
      route: "/api/medications",
      auth,
    });
    const card = await callRoute(complianceGET, {
      method: "GET",
      route: "/api/medications/{id}/compliance",
      params: { id },
      auth,
    });
    return {
      nextDueAt: (list.data as Array<{ nextDueAt: string | null }>)[0]!
        .nextDueAt,
      dose: (
        card.data as {
          complianceDisplay: {
            currentDose: Parameters<typeof cardTakeSlot>[0];
          };
        }
      ).complianceDisplay.currentDose,
    };
  };
  /** The phone apps' pin: a dose more than one hour ahead, up to six. */
  const pinned = async (route: "batch" | "single", pin: Date) => {
    const named = {
      skipped: false,
      takenAt: new Date().toISOString(),
      forceSlotInstant: pin.toISOString(),
    };
    const idempotencyKey = crypto.randomUUID();
    if (route === "single") {
      return callRoute(intakePOST, {
        method: "POST",
        route: "/api/medications/{id}/intake",
        params: { id },
        auth,
        headers: { "idempotency-key": idempotencyKey },
        body: named,
      });
    }
    const entry = {
      ...named,
      medicationId: id,
      idempotencyKey,
      scheduledFor: pin.toISOString(),
    };
    return callRoute(bulkPOST, {
      method: "POST",
      route: "/api/medications/intake/bulk",
      auth,
      body: { entries: [entry] },
    });
  };
  const ways = {
    card: async (skipped = false) => {
      const { dose, nextDueAt } = await shown();
      await runRecordIntake({
        medication: { id, name: "Tablet" },
        skipped,
        slot: cardTakeSlot(dose, nextDueAt, new Date()),
        t: (key) => key,
        queryClient: new QueryClient(),
        setIntakeLoading: () => {},
        undoIntake: () => {},
        formatTime: (time) => time.toISOString(),
      });
    },
    batch: async () => {
      const now = new Date().toISOString();
      const res = await callRoute(bulkPOST, {
        method: "POST",
        route: "/api/medications/intake/bulk",
        auth,
        body: {
          entries: [
            {
              medicationId: id,
              skipped: false,
              idempotencyKey: crypto.randomUUID(),
              takenAt: now,
              scheduledFor: now,
            },
          ],
        },
      });
      expect(res.status).toBeLessThan(300);
    },
    Telegram: async () => {
      await markMedicationTaken(user.id, id, crypto.randomUUID(), "en", TZ);
    },
  };
  const answered = (skipped: boolean) =>
    prisma.medicationIntakeEvent.count({
      where: {
        medicationId: id,
        deletedAt: null,
        ...(skipped ? { skipped } : { takenAt: { not: null } }),
      },
    });
  return { ways, pinned, shown, answered };
}

const INTERVALS = [1, 2, 3, 4, 5, 6, 7, 14];

describe.each(["card", "batch", "Telegram"] as const)("%s", (way) => {
  it.each(INTERVALS)("the dose due after %i days", async (days) => {
    const { ways, shown, answered } = await every(days);
    for (let dose = 0; dose < 3; dose++) {
      const day = 1 + dose * days;
      // A little earlier and later than the dose before.
      vi.setSystemTime(at(day, ["09:05", "08:40", "12:30"][dose]!));
      await ways[way]();
      expect(await answered(false), `dose ${dose + 1}`).toBe(dose + 1);
      const { nextDueAt } = await shown();
      expect(new Date(nextDueAt!)).toEqual(at(day + days, "09:00"));
    }
    expect(toast.info).not.toHaveBeenCalled();
  });
});

it.each(INTERVALS)("the dose due after %i days, skipped", async (days) => {
  const { ways, answered } = await every(days);
  vi.setSystemTime(at(1, "09:05"));
  await ways.card();
  vi.setSystemTime(at(1 + days, "09:05"));
  await ways.card(true);
  expect(await answered(true)).toBe(1);
  expect(await answered(false)).toBe(1);
});

it.each(INTERVALS)(
  "a second tap on a dose just taken, every %i days",
  async (days) => {
    const { ways, answered } = await every(days);
    vi.setSystemTime(at(1, "09:05"));
    await ways.batch();
    vi.setSystemTime(at(1, "09:30"));
    await ways.batch();
    await ways.Telegram();
    expect(await answered(false)).toBe(1);
  },
);

/** Due on day 1 and on day 1 + `days`; the first dose is on record. */
async function secondDose(days: number, time: string) {
  const plan = await every(days, time);
  vi.setSystemTime(at(1, time));
  await plan.ways.batch();
  const due = new Date((await plan.shown()).nextDueAt!);
  expect(due).toEqual(at(1 + days, time));
  return { ...plan, due };
}
const HOUR_MS = 60 * 60 * 1000;

describe.each(["batch", "single", "card"] as const)(
  "the next dose tapped early, %s",
  (way) => {
    it.each(
      [2, 3, 7, 14].flatMap((days) =>
        [1.5, 3, 6].map((hours) => [days, hours] as const),
      ),
    )("every %i days, %d hours early", async (days, hours) => {
      const { ways, pinned, shown, answered, due } = await secondDose(
        days,
        "09:00",
      );
      vi.setSystemTime(new Date(due.getTime() - hours * HOUR_MS));
      if (way === "card") await ways.card();
      else expect((await pinned(way, due)).status).toBeLessThan(300);
      expect(await answered(false)).toBe(2);
      // It was the dose of that day: the plan goes on from it.
      const { nextDueAt } = await shown();
      expect(new Date(nextDueAt!)).toEqual(at(1 + 2 * days, "09:00"));
    });

    it("the evening before a dose due at night", async () => {
      const { ways, pinned, shown, answered, due } = await secondDose(
        7,
        "03:00",
      );
      vi.setSystemTime(at(7, "22:00"));
      if (way === "card") await ways.card();
      else expect((await pinned(way, due)).status).toBeLessThan(300);
      expect(await answered(false)).toBe(2);
      // Counted from the day it was taken, as any early dose is.
      const { nextDueAt } = await shown();
      expect(new Date(nextDueAt!)).toEqual(at(14, "03:00"));
    });
  },
);

it.each(["batch", "single"] as const)(
  "a pin on no dose of the plan stays refused, %s",
  async (way) => {
    const { pinned, answered, due } = await secondDose(7, "09:00");
    vi.setSystemTime(new Date(due.getTime() - 3 * HOUR_MS));
    await pinned(way, new Date(due.getTime() + HOUR_MS));
    vi.setSystemTime(new Date(due.getTime() - 7 * HOUR_MS));
    await pinned(way, due);
    expect(await answered(false)).toBe(1);
  },
);
