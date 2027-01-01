/**
 * A dose of an earlier day that is still open is offered by the intake form
 * (`openDoses` of the dose history), so its take is no extra dose.
 */
import { describe, expect, it } from "vitest";

import {
  attributeIntake,
  markFixedSlots,
  openSlotsOf,
  slotsForTake,
  type DayLedger,
} from "@/components/medications/intake-form/slot-attribution";

const day = {
  dayStart: new Date("2026-07-09T00:00:00Z"),
  dayEnd: new Date("2026-07-10T00:00:00Z"),
};
const WEEKLY = "2026-07-08T09:00:00Z";
const owed = {
  at: WEEKLY,
  timeOfDay: "09:00",
  missedAfter: "2026-07-13T09:00:00Z",
};
type Plan = { timesOfDay: string[]; rollingIntervalDays: number | null };
const weeklyPlan: Plan = { timesOfDay: ["09:00"], rollingIntervalDays: 7 };
const dailyPlan: Plan = { timesOfDay: ["08:00"], rollingIntervalDays: null };
const morning = {
  kind: "slot" as const,
  at: "2026-07-09T08:00:00Z",
  timeOfDay: "08:00",
  state: "upcoming",
};

function decide(
  time: string,
  ledger: DayLedger,
  plans = [weeklyPlan],
  how: { skipped?: boolean; countNear?: boolean } = {},
) {
  const takenAt = `2026-07-09T${time}:00Z`;
  const a = attributeIntake({
    takenAt,
    slots: markFixedSlots(
      slotsForTake(openSlotsOf(ledger, day, takenAt), day, takenAt),
      plans,
    ),
    skipped: how.skipped ?? false,
    countNear: how.countNear ?? true,
  });
  return [a.kind, "slot" in a ? a.slot.instant.toISOString() : null];
}

const iso = (at: string) => new Date(at).toISOString();

describe("a dose still open since yesterday", () => {
  it("is what a take or a skip of today answers", () => {
    const ledger = { rows: [], openDoses: [owed] };
    expect(decide("13:00", ledger)).toEqual(["late", iso(WEEKLY)]);
    expect(decide("13:00", ledger, undefined, { skipped: true })).toEqual([
      "skip",
      iso(WEEKLY),
    ]);
    expect(decide("13:00", ledger, undefined, { countNear: false })[0]).toBe(
      "extra",
    );
  });

  it("is not offered past its window, nor for a take from before it", () => {
    const missed = { ...owed, missedAfter: "2026-07-09T06:00:00Z" };
    const coming = { ...owed, at: "2026-07-10T03:00:00Z" };
    expect(decide("13:00", { rows: [], openDoses: [missed] })[0]).toBe("extra");
    expect(decide("13:00", { rows: [], openDoses: [coming] })[0]).toBe("extra");
  });

  it("yields to the dose of the day that is nearer", () => {
    const plans = [weeklyPlan, dailyPlan];
    const ledger = { rows: [morning], openDoses: [owed] };
    expect(decide("06:30", ledger, plans)).toEqual(["late", iso(morning.at)]);
    expect(decide("09:30", ledger, plans)).toEqual(["late", iso(morning.at)]);
    // More than two hours ahead the open one is meant.
    expect(decide("05:30", ledger, plans)).toEqual(["late", iso(WEEKLY)]);
  });

  it("stands once where a row names it too", () => {
    const row = { ...owed, kind: "slot" as const, state: "overdue" };
    const slots = openSlotsOf({ rows: [row], openDoses: [owed] }, day);
    expect(slots).toHaveLength(1);
  });

  it("changes nothing for two plans on fixed days", () => {
    const plans = [dailyPlan, { ...dailyPlan, timesOfDay: ["11:00"] }];
    const later = {
      ...morning,
      at: "2026-07-09T11:00:00Z",
      timeOfDay: "11:00",
    };
    const ledger = { rows: [morning, later], openDoses: [] };
    // Two hours past the first and one and a half ahead of the second.
    expect(decide("09:45", ledger, plans)).toEqual(["late", iso(morning.at)]);
  });
});
