/**
 * The confirmation of a dose names the slot the other phone withdraws its
 * reminder of. It names a dose the list stopped asking for, and never one the
 * list still asks for: a second take on the day of the last one can put a plan
 * counted from it on the same next date again.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { announced } = vi.hoisted(() => ({ announced: [] as DoseEvent[] }));
vi.mock("@/lib/notifications/medication-intake-sync", () => ({
  queueMedicationIntakeSync: () => {},
}));
vi.mock(
  "@/lib/notifications/medication-intake-recorded",
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    announceRecorded: async ({ events }: { events: readonly DoseEvent[] }) => {
      announced.push(...events);
    },
  }),
);

import {
  DELETE as eventDELETE,
  PUT as eventPUT,
} from "@/app/api/medications/[id]/intake/[eventId]/route";
import { POST as intakePOST } from "@/app/api/medications/[id]/intake/route";
import { buildMedicationsList } from "@/lib/medications/list-read";
import {
  intakeRecordedEventOf,
  type DoseEvent,
} from "@/lib/notifications/medication-intake-recorded";
import { callRoute } from "../kit/call-route";
import { makeMedication, makeSession, makeUser } from "../kit/factories";
import { getPrismaClient, truncateAllTables } from "./setup";

const TZ = "Europe/Berlin";
/** A local time in July 2026. */
const at = (day: number, time: string) =>
  new Date(`2026-07-${String(day).padStart(2, "0")}T${time}:00+02:00`);

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  await truncateAllTables(getPrismaClient());
});
afterEach(() => {
  vi.useRealTimers();
});

const plan = (time: string, rollingIntervalDays: number | null = null) => ({
  windowStart: time,
  windowEnd: time,
  timesOfDay: [time],
  rollingIntervalDays,
});

/** The rolling dose is taken on the 1st at 09:05; the next is `every` on. */
const PLANS: [string, number, ReturnType<typeof plan>[]][] = [
  ["every 7 days", 7, [plan("09:00", 7)]],
  ["every 2 days", 2, [plan("09:00", 2)]],
  [
    "every 3 days beside an evening tablet",
    3,
    [plan("09:00", 3), plan("21:00")],
  ],
  ["every 7 days beside every 3", 3, [plan("09:00", 3), plan("10:00", 7)]],
];

async function world(schedules: ReturnType<typeof plan>[]) {
  vi.setSystemTime(at(1, "00:00"));
  const user = await makeUser({ timezone: TZ });
  const auth = await makeSession(user);
  const { id } = await makeMedication(
    user,
    { startsOn: at(1, "02:00"), createdAt: at(1, "00:00") },
    schedules,
  );
  /** The dose the list asks for. */
  const asked = async () => {
    const [listed] = await buildMedicationsList(user.id, TZ);
    return new Date(listed!.nextDueAt as string).getTime();
  };
  /** One write: the dose asked for before and after, and the ones named. */
  const step = async (
    now: Date,
    write: () => Promise<{ status: number }>,
    /** With one plan the edited time falls to the slot of the first take. */
    mayRefuse = false,
  ) => {
    vi.setSystemTime(now);
    const before = await asked();
    announced.length = 0;
    const { status } = await write();
    if (!(mayRefuse && status === 422)) expect(status).toBeLessThan(300);
    const after = await asked();
    const named: { outcome: string; slot: number | null }[] = [];
    for (const event of announced) {
      const told = await intakeRecordedEventOf(user.id, event);
      if (!told) continue;
      const slot = told.slotInstant?.getTime() ?? null;
      named.push({ outcome: told.outcome, slot });
      // The rule itself, whatever was done.
      if (told.outcome === "reopened") expect(slot).toBe(after);
      else expect(slot).not.toBe(after);
    }
    return { before, after, named };
  };
  const take = (now: Date, body: object = {}) =>
    step(now, () =>
      callRoute(intakePOST, {
        method: "POST",
        route: "/api/medications/{id}/intake",
        params: { id },
        auth,
        body: { takenAt: now.toISOString(), skipped: false, ...body },
      }),
    );
  const change = (now: Date, method: "PUT" | "DELETE", body?: object) =>
    step(
      now,
      async () => {
        const last =
          await getPrismaClient().medicationIntakeEvent.findFirstOrThrow({
            where: {
              medicationId: id,
              deletedAt: null,
              OR: [{ takenAt: { not: null } }, { skipped: true }],
            },
            orderBy: { updatedAt: "desc" },
          });
        return callRoute(method === "PUT" ? eventPUT : eventDELETE, {
          method,
          route: "/api/medications/{id}/intake/{eventId}",
          params: { id, eventId: last.id },
          auth,
          body,
        });
      },
      method === "PUT",
    );
  for (const { timesOfDay } of schedules) {
    const [time] = timesOfDay;
    await take(new Date(+at(1, time!) + 5 * 60_000), {
      scheduledFor: at(1, time!).toISOString(),
    });
  }
  return { take, change, asked };
}

describe.each(PLANS)("%s", (_, every, schedules) => {
  const due = at(1 + every, "09:00");
  const name = { scheduledFor: due.toISOString() };

  it.each([
    ["named for the next dose", name],
    ["pinned to nothing", { extraDose: true }],
    ["without a name", {}],
  ])("a second take the same day, %s", async (_how, body) => {
    const w = await world(schedules);
    await w.take(at(1, "16:00"), body);
    await w.change(at(1, "16:10"), "PUT", {
      takenAt: at(1, "15:30").toISOString(),
    });
    await w.change(at(1, "16:20"), "DELETE");
  });

  it.each([
    ["on time", 5, {}],
    ["two hours late", 120, {}],
    ["skipped", 5, { skipped: true, takenAt: undefined }],
  ])("an answer to the open dose is named, %s", async (_how, late, body) => {
    const w = await world(schedules);
    if (schedules.some((s) => s.timesOfDay[0] === "21:00")) {
      for (let day = 2; day < 1 + every; day++) {
        await w.take(at(day, "21:05"), {
          scheduledFor: at(day, "21:00").toISOString(),
        });
      }
    }
    const now = new Date(+due + late * 60_000);
    const answered = await w.take(now, { ...name, ...body });
    expect(answered.before).toBe(+due);
    expect(answered.after).toBeGreaterThan(+due);
    expect(answered.named.map((n) => n.slot)).toEqual([+due]);

    // Corrected by some minutes it stays answered.
    if (!("skipped" in body)) {
      const corrected = await w.change(new Date(+now + 30_000), "PUT", {
        takenAt: new Date(+now - 3 * 60_000).toISOString(),
      });
      expect(corrected.after).toBe(answered.after);
    }
    const undone = await w.change(new Date(+now + 60_000), "DELETE");
    expect(undone.after).toBe(+due);
    expect(undone.named).toEqual([{ outcome: "reopened", slot: +due }]);
  });
});
