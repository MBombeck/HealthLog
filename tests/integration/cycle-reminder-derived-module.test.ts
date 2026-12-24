/**
 * Cycle reminders follow the resolved cycle module, not the raw switch.
 *
 * `CycleProfile.cycleTrackingEnabled` is empty for an account whose cycle
 * module is on because of the profile's sex, which is the normal state. The
 * tick's query read the raw column and dropped those rows, so a reminder the
 * person had switched on never came. The unit fixture ignores the `where`;
 * only Postgres shows which rows the query returns.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { runCycleReminderTick } from "@/lib/jobs/cycle-reminder";
import { getPrismaClient, truncateAllTables } from "./setup";

// 09:00 in Berlin, two days before the predicted start.
const NOW = new Date("2026-11-18T08:00:00.000Z");
const NEXT_PERIOD = "2026-11-20";

beforeEach(async () => {
  await truncateAllTables(getPrismaClient());
});

async function person(
  username: string,
  gender: "FEMALE" | "MALE",
  cycleTrackingEnabled: boolean | null,
): Promise<string> {
  const user = await getPrismaClient().user.create({
    data: {
      username,
      email: `${username}@example.test`,
      timezone: "Europe/Berlin",
      gender,
      cycleProfile: { create: { cycleTrackingEnabled } },
      cyclePrediction: {
        create: {
          method: "CALENDAR",
          nextPeriodStart: NEXT_PERIOD,
          nextPeriodStartLow: NEXT_PERIOD,
          nextPeriodStartHigh: NEXT_PERIOD,
          confidence: 0.8,
          cyclesObserved: 6,
          generatedAt: NOW,
        },
      },
    },
  });
  return user.id;
}

describe("the cycle reminder reaches everyone whose cycle module is on", () => {
  it("reads an empty switch from the profile's sex", async () => {
    const derived = await person("derived", "FEMALE", null);
    const chosen = await person("chosen", "MALE", true);
    await person("off", "FEMALE", false);
    await person("never", "MALE", null);

    const dispatch = vi.fn().mockResolvedValue({
      dispatched: true,
      channelsAttempted: 1,
      channelsSucceeded: 1,
    });
    const summary = await runCycleReminderTick(getPrismaClient(), NOW, {
      dispatch,
    });

    expect(dispatch.mock.calls.map(([p]) => p.userId).sort()).toEqual(
      [derived, chosen].sort(),
    );
    expect(summary.dispatchedPeriodSoon).toBe(2);
    // Off by hand never leaves the database; without a sex that turns it on,
    // the module gate declines.
    expect(summary.candidatesScanned).toBe(3);
    expect(summary.skippedModuleDisabled).toBe(1);
  });
});
