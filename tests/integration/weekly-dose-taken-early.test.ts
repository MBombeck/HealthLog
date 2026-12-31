/**
 * A dose counted from the last one, taken days ahead beside another plan. Named
 * for the open dose it answers that dose and the next one is counted from the
 * take; unnamed it leaves the dose open, and the history can give it to it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as historyGET } from "@/app/api/medications/[id]/dose-history/route";
import {
  DELETE as eventDELETE,
  PUT as eventPUT,
} from "@/app/api/medications/[id]/intake/[eventId]/route";
import { POST as intakePOST } from "@/app/api/medications/[id]/intake/route";
import { POST as bulkPOST } from "@/app/api/medications/intake/bulk/route";
import { GET as todayGET } from "@/app/api/medications/intake/route";
import { callRoute } from "../kit/call-route";
import { makeSession, makeUser } from "../kit/factories";
import { getPrismaClient, truncateAllTables } from "./setup";

vi.mock("@/lib/notifications/medication-intake-sync", () => ({
  queueMedicationIntakeSync: () => {},
}));

const day = (n: number, time: string) =>
  new Date(`2026-07-${String(n).padStart(2, "0")}T${time}:00+02:00`);
const EARLY = day(6, "10:00");
const DUE = day(8, "09:00");

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  await truncateAllTables(getPrismaClient());
});
afterEach(() => {
  vi.useRealTimers();
});

const BESIDE = {
  "an as-needed plan": {
    windowStart: "08:00",
    windowEnd: "20:00",
    scheduleType: "PRN" as const,
  },
  "a daily one": {
    windowStart: "21:00",
    windowEnd: "21:00",
    timesOfDay: ["21:00"],
  },
};

async function world(beside: keyof typeof BESIDE) {
  const prisma = getPrismaClient();
  vi.setSystemTime(day(1, "00:00"));
  const user = await makeUser({ timezone: "Europe/Berlin" });
  const auth = await makeSession(user);
  const taken = [
    day(1, "09:00"),
    ...(beside === "a daily one"
      ? [1, 2, 3, 4, 5].map((n) => day(n, "21:00"))
      : []),
  ];
  const { id } = await prisma.medication.create({
    data: {
      userId: user.id,
      name: "Weekly",
      dose: "1",
      startsOn: new Date("2026-07-01T00:00:00Z"),
      schedules: {
        create: [
          {
            windowStart: "09:00",
            windowEnd: "09:00",
            timesOfDay: ["09:00"],
            rollingIntervalDays: 7,
          },
          BESIDE[beside],
        ],
      },
      intakeEvents: {
        create: taken.map((at) => ({
          userId: user.id,
          scheduledFor: at,
          takenAt: at,
        })),
      },
    },
  });
  vi.setSystemTime(EARLY);
  const takenAt = EARLY.toISOString();
  const row = (at = EARLY) =>
    prisma.medicationIntakeEvent.findFirstOrThrow({
      where: { medicationId: id, takenAt: at, deletedAt: null },
    });
  const event = async (
    handler: typeof eventPUT,
    method: "PUT" | "DELETE",
    body?: object,
    at?: Date,
  ) =>
    callRoute(handler, {
      method,
      route: "/api/medications/{id}/intake/{eventId}",
      params: { id, eventId: (await row(at)).id },
      auth,
      body,
    });
  return {
    row,
    take: (body: object) =>
      callRoute(intakePOST, {
        method: "POST",
        route: "/api/medications/{id}/intake",
        params: { id },
        auth,
        body: { takenAt, skipped: false, ...body },
      }),
    batch: (body: object) =>
      callRoute(bulkPOST, {
        method: "POST",
        route: "/api/medications/intake/bulk",
        auth,
        body: {
          entries: [
            { medicationId: id, takenAt, idempotencyKey: "early", ...body },
          ],
        },
      }),
    edit: (body: object, at?: Date) => event(eventPUT, "PUT", body, at),
    remove: () => event(eventDELETE, "DELETE"),
    /** The dose the history offers the take. */
    offered: async (at = EARLY) => {
      const { data } = await callRoute(historyGET, {
        method: "GET",
        route: "/api/medications/{id}/dose-history",
        params: { id },
        auth,
        query: {
          from: day(1, "00:00").toISOString(),
          to: day(7, "00:00").toISOString(),
        },
      });
      const { rows } = data as {
        rows: {
          intake: { takenAt: string | null } | null;
          nearestSlot?: { at: string; filled: boolean };
        }[];
      };
      return rows.find((r) => r.intake?.takenAt === at.toISOString())
        ?.nearestSlot;
    },
    /** Whether the weekly dose is asked for on that day. */
    asked: async (n: number) => {
      vi.setSystemTime(day(n, "10:00"));
      const { data } = await callRoute(todayGET, {
        method: "GET",
        route: "/api/medications/intake",
        auth,
        query: { scope: "today" },
      });
      vi.setSystemTime(EARLY);
      return (data as { scheduledAt: string; status: string }[]).some(
        (dose) =>
          dose.status === "pending" &&
          dose.scheduledAt === day(n, "09:00").toISOString(),
      );
    },
  };
}

