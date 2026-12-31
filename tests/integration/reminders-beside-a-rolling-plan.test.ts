/**
 * A plan counted from the last dose beside a daily one, and a dose of the
 * daily plan that is skipped or taken hours ahead: the first keeps its place
 * and its reminder, the second is not asked for again.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  daily,
  fromLast,
  naming,
  neverAskedAgain,
  start,
  type Way,
} from "../kit/dose-journey";
import { getPrismaClient, truncateAllTables } from "./setup";

vi.mock("@/lib/notifications/medication-intake-sync", () => ({
  queueMedicationIntakeSync: () => {},
}));

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  await truncateAllTables(getPrismaClient());
});
afterEach(() => {
  vi.useRealTimers();
});

const WAYS: Way[] = ["page", "batch"];

describe("a plan counted from the last dose beside a daily one", () => {
  it.each([
    ["on its first day", [], "1"],
    ["on its later days", ["1 21:00", "2 08:00", "2 20:00"], "3"],
  ])(
    "keeps its reminder when a tablet is skipped, %s",
    async (_, taken, day) => {
      const j = await start(
        [fromLast(2, "21:00"), daily("08:00", "20:00")],
        taken,
      );
      await j.skip(`${day} 08:05`, `${day} 08:00`);
      const evening = await j.asked(`${day} 21:10`);
      expect(naming(evening, `${day} 21:00`)).toEqual(
        expect.arrayContaining(["today", "slots", "lockScreen", "reminders"]),
      );
    },
  );

  it("keeps its reminder when a tablet is skipped the day before", async () => {
    const j = await start(
      [fromLast(7, "09:00"), daily("08:00", "20:00")],
      ["1 09:00", ...["2", "3", "4", "5", "6"].map((d) => `${d} 08:00`)],
    );
    await j.skip("7 20:05", "7 20:00");
    const morning = await j.asked("8 09:10");
    expect(morning.reminders).toContain("8 09:00");
  });

  it.each(WAYS)(
    "does not ask again for a tablet named hours ahead, %s",
    async (way) => {
      const j = await start(
        [fromLast(14, "21:00"), daily("08:00", "20:00")],
        [],
      );
      expect(await j.take(way, "1 04:32", "1 08:00")).toEqual({
        stored: "1 08:00",
        alreadyTaken: false,
      });
      await neverAskedAgain(j, "1 08:00", "1 04:32");
      expect((await j.asked("1 21:10")).reminders).toContain("1 21:00");
    },
  );
});
