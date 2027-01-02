/**
 * A medication with one plan or several, its doses recorded through the real
 * routes, and what every surface asks for afterwards. Times are Berlin, in
 * July 2026: "7 21:00" is 21:00 on the 7th.
 */
import { expect, vi } from "vitest";

import { GET as historyGET } from "@/app/api/medications/[id]/dose-history/route";
import { GET as complianceGET } from "@/app/api/medications/[id]/compliance/route";
import { DELETE as intakeDELETE } from "@/app/api/medications/[id]/intake/[eventId]/route";
import { POST as intakePOST } from "@/app/api/medications/[id]/intake/route";
import { PUT as medicationPUT } from "@/app/api/medications/[id]/route";
import { POST as bulkPOST } from "@/app/api/medications/intake/bulk/route";
import { GET as todayGET } from "@/app/api/medications/intake/route";
import { GET as resolvedSlotsGET } from "@/app/api/medications/resolved-slots/route";
import { GET as listGET } from "@/app/api/medications/route";
import type { LedgerRow } from "@/components/medications/dose-history-ledger-compute";
import { buildMedsTodayBlock } from "@/lib/dashboard/meds-today";
import {
  loadReminderSlots,
  reminderSlotKey,
} from "@/lib/medications/scheduling/reminder-slots";
import { openActivityDoses } from "@/lib/push-relay/live-activity";
import { localHmAsUtc } from "@/lib/tz/local-day";

import { getPrismaClient } from "../integration/setup";
import { callRoute } from "./call-route";
import { makeSession, makeUser } from "./factories";

const TZ = "Europe/Berlin";
const prisma = getPrismaClient();

/** "7 21:00" is 21:00 in Berlin on 7 July 2026. */
export function at(clock: string): Date {
  const [day, time] = clock.split(" ");
  const [hour, minute] = time!.split(":").map(Number);
  const noon = new Date(Date.UTC(2026, 6, Number(day), 10));
  return localHmAsUtc(noon, TZ, hour!, minute!);
}

export function clockOf(instant: Date | string | null | undefined): string {
  if (!instant) return "none";
  const [date, time] = new Date(instant)
    .toLocaleString("sv-SE", { timeZone: TZ })
    .split(" ");
  // Counted on past the end of the month, as `at` reads it.
  const day = (Date.parse(date!) - Date.UTC(2026, 5, 30)) / 86_400_000;
  return `${day} ${time!.slice(0, 5)}`;
}

export type Way = "page" | "batch";

export interface Plan {
  times: string[];
  /** Counted from the last dose, every so many days. */
  every?: number;
  /** On fixed weekdays. */
  days?: string;
  /** Taken when needed: the row has no doses. */
  asNeeded?: true;
}
export const daily = (...times: string[]): Plan => ({ times });
export const fromLast = (every: number, time: string): Plan => ({
  times: [time],
  every,
});
export const onDays = (days: string, time: string): Plan => ({
  times: [time],
  days,
});

const scheduleOf = ({ times, every, days, asNeeded }: Plan) => ({
  windowStart: times[0]!,
  windowEnd: times.at(-1)!,
  timesOfDay: times,
  ...(every && { rollingIntervalDays: every }),
  ...(days && { rrule: `FREQ=WEEKLY;BYDAY=${days}` }),
  ...(asNeeded && { scheduleType: "PRN" as const }),
});

export async function start(
  plans: Plan[],
  taken: string[],
  addedAt = "1 00:00",
) {
  vi.setSystemTime(at(addedAt));
  const user = await makeUser({ timezone: TZ });
  const auth = await makeSession(user);
  const { id } = await prisma.medication.create({
    data: {
      userId: user.id,
      name: "Tablet",
      dose: "1",
      createdAt: at(addedAt),
      startsOn:
        at(addedAt) < at("1 00:00")
          ? at(addedAt)
          : new Date("2026-07-01T00:00:00Z"),
      schedules: {
        create: plans.map(scheduleOf),
      },
      // Every earlier dose on its minute.
      intakeEvents: {
        create: taken.map((clock) => ({
          userId: user.id,
          scheduledFor: at(clock),
          takenAt: at(clock),
          source: "WEB" as const,
        })),
      },
    },
  });
  return journeyOf(user, auth, id);
}

