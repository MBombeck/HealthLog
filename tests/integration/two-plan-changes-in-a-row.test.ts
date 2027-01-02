/**
 * A plan counted from the last dose, changed twice. Today's list read the
 * newest archived plan alone, where the list, the card and the reminder read
 * them all: a dose that was due was missing there.
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("@/lib/notifications/medication-intake-sync", () => ({
  queueMedicationIntakeSync: () => {},
}));

import { daily, fromLast, onDays, run, start } from "../kit/dose-journey";
import { getPrismaClient, truncateAllTables } from "./setup";

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  await truncateAllTables(getPrismaClient());
});
afterEach(() => {
  vi.useRealTimers();
});

type World = Awaited<ReturnType<typeof start>>;

/** Not due before, and due at its minute on every surface. */
async function expectDue(j: World, before: string, due: string) {
  const early = await j.asked(before);
  expect([early.list, early.dashboard, early.reminders]).toEqual([
    due,
    due,
    [],
  ]);
  const [day, time] = due.split(" ");
  const asked = await j.asked(`${day} ${time!.slice(0, 2)}:05`);
  expect(asked).toMatchObject({
    list: due,
    card: due,
    dashboard: due,
    today: [due],
    reminders: [due],
  });
}

it("a rhythm set wrong and put right the same day", async () => {
  const j = await start([fromLast(7, "08:00")], ["1 08:00"]);
  await j.change("4 08:30", [fromLast(2, "08:00")]);
  await j.change("4 14:30", [fromLast(7, "08:00")]);
  await expectDue(j, "6 12:00", "8 08:00");
});

it("put right a day later, the dose due in between stays open", async () => {
  const j = await start([fromLast(7, "08:00")], ["1 08:00"]);
  await j.change("4 08:30", [fromLast(2, "08:00")]);
  await j.change("5 14:30", [fromLast(7, "08:00")]);
  expect(await j.asked("6 12:00")).toMatchObject({
    list: "5 08:00",
    card: "5 08:00",
  });
  // Skipped, the next one is a week later.
  await j.skip("6 12:05", "5 08:00");
  expect((await j.asked("6 12:06")).list).toBe("12 08:00");
});

it.each([
  ["on one day", "12 09:30", "13 20:00"],
  ["on two days", "13 07:30", "13 20:00"],
])("the rhythm and then the time %s", async (_, second, due) => {
  const j = await start([fromLast(14, "08:00")], ["1 08:00"]);
  await j.change("12 08:30", [fromLast(7, "08:00")]);
  await j.change(second, [fromLast(7, "20:00")]);
  await expectDue(j, "13 07:45", due);
});

it.each(["15 10:30", "16 10:30"])(
  "a skipped dose stays skipped at another rhythm and time, %s",
  async (when) => {
    for (const beside of [[], [daily("21:00")]]) {
      await truncateAllTables(getPrismaClient());
      const j = await start(
        [...beside, fromLast(14, "08:00")],
        ["1 08:00", ...(beside.length > 0 ? run("21:00", 1, 14) : [])],
      );
      await j.skip("15 09:17", "15 08:00");
      await j.change(when, [...beside, fromLast(7, "20:00")]);
      const day = Number(when.split(" ")[0]);
      for (const now of [`${day} 20:05`, "21 20:05"]) {
        const { reminders, slots } = await j.asked(now);
        const weekly = [...reminders, ...slots].filter(
          (slot) => slot.endsWith("20:00") || slot.endsWith("08:00"),
        );
        expect(
          weekly.filter((slot) => slot !== "22 20:00"),
          now,
        ).toEqual([]);
      }
      expect((await j.asked("22 20:05")).reminders).toContain("22 20:00");
    }
  },
);

/** Wednesday 8 July 2026 is the last dose; the slip is put right at once. */
it.each([
  [
    "weekly, then daily",
    onDays("WE", "08:00"),
    fromLast(1, "18:00"),
    "9 18:00",
  ],
  [
    "rarely, then daily",
    fromLast(14, "08:00"),
    fromLast(1, "18:00"),
    "9 18:00",
  ],
  ["every other day", fromLast(7, "08:00"), fromLast(2, "18:00"), "10 18:00"],
] as const)(
  "another weekday by mistake moves no take of a counted plan: %s",
  async (_, old, plan, due) => {
    const j = await start([old], []);
    await j.take("page", "8 08:10", "8 08:00");
    await j.change("9 11:30", [onDays("TH", "20:00")]);
    await j.change("9 11:40", [plan]);
    expect(await j.asked("9 11:45")).toMatchObject({ list: due, card: due });
    const [day] = due.split(" ");
    expect((await j.asked(`${day} 18:10`)).reminders).toEqual([due]);
  },
);

it.each([
  [daily("18:00"), "8 18:00"],
  [onDays("TH", "18:00"), "9 18:00"],
] as const)(
  "taken as needed, a weekday picked by mistake takes no dose away: %o",
  async (plan, due) => {
    const j = await start([{ times: ["08:00"], asNeeded: true }], []);
    await j.take("page", "8 08:10");
    await j.change("8 11:30", [onDays("WE", "20:00")]);
    await j.change("8 11:40", [plan]);
    expect(await j.asked("8 11:45")).toMatchObject({ list: due, card: due });
    const [day] = due.split(" ");
    expect((await j.asked(`${day} 18:10`)).reminders).toEqual([due]);
  },
);
