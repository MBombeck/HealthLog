/**
 * A dose counted from the last one stays open until it is answered, and the
 * list shows it overdue for as long. The reminder stopped after its window:
 * nobody was told of a weekly injection still owed, and after a change to a
 * shorter rhythm not one reminder came. It comes once in each rhythm now, at
 * the plan's time, for the dose the list names.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/notifications/dispatcher", () => ({
  dispatchNotification: vi.fn(async () => ({
    dispatched: true,
    channelsAttempted: 1,
    channelsSucceeded: 1,
  })),
}));
vi.mock("@/lib/notifications/medication-intake-sync", () => ({
  queueMedicationIntakeSync: () => {},
}));

import { handleReminderCheck } from "@/lib/jobs/reminder/medication-reminder-check";
import { dispatchNotification } from "@/lib/notifications/dispatcher";

import {
  at,
  clockOf,
  daily,
  fromLast,
  run,
  start,
  type Journey,
  naming,
} from "../kit/dose-journey";
import { getPrismaClient, truncateAllTables } from "./setup";

const prisma = getPrismaClient();

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  await truncateAllTables(prisma);
  vi.mocked(dispatchNotification).mockClear();
});
afterEach(() => {
  vi.useRealTimers();
});

const TICK = 15 * 60_000;

/** What the worker sends between two times, as "<when> <phase> for <dose>". */
async function sent(from: string, to: string): Promise<string[]> {
  const out: string[] = [];
  for (let t = +at(from); t <= +at(to); t += TICK) {
    const before = vi.mocked(dispatchNotification).mock.calls.length;
    vi.setSystemTime(new Date(t));
    await handleReminderCheck([]);
    const calls = vi.mocked(dispatchNotification).mock.calls.slice(before);
    for (const [{ metadata }] of calls) {
      const { phase, scheduledAt } = metadata as Record<string, string>;
      out.push(`${clockOf(new Date(t))} ${phase} for ${clockOf(scheduledAt)}`);
    }
  }
  return out;
}
const first = (lines: string[], dose: string) =>
  lines.filter((line) => line.endsWith(`for ${dose}`));
const weekly = fromLast(7, "09:00");

describe("a dose nobody recorded", () => {
  it("of a weekly plan is reminded of every week", async () => {
    await start([weekly], ["1 09:00"]);
    expect(await sent("7 12:00", "23 12:00")).toEqual([
      "8 09:00 GREEN for 8 09:00",
      "8 09:30 YELLOW for 8 09:00",
      "9 09:15 ORANGE for 8 09:00",
      "13 09:15 RED for 8 09:00",
      "15 09:00 ORANGE for 8 09:00",
      "22 09:00 ORANGE for 8 09:00",
    ]);
    // Sixteen days in quarter hours: about 30 s on its own.
  }, 180_000);

  it("of a daily plan is reminded of every day", async () => {
    await start([fromLast(1, "08:00")], ["1 08:00"]);
    const lines = await sent("3 00:00", "5 23:45");
    expect(lines).toEqual([
      "3 08:00 ORANGE for 2 08:00",
      "4 08:00 ORANGE for 2 08:00",
      "5 08:00 ORANGE for 2 08:00",
    ]);
  });

  it("beside a daily plan, whose reminders stay", async () => {
    await start([daily("21:00"), weekly], [...run("21:00", 1, 20), "1 09:00"]);
    expect(first(await sent("14 12:00", "16 12:00"), "8 09:00")).toEqual([
      "15 09:00 ORANGE for 8 09:00",
    ]);
  });

  it("from before the medication was entered, from that day on", async () => {
    await start([fromLast(3, "12:00")], ["1 12:00", "4 12:00"], "10 10:10");
    await prisma.medication.updateMany({ data: { startsOn: null } });
    expect(await sent("10 10:15", "13 18:00")).toEqual([
      "10 10:15 ORANGE for 7 12:00",
      "10 12:00 ORANGE for 7 12:00",
      "13 12:00 ORANGE for 7 12:00",
    ]);
  });

  it("stays quiet once it is skipped, taken or the plan is paused", async () => {
    const ends: Record<string, (j: Journey) => Promise<unknown>> = {
      taken: (j) => j.take("page", "14 10:00", "8 09:00"),
      skipped: (j) => j.skip("14 10:00", "8 09:00"),
      paused: (j) =>
        prisma.medication.update({
          where: { id: j.medicationId },
          data: {
            active: false,
            pauseEras: {
              create: { pausedAt: at("14 10:00"), userId: j.user.id },
            },
          },
        }),
      muted: (j) =>
        prisma.medication.update({
          where: { id: j.medicationId },
          data: { notificationsEnabled: false },
        }),
    };
    for (const [how, end] of Object.entries(ends)) {
      await truncateAllTables(prisma);
      const j = await start([weekly], ["1 09:00"]);
      await end(j);
      expect(first(await sent("14 12:00", "16 12:00"), "8 09:00"), how).toEqual(
        [],
      );
    }
  });

  it("comes back after it was put off, and once", async () => {
    const j = await start([weekly], ["1 09:00"]);
    expect(await sent("15 08:45", "15 09:15")).toHaveLength(1);
    await prisma.medication.update({
      where: { id: j.medicationId },
      data: {
        snoozedUntil: at("15 11:00"),
        snooze: { create: { snoozedAt: at("15 09:20") } },
      },
    });
    expect(await sent("15 09:30", "16 12:00")).toEqual([
      "15 11:00 ORANGE for 8 09:00",
    ]);
  });
});