/** The journey of a medication that is there already, as after a restore. */
export function journeyOf(
  user: Awaited<ReturnType<typeof makeUser>>,
  auth: Awaited<ReturnType<typeof makeSession>>,
  id: string,
) {
  /** What became of a take: the slot it stands on, and the answer given. */
  const outcome = async (when: string, repeat: boolean) => {
    const rows = await prisma.medicationIntakeEvent.findMany({
      where: {
        medicationId: id,
        // An extra dose can stand a millisecond beside its minute.
        takenAt: { gte: at(when), lt: new Date(+at(when) + 1000) },
        deletedAt: null,
      },
    });
    expect(rows.length).toBeLessThan(2);
    return {
      stored: rows[0] ? clockOf(rows[0].scheduledFor) : null,
      alreadyTaken: repeat,
    };
  };
  const page = async (when: string, body: Record<string, unknown>) => {
    vi.setSystemTime(at(when));
    const res = await callRoute(intakePOST, {
      method: "POST",
      route: "/api/medications/{id}/intake",
      params: { id },
      auth,
      body,
    });
    expect(res.status).toBeLessThan(300);
    return outcome(
      when,
      (res.data as { alreadyTaken?: boolean }).alreadyTaken === true,
    );
  };

  return {
    user,
    medicationId: id,
    auth,
    /** The plans as the edit form saves them. */
    change: async (when: string, next: Plan[]) => {
      vi.setSystemTime(at(when));
      const { status } = await callRoute(medicationPUT, {
        method: "PUT",
        route: "/api/medications/{id}",
        params: { id },
        auth,
        body: { schedules: next.map(scheduleOf) },
      });
      expect(status).toBe(200);
    },
    skip: (when: string, named: string) =>
      page(when, { skipped: true, scheduledFor: at(named).toISOString() }),
    extra: (when: string) =>
      page(when, {
        takenAt: at(when).toISOString(),
        skipped: false,
        extraDose: true,
      }),
    /** Delete the entry of the take at `taken`. */
    undo: async (when: string, taken: string) => {
      const { id: eventId } =
        await prisma.medicationIntakeEvent.findFirstOrThrow({
          where: { medicationId: id, takenAt: at(taken), deletedAt: null },
        });
      vi.setSystemTime(at(when));
      const { status } = await callRoute(intakeDELETE, {
        method: "DELETE",
        route: "/api/medications/{id}/intake/{eventId}",
        params: { id, eventId },
        auth,
      });
      expect(status).toBeLessThan(300);
    },
    /** "Assign to this dose". */
    pin: (when: string, slot: string) =>
      page(when, {
        takenAt: at(when).toISOString(),
        skipped: false,
        forceSlotInstant: at(slot).toISOString(),
      }),
    /** The slot the server filed the take on. */
    take: async (way: Way, when: string, named?: string) => {
      const takenAt = at(when).toISOString();
      if (way === "page") {
        return page(when, {
          takenAt,
          skipped: false,
          ...(named && { scheduledFor: at(named).toISOString() }),
        });
      }
      vi.setSystemTime(at(when));
      const res = await callRoute(bulkPOST, {
        method: "POST",
        route: "/api/medications/intake/bulk",
        auth,
        body: {
          entries: [
            {
              medicationId: id,
              skipped: false,
              idempotencyKey: `batch-${when}`,
              takenAt,
              // The app gives the take's own time when it names no dose.
              scheduledFor: named ? at(named).toISOString() : takenAt,
            },
          ],
        },
      });
      expect(res.status).toBeLessThan(300);
      const [entry] = (res.data as { entries: Array<{ status: string }> })
        .entries;
      return outcome(when, entry!.status === "alreadyTaken");
    },
    /** The dose history read at `when`, over the month. */
    history: async (when: string, query: Record<string, string> = {}) => {
      vi.setSystemTime(at(when));
      const res = await callRoute(historyGET, {
        method: "GET",
        route: "/api/medications/{id}/dose-history",
        params: { id },
        auth,
        query: { from: at("1 00:00").toISOString(), ...query },
      });
      return res.data as {
        rows: LedgerRow[];
        openDoses?: Array<{ at: string }>;
      };
    },
    /** What each surface asks for at `when`. */
    asked: async (when: string | Date, as = auth) => {
      const now = typeof when === "string" ? at(when) : when;
      vi.setSystemTime(now);
      const get = { method: "GET" as const, auth: as };
      const today = await callRoute(todayGET, {
        ...get,
        route: "/api/medications/intake",
        query: { scope: "today" },
      });
      const list = await callRoute(listGET, {
        ...get,
        route: "/api/medications",
      });
      const card = await callRoute(complianceGET, {
        ...get,
        route: "/api/medications/{id}/compliance",
        params: { id },
      });
      const slots = await callRoute(resolvedSlotsGET, {
        ...get,
        route: "/api/medications/resolved-slots",
        query: {
          from: new Date(+now - 3 * 86_400_000).toISOString(),
          to: new Date(+now + 86_400_000).toISOString(),
        },
      });
      for (const res of [today, list, card, slots]) {
        expect(res.status).toBe(200);
      }
      const dose = (
        card.data as {
          complianceDisplay: {
            currentDose: { targetAt: string; pastOpenAt: string | null };
          };
        }
      ).complianceDisplay.currentDose;
      const day = await buildMedsTodayBlock(prisma, user.id, TZ, now);
      const reminder = await loadReminderSlots(
        prisma,
        await prisma.medication.findUniqueOrThrow({
          where: { id },
          include: {
            schedules: true,
            scheduleRevisions: true,
            pauseEras: true,
          },
        }),
        TZ,
        now,
      );
      const open = ["upcoming", "due", "overdue"];
      return {
        list: clockOf(
          (list.data as Array<{ nextDueAt: string | null }>)[0]!.nextDueAt,
        ),
        card: clockOf(dose.targetAt),
        cardBehind: clockOf(dose.pastOpenAt),
        today: (today.data as Array<{ scheduledAt: string; status: string }>)
          .filter((row) => row.status === "pending")
          .map((row) => clockOf(row.scheduledAt)),
        dashboard: clockOf(day.nextDueAt),
        slots: (
          slots.data as {
            medications: Array<{
              slots: Array<{ slotInstant: string; state: string }>;
            }>;
          }
        ).medications[0]!.slots.filter((slot) => open.includes(slot.state)).map(
          (slot) => clockOf(slot.slotInstant),
        ),
        lockScreen: (await openActivityDoses(user.id, now)).map((d) =>
          clockOf(d.scheduledFor),
        ),
        reminders: reminder.remindable
          .filter(
            (s) =>
              s.owed &&
              s.slotInstant <= now &&
              !reminder.answered.has(reminderSlotKey(s)),
          )
          .map((s) => clockOf(s.slotInstant)),
      };
    },
  };
}

export type Journey = Awaited<ReturnType<typeof start>>;
type Surfaces = Awaited<ReturnType<Journey["asked"]>>;

export const run = (time: string, from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => `${from + i} ${time}`);
export const later = (when: string, minutes: number) =>
  new Date(at(when).getTime() + minutes * 60_000);

/** The surfaces that name the dose. */
export function naming(surfaces: Surfaces, dose: string): string[] {
  return Object.entries(surfaces)
    .filter(([, asked]) => [asked].flat().includes(dose))
    .map(([surface]) => surface);
}

/** Nothing asks for the dose over the ten hours after `from`. */
export async function neverAskedAgain(j: Journey, dose: string, from: string) {
  const asked: string[] = [];
  for (const minutes of [1, 30, 90, 180, 600]) {
    const found = naming(await j.asked(later(from, minutes)), dose);
    asked.push(...found.map((surface) => `${surface} after ${minutes} min`));
  }
  expect(asked).toEqual([]);
}
