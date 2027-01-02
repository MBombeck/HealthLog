/**
 * A dose counted every day from the last one is the only one until it is
 * taken. Left open, the list, the card and the history said "overdue" while
 * Today called the same dose missed from noon on.
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("@/lib/notifications/medication-intake-sync", () => ({
  queueMedicationIntakeSync: () => {},
}));

import { GET as todayGET } from "@/app/api/medications/intake/route";
import { doseStateOfHistoryRow } from "@/lib/medications/dose-state/terms";
import { callRoute } from "../kit/call-route";
import { clockOf, fromLast, run, start, type Plan } from "../kit/dose-journey";
import { getPrismaClient, truncateAllTables } from "./setup";

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  await truncateAllTables(getPrismaClient());
});
afterEach(() => {
  vi.useRealTimers();
});

it.each([
  ["alone", []],
  ["beside a weekly one", [fromLast(7, "21:00")]],
] as Array<[string, Plan[]]>)("%s", async (_name, beside) => {
  const j = await start(
    [fromLast(1, "08:00"), ...beside],
    [...run("08:00", 1, 7), ...(beside.length > 0 ? ["1 21:00"] : [])],
  );
  const missed: boolean[] = [];
  const stateAt = async (when: string) => {
    await j.asked(when);
    const { data } = await callRoute(todayGET, {
      method: "GET",
      route: "/api/medications/intake",
      query: { scope: "today" },
      auth: j.auth,
    });
    const inHistory = (await j.history(when)).rows.find(
      (row) => clockOf(row.at) === "8 08:00",
    );
    // Alone it stands in the history only once it counts as missed.
    const state = (data as Array<{ scheduledAt: string; state: string }>).find(
      (row) => clockOf(row.scheduledAt) === "8 08:00",
    )?.state;
    if (inHistory) {
      expect(doseStateOfHistoryRow(inHistory), `history at ${when}`).toBe(
        state,
      );
    }
    missed.push(inHistory?.status === "missed");
    return state;
  };
  expect(await stateAt("8 08:10")).toBe("due");
  for (const when of ["8 11:30", "8 12:30", "8 19:50", "8 20:10", "8 23:30"]) {
    expect(await stateAt(when), when).toBe("overdue");
  }
  // The history said "missed" from the evening on, and counts it so.
  expect(missed.at(-1)).toBe(true);
  await j.take("page", "8 23:40", "8 08:00");
  expect(await stateAt("8 23:45")).not.toBe("overdue");
});
