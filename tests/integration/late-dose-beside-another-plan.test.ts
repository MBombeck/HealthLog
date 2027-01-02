/**
 * A dose counted from the last one, missed, and taken on a later date of its
 * plan while another dose of the medication is open as well. By the day's name
 * or without one it was filed as an extra dose, and the plan asked for the
 * missed one for good, ten takes later still.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/notifications/medication-intake-sync", () => ({
  queueMedicationIntakeSync: () => {},
}));

import { POST as intakePOST } from "@/app/api/medications/[id]/intake/route";
import { markMedicationTaken } from "@/lib/telegram-dose-writes";

import { callRoute } from "../kit/call-route";
import {
  at,
  daily,
  fromLast,
  naming,
  neverAskedAgain,
  start,
  type Journey,
  type Plan,
} from "../kit/dose-journey";
import { getPrismaClient, truncateAllTables } from "./setup";

const prisma = getPrismaClient();
const stored = () =>
  prisma.medicationIntakeEvent.count({
    where: { deletedAt: null, takenAt: { not: null } },
  });

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  await truncateAllTables(prisma);
});

const MISSED = "1 12:00";
const BESIDE: Record<string, Plan[]> = {
  nothing: [],
  "a daily dose missed that night": [daily("00:30")],
  "a daily dose of the evening": [daily("20:00")],
  "one of the morning and the evening": [daily("08:00", "20:00")],
  "another counted one": [fromLast(7, "20:00")],
  "one as needed": [{ times: ["09:00"], asNeeded: true }],
};
const telegram = (j: Journey, when: string) => {
  vi.setSystemTime(at(when));
  return markMedicationTaken(
    j.user.id,
    j.medicationId,
    `tap-${when}`,
    "en",
    "Europe/Berlin",
  );
};
const WAYS = {
  "by the day, batch": (j: Journey, when: string, day: string) =>
    j.take("batch", when, `${day} 12:00`),
  "by the day, page": (j: Journey, when: string, day: string) =>
    j.take("page", when, `${day} 12:00`),
  "without a name, batch": (j: Journey, when: string) => j.take("batch", when),
  "without a name, page": (j: Journey, when: string) => j.take("page", when),
  "as the list names it": (j: Journey, when: string) =>
    j.take("page", when, MISSED),
  pinned: (j: Journey, when: string) => j.pin(when, MISSED),
};

/** The same tap once more, 25 seconds later, under another key. */
async function tapAgain(j: Journey, way: string, when: string, day: string) {
  const again = new Date(+at(when) + 25_000);
  const takenAt = again.toISOString();
  vi.setSystemTime(again);
  const isPin = way === "pinned";
  const name = way.startsWith("by the day")
    ? `${day} 12:00`
    : way === "as the list names it"
      ? MISSED
      : undefined;
  const { status } = await callRoute(intakePOST, {
    method: "POST",
    route: "/api/medications/{id}/intake",
    params: { id: j.medicationId },
    auth: j.auth,
    body: {
      takenAt,
      skipped: false,
      ...(name && { scheduledFor: at(name).toISOString() }),
      ...(isPin && { forceSlotInstant: at(MISSED).toISOString() }),
    },
  });
  // A pin on a dose that holds a take is refused, and the person is told.
  expect(isPin ? [200, 422] : [200, 201]).toContain(status);
}