describe("a change of the time", () => {
  it.each([
    ["8 08:30", "07:00", 1],
    ["8 11:00", "07:00", 1],
    // Missed before: it had its last word then.
    ["8 12:30", "07:00", 0],
    ["8 12:30", "09:00", 0],
  ])(
    "at %s to %s: a dose still open is reminded of again",
    async (when, to, atLeast) => {
      const j = await start([daily("08:00")], run("08:00", 1, 7));
      await sent("8 07:45", when);
      await j.change(when, [daily(to)]);
      const lines = first(
        await sent(when.replace(/:.*/, ":45"), "8 23:45"),
        `8 ${to}`,
      );
      expect(lines.length).toBeGreaterThanOrEqual(atLeast);
      if (atLeast === 0) expect(lines).toEqual([]);
      // Each phase once, the last word when the dose would have been missed.
      expect(new Set(lines).size).toBe(lines.length);
      if (atLeast > 0) expect(lines.at(-1)).toBe(`8 12:15 RED for 8 ${to}`);
    },
  );
});

describe("a change of the rhythm", () => {
  it.each([
    [14, 7],
    [7, 2],
    [14, 1],
    [7, 1],
  ])(
    "every %i to every %i days is due at the first time after it",
    async (before, after) => {
      for (const beside of [[], [daily("21:00")]]) {
        await truncateAllTables(prisma);
        const evenings = beside.length > 0 ? run("21:00", 1, 20) : [];
        const j = await start(
          [...beside, fromLast(before, "09:00")],
          [...evenings, "1 09:00"],
        );
        // Before it was due, and past the first day of the new rhythm.
        const day = before === 14 ? 12 : 6;
        await j.change(`${day} 12:00`, [...beside, fromLast(after, "09:00")]);
        const due = `${day + 1} 09:00`;
        for (const time of ["09:05", "13:00"]) {
          const asked = await j.asked(`${day + 1} ${time}`);
          expect(asked, `${beside.length} ${time}`).toMatchObject({
            list: due,
            card: due,
            dashboard: due,
            reminders: [due],
          });
          expect(asked.today).toContain(due);
        }
        const lines = first(
          await sent(`${day} 12:15`, `${day + 2} 08:45`),
          due,
        );
        expect(lines[0]).toBe(`${due} GREEN for ${due}`);
        // Two weeks later still, once in each rhythm.
        const last = day + 1 + after * Math.ceil(8 / after);
        expect(
          first(await sent(`${last} 09:00`, `${last} 10:00`), due),
        ).toEqual([`${last} 09:00 ORANGE for ${due}`]);
      }
    },
  );

  // Beside another plan also for one just added, whose first dose is the 7th.
  it("set wrong and put right at once changes nothing", async () => {
    for (const beside of [[], [daily("21:00")]]) {
      await truncateAllTables(prisma);
      const evenings = beside.length > 0 ? run("21:00", 1, 5) : [];
      const j = await start([...beside, weekly], [...evenings, "1 09:00"]);
      await j.change("6 12:00", [...beside, fromLast(2, "09:00")]);
      await j.change("6 12:05", [...beside, weekly]);
      expect(await j.asked("8 09:05")).toMatchObject({
        list: "8 09:00",
        card: "8 09:00",
        reminders: ["8 09:00"],
      });
    }
    await truncateAllTables(prisma);
    const j = await start([daily("21:00")], run("21:00", 1, 5));
    await j.change("6 12:00", [daily("21:00"), fromLast(2, "09:00")]);
    await j.change("6 12:05", [daily("21:00"), weekly]);
    expect((await j.asked("7 09:05")).reminders).toContain("7 09:00");
  });

  it.each([
    [7, 2],
    [2, 7],
    [7, 1],
    [3, 7],
  ])("every %i to every %i days keeps the open dose", async (before, after) => {
    for (const beside of [[], [daily("21:00")]]) {
      await truncateAllTables(prisma);
      const evenings = beside.length > 0 ? run("21:00", 1, 20) : [];
      const j = await start(
        [...beside, fromLast(before, "09:00")],
        [...evenings, "1 09:00"],
      );
      const day = 1 + before;
      const open = `${day} 09:00`;
      await j.change(`${day} 12:00`, [...beside, fromLast(after, "09:00")]);
      for (const now of [`${day} 12:01`, `${day + 2} 12:00`]) {
        const asked = await j.asked(now);
        expect(asked, now).toMatchObject({ list: open, reminders: [open] });
        expect([asked.card, asked.cardBehind], now).toContain(open);
      }
      const { stored } = await j.take("page", `${day + 2} 12:01`, open);
      // On its slot, or the take is the slot.
      expect([open, `${day + 2} 12:01`]).toContain(stored);
      const next = `${day + 2 + after} 09:00`;
      const asked = await j.asked(`${day + 2} 12:05`);
      expect(naming(asked, open)).toEqual([]);
      expect(asked.reminders).toEqual([]);
      if (beside.length === 0) {
        expect(asked).toMatchObject({ list: next, card: next });
      }
    }
  });
});