type World = Awaited<ReturnType<typeof world>>;
const slot = DUE.toISOString();
const NAMED: Record<string, (w: World) => Promise<unknown>> = {
  "names the dose": (w) => w.take({ scheduledFor: slot }),
  "is pinned to it": (w) => w.take({ forceSlotInstant: slot }),
  "comes in a phone's batch": (w) => w.batch({ scheduledFor: slot }),
  "is pinned in a batch": (w) => w.batch({ forceSlotInstant: slot }),
  "is given to it in the history": async (w) => {
    await w.take({ extraDose: true });
    expect(await w.asked(8)).toBe(true);
    expect(await w.offered()).toMatchObject({ at: slot, filled: false });
    expect(await w.edit({ forceSlotInstant: slot })).toMatchObject({
      status: 200,
    });
  },
};

describe.each(Object.keys(BESIDE) as (keyof typeof BESIDE)[])(
  "a weekly dose taken two days early beside %s",
  (beside) => {
    it.each(Object.entries(NAMED))(
      "is answered when the take %s",
      async (_, take) => {
        const w = await world(beside);
        await take(w);
        expect((await w.row()).scheduledFor).toEqual(DUE);
        expect(await w.asked(8)).toBe(false);
        expect(await w.asked(13)).toBe(true);
      },
    );

    it.each<[string, (w: World) => Promise<unknown>]>([
      ["deleted", (w) => w.remove()],
      ["released", (w) => w.edit({ forceSlotInstant: null })],
    ])("is due on its old day once the take is %s", async (_, undo) => {
      const w = await world(beside);
      await w.take({ scheduledFor: slot });
      expect(await w.asked(8)).toBe(false);
      await undo(w);
      expect(await w.asked(8)).toBe(true);
      expect(await w.asked(13)).toBe(false);
    });

    it("offers it to no earlier extra dose once a later one has it", async () => {
      const w = await world(beside);
      await w.take({ extraDose: true });
      const later = day(6, "15:00");
      vi.setSystemTime(later);
      await w.take({ takenAt: later.toISOString(), extraDose: true });
      vi.setSystemTime(EARLY);
      expect(await w.offered()).toMatchObject({ at: slot, filled: false });
      await w.edit({ forceSlotInstant: slot }, later);
      expect((await w.offered())?.at).not.toBe(slot);
      expect((await w.offered())?.filled).not.toBe(false);
    });

    it.each<[string, object]>([
      ["names no dose", {}],
      ["names the one after", { scheduledFor: day(15, "09:00").toISOString() }],
    ])("stays open when the take %s", async (_, body) => {
      const w = await world(beside);
      await w.take(body);
      expect(await w.row()).toBeTruthy();
      expect(await w.asked(8)).toBe(true);
    });

    it.each([
      [day(7, "10:00"), true],
      [day(8, "07:30"), true],
      [day(8, "08:20"), false],
    ])("taken at %s without a name, still due: %s", async (at, isDue) => {
      const w = await world(beside);
      vi.setSystemTime(at);
      await w.take({ takenAt: at.toISOString() });
      expect(await w.asked(8)).toBe(isDue);
      expect(await w.asked(15)).toBe(!isDue);
    });
  },
);

it("offers a take its own free slot before the weekly dose", async () => {
  // The daily dose of the 6th at 21:00 is open, and nearer to the take.
  const w = await world("a daily one");
  const evening = day(6, "20:50");
  vi.setSystemTime(evening);
  await w.take({ takenAt: evening.toISOString(), extraDose: true });
  vi.setSystemTime(day(6, "23:00"));
  expect(await w.offered(evening)).toMatchObject({
    at: day(6, "21:00").toISOString(),
    filled: false,
  });
});

it("records a second as-needed dose half an hour later", async () => {
  const w = await world("an as-needed plan");
  const next = day(6, "10:30");
  for (const at of [EARLY, next]) {
    vi.setSystemTime(at);
    await w.take({ takenAt: at.toISOString() });
  }
  const taken = await getPrismaClient().medicationIntakeEvent.findMany({
    where: { takenAt: { gte: EARLY } },
    orderBy: { takenAt: "asc" },
  });
  expect(taken.map((row) => row.takenAt)).toEqual([EARLY, next]);
});