describe.each(Object.keys(BESIDE))("beside %s", (beside) => {
  const plans = (every: number) => [
    fromLast(every, "12:00"),
    ...BESIDE[beside]!,
  ];

  it.each(
    [2, 3, 7].flatMap((every) =>
      Object.keys(WAYS).flatMap((way) =>
        [1, 2].map((dates) => ({ every, way, dates })),
      ),
    ),
  )(
    "every $every days, taken $dates dates later $way",
    async ({ every, way, dates }) => {
      const day = `${1 + every * dates}`;
      const next = `${1 + every * (dates + 1)}`;
      const take = WAYS[way as keyof typeof WAYS];
      const j = await start(plans(every), []);
      expect(naming(await j.asked(`${day} 12:01`), MISSED)).toContain("list");

      const { stored: slot } = await take(j, `${day} 12:02`, day);
      // Without a name, a lone counted plan keeps a take days late on its own
      // time; the next dose is counted from it all the same.
      const isOnOwnTime = beside === "nothing" && way.startsWith("without");
      expect(isOnOwnTime ? [MISSED, `${day} 12:02`] : [MISSED]).toContain(slot);
      await tapAgain(j, way, `${day} 12:02`, day);
      expect(await stored()).toBe(1);

      await neverAskedAgain(j, MISSED, `${day} 12:03`);
      await neverAskedAgain(j, `${day} 12:00`, `${day} 12:03`);
      const asked = await j.asked(`${next} 12:10`);
      const due = naming(asked, `${next} 12:00`);
      expect(due).toEqual(
        expect.arrayContaining(["today", "reminders", "lockScreen"]),
      );
      expect(naming(asked, MISSED)).toEqual([]);

      // Today's dose, ticked today, is answered as today's.
      expect(await j.take("batch", `${next} 12:11`, `${next} 12:00`)).toEqual({
        stored: `${next} 12:00`,
        alreadyTaken: false,
      });
      await neverAskedAgain(j, `${next} 12:00`, `${next} 12:11`);
    },
  );
});

it("Telegram answers the dose of the plan", async () => {
  const j = await start([fromLast(3, "12:00"), daily("00:30")], []);
  await telegram(j, "4 12:02");
  await neverAskedAgain(j, MISSED, "4 12:02");
  expect(naming(await j.asked("7 12:10"), "7 12:00")).toContain("reminders");
});

describe("a second dose stays one", () => {
  it("of two counted plans on one day", async () => {
    const j = await start([fromLast(3, "12:00"), fromLast(3, "18:00")], []);
    expect((await j.take("batch", "4 12:02", "4 12:00")).stored).toBe(MISSED);
    expect(await j.take("batch", "4 12:04", "4 18:00")).toEqual({
      stored: "1 18:00",
      alreadyTaken: false,
    });
    const asked = await j.asked("7 18:10");
    expect(asked.today).toEqual(["7 12:00", "7 18:00"]);
  });

  it("recorded on purpose as an extra one", async () => {
    const j = await start([fromLast(3, "12:00"), daily("00:30")], []);
    await j.take("batch", "4 12:02", "4 12:00");
    expect((await j.extra("4 12:10")).alreadyTaken).toBe(false);
    expect(await stored()).toBe(2);
    expect(naming(await j.asked("7 12:10"), "7 12:00")).toContain("today");
  });

  it("of a daily plan five minutes later", async () => {
    const j = await start([fromLast(3, "12:00"), daily("12:05")], []);
    await j.take("batch", "4 12:02", "4 12:00");
    expect(await j.take("batch", "4 12:03", "4 12:05")).toEqual({
      stored: "4 12:05",
      alreadyTaken: false,
    });
  });
});

describe("two open doses an hour apart", () => {
  const plans = [fromLast(3, "12:00"), daily("13:00")];
  it.each([
    ["4 12:20", MISSED],
    ["4 12:40", "4 13:00"],
    // As near to both: nothing says which one.
    ["4 12:30", "4 12:30"],
  ])("taken at %s", async (when, slot) => {
    const j = await start(plans, []);
    expect((await j.take("page", when)).stored).toBe(slot);
  });
});

it("a take after a skip and another dose repeats the other one", async () => {
  const j = await start([daily("08:00"), fromLast(7, "09:00")], []);
  await j.skip("1 08:40", "1 08:00");
  await j.take("page", "1 09:30", "1 09:00");
  await j.take("page", "1 09:38");
  expect(await stored()).toBe(1);
});
