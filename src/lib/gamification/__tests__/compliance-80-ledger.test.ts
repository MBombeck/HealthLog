/**
 * The "80 % adherence" badge reads the rate the medication card shows. It
 * divided by the doses with a row (taken or skipped), so a forgotten dose
 * with no row counted for nothing and a deliberate skip counted against the
 * person: a beta account unlocked the badge while every card read under 10 %.
 */
import { describe, expect, it } from "vitest";
import { readSource } from "@/__tests__/helpers/source-files";
import {
  buildComplianceMedicationContext,
  calculateCompliance,
  lastNonSkippedTakenAt,
} from "@/lib/analytics/compliance";
import {
  getCompliance80DayKeys,
  type ComplianceBadgeMedication,
} from "../care-metrics";

const DAY = 86_400_000;
const NOW = new Date("2026-07-21T12:00:00.000Z");
const START = new Date(NOW.getTime() - 45 * DAY);
const TZ = "UTC";
const TODAY = "2026-07-21";

const medication: ComplianceBadgeMedication = {
  id: "med-1",
  createdAt: new Date(NOW.getTime() - 90 * DAY),
  startsOn: null,
  endsOn: null,
  endedAt: null,
  oneShot: false,
  schedules: [
    {
      windowStart: "08:00",
      windowEnd: "09:00",
      daysOfWeek: null,
      timesOfDay: ["08:00"],
    },
  ],
};

/** The 08:00 UTC dose `n` days before NOW, as the given outcome. */
function dose(n: number, kind: "taken" | "skipped") {
  const at = new Date(NOW.getTime() - n * DAY);
  at.setUTCHours(8, 0, 0, 0);
  return {
    medicationId: medication.id,
    scheduledFor: at,
    takenAt: kind === "taken" ? at : null,
    skipped: kind === "skipped",
  };
}

function cardRate30(events: ReturnType<typeof dose>[]): number {
  const ctx = buildComplianceMedicationContext(
    medication,
    lastNonSkippedTakenAt(events),
    TZ,
  );
  return calculateCompliance(
    events,
    medication.schedules,
    30,
    medication.createdAt,
    {
      now: NOW,
      medicationContext: ctx,
    },
  ).rate;
}

describe("80 % adherence badge from the compliance ledger", () => {
  it("counts a due dose with no row as missed", () => {
    // Taken on 20 of the last 30 days; the other 10 have no row at all.
    const events = Array.from({ length: 45 }, (_, n) => n)
      .filter((n) => n % 3 !== 0)
      .map((n) => dose(n, "taken"));
    const keys = getCompliance80DayKeys([medication], events, START, NOW, TZ);
    expect(cardRate30(events)).toBeLessThan(80);
    expect(keys).not.toContain(TODAY);
  });

  it("keeps a deliberate skip out of the denominator", () => {
    // Every dose answered; a quarter of them deliberately skipped.
    const events = Array.from({ length: 45 }, (_, n) =>
      dose(n, n % 4 === 0 ? "skipped" : "taken"),
    );
    const keys = getCompliance80DayKeys([medication], events, START, NOW, TZ);
    expect(cardRate30(events)).toBeGreaterThanOrEqual(80);
    expect(keys).toContain(TODAY);
  });

  it("counts an imported take, as the card does", () => {
    // Every dose taken, a third of them through a dose-history import.
    const events = Array.from({ length: 45 }, (_, n) => ({
      ...dose(n, "taken"),
      source: n % 3 === 0 ? "IMPORT" : "MANUAL",
    }));
    const keys = getCompliance80DayKeys([medication], events, START, NOW, TZ);
    expect(cardRate30(events)).toBe(100);
    expect(keys).toContain(TODAY);

    // The badge read keeps imported rows for the ledger and drops them only
    // for the streaks, or an imported take reads as a missed slot.
    const source = readSource("src/lib/gamification/achievements-result.ts", [
      "export async function buildAchievementsResult",
      "getCompliance80DayKeys(",
    ]);
    const read = source.slice(
      source.indexOf("prisma.medicationIntakeEvent.findMany("),
    );
    expect(read.slice(0, read.indexOf("}),"))).not.toMatch(/IMPORT/);
    expect(source).toMatch(
      /getCompliance80DayKeys\(\s*medications,\s*ledgerIntakeEvents\b/,
    );
  });
});
