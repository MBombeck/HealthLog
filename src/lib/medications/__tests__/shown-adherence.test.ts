/**
 * The streak the server publishes beside a rate that has none: it
 * survives days nothing was expected, and stops with the plan.
 */
import { describe, expect, it } from "vitest";

import { buildMedicationComplianceBundle } from "@/lib/analytics/compliance/display";
import {
  buildComplianceMedicationContext,
  type ComplianceSchedule,
  type IntakeEvent,
} from "@/lib/analytics/compliance/types";
import { shownAdherence } from "../shown-adherence";

const DAY = 86_400_000;
const FIRST = new Date("2026-04-01T08:00:00.000Z");

/** The 08:00 dose `n` days after the first of April. */
function dose(n: number, kind: "taken" | "skipped"): IntakeEvent {
  const at = new Date(FIRST.getTime() + n * DAY);
  return {
    scheduledFor: at,
    takenAt: kind === "taken" ? at : null,
    skipped: kind === "skipped",
    autoMissed: false,
    attributionSource: "AUTO",
  };
}

const taken = (days: number) =>
  Array.from({ length: days }, (_, n) => dose(n, "taken"));

function shown(
  events: IntakeEvent[],
  asOf: string,
  plan: { rrule?: string; endsOn?: Date; oneShot?: boolean } = {},
) {
  const schedule: ComplianceSchedule = {
    windowStart: "08:00",
    windowEnd: "09:00",
    timesOfDay: ["08:00"],
    daysOfWeek: null,
    rrule: plan.oneShot ? null : (plan.rrule ?? "FREQ=DAILY"),
  };
  const { complianceDisplay } = buildMedicationComplianceBundle(
    events,
    [schedule],
    buildComplianceMedicationContext(
      {
        startsOn: new Date("2026-04-01T00:00:00.000Z"),
        endsOn: plan.endsOn ?? null,
        endedAt: null,
        oneShot: plan.oneShot ?? false,
        createdAt: new Date("2026-04-01T00:00:00.000Z"),
      },
      events.findLast((e) => e.takenAt)?.takenAt ?? null,
      "UTC",
    ),
    new Date(asOf),
  );
  return {
    ...shownAdherence({ complianceDisplay }),
    // On the wire for the iPhone app; the web shows no streak.
    streak: complianceDisplay.short.streak,
  };
}

describe("the streak beside a rate without a dose behind it", () => {
  it("keeps its length over a week of deliberate skips", () => {
    const events = [
      ...taken(10),
      ...Array.from({ length: 7 }, (_, n) => dose(10 + n, "skipped")),
    ];
    expect(shown(events, "2026-04-17T20:00:00.000Z")).toMatchObject({
      rate7: null,
      streak: 17,
    });
  });

  it.each([
    [
      "a course past its end date",
      { endsOn: new Date("2026-04-10T00:00:00Z") },
      10,
    ],
    [
      "a plan with a counted number of doses",
      { rrule: "FREQ=DAILY;COUNT=10" },
      10,
    ],
    ["a single dose", { oneShot: true }, 1],
  ])("stops growing with %s", (_name, plan, days) => {
    expect(shown(taken(days), "2026-07-27T12:00:00.000Z", plan)).toMatchObject({
      rate7: null,
      streak: days,
    });
  });

  it("still carries a weekly plan over the days between two doses", () => {
    const events = [dose(0, "taken"), dose(7, "taken")];
    expect(
      shown(events, "2026-04-13T12:00:00.000Z", { rrule: "FREQ=WEEKLY" })
        .streak,
    ).toBe(13);
  });
});
