/**
 * The dose history lists the open dose of a plan counted from the last one
 * beside another plan, as it lists an open one on fixed days. It stood on no
 * row there, so every reader of the history missed it, the apps' intake form
 * among them.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  complianceFromLedger,
  isSlotActionable,
} from "@/components/medications/dose-history-ledger-compute";
import { at, clockOf, daily, fromLast, run, start } from "../kit/dose-journey";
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

describe("the open weekly dose in the history", () => {
  it.each(["8 09:10", "9 07:00", "12 13:00"])(
    "beside another plan, at %s",
    async (when) => {
      const days = run("08:00", 1, Number(when.split(" ")[0]) - 1);
      const j = await start(
        [fromLast(7, "09:00"), daily("08:00")],
        ["1 09:00", ...days],
      );
      const { rows } = await j.history(when);
      const [row, ...others] = rows.filter((r) => clockOf(r.at) === "8 09:00");
      expect(others).toEqual([]);
      expect(row).toMatchObject({ kind: "slot", intake: null });
      expect(isSlotActionable(row!)).toBe(true);
      // Its button records it, once.
      await j.take("page", when, "8 09:00");
      const after = await j.history(when);
      expect(
        after.rows
          .filter((r) => r.kind === "slot" && !r.intake)
          .map((r) => r.at),
      ).not.toContain(row!.at);
      expect(
        after.rows.filter((r) => r.intake?.takenAt === at(when).toISOString()),
      ).toHaveLength(1);
    },
  );

  it("is no miss and no part of the rate while it is open", async () => {
    const j = await start(
      [fromLast(7, "09:00"), daily("08:00")],
      ["1 09:00", ...run("08:00", 1, 8)],
    );
    const { rows } = await j.history("9 07:00");
    expect(complianceFromLedger(rows)).toMatchObject({ missed: 0, rate: 100 });
  });

  it("changes nothing for one plan", async () => {
    const j = await start([fromLast(7, "09:00")], ["1 09:00"]);
    const { rows } = await j.history("8 13:00");
    expect(rows.map((row) => clockOf(row.at))).toEqual(["1 09:00"]);
  });
});
