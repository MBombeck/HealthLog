/**
 * The medication goal reads the doses the cards read. It pooled
 * taken / (taken + skipped + missed) while each card divides by taken +
 * missed, and it coloured its days from the stored rows: five taken and two
 * skipped read 100 % on the card and 71 % "Good" on the goal beside it, a
 * skip day was red and a due dose nobody recorded left no day at all.
 */
import { describe, expect, it } from "vitest";
import { readSource } from "@/__tests__/helpers/source-files";
import {
  buildComplianceMedicationContext,
  lastNonSkippedTakenAt,
} from "@/lib/analytics/compliance";
import { complianceOver } from "@/lib/analytics/compliance/__tests__/ledger-questions";
import { buildMedicationTarget } from "../medication-builder";
import type { TargetIntakeEvent, TargetMedication } from "../types";

const DAY = 86_400_000;
const NOW = new Date("2026-07-21T12:00:00.000Z");
const TZ = "UTC";

const medication: TargetMedication = {
  id: "med-1",
  name: "Daily",
  createdAt: new Date(NOW.getTime() - 60 * DAY),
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

/** The 08:00 UTC dose `n` days before NOW. */
const slot = (n: number) => {
  const d = new Date(NOW.getTime() - n * DAY);
  d.setUTCHours(8, 0, 0, 0);
  return d;
};

function event(n: number, kind: "taken" | "skipped"): TargetIntakeEvent {
  return {
    medicationId: medication.id,
    scheduledFor: slot(n),
    takenAt: kind === "taken" ? slot(n) : null,
    skipped: kind === "skipped",
    autoMissed: false,
    attributionSource: "AUTO" as const,
  };
}

describe("medication goal from the compliance ledger", () => {
  // Today's dose (day 0) is taken; days 1 and 2 skipped; days 3 to 6
  // taken; nothing recorded on day 7 and before, so those doses are missed.
  const events: TargetIntakeEvent[] = [
    event(0, "taken"),
    event(1, "skipped"),
    event(2, "skipped"),
    event(3, "taken"),
    event(4, "taken"),
    event(5, "taken"),
    event(6, "taken"),
  ];
  const target = buildMedicationTarget({
    activeMedications: [medication],
    intakeEvents: events,
    timezone: TZ,
    now: NOW,
  });

  it("reads the card's 7- and 30-day rates for a single medication", () => {
    const ctx = buildComplianceMedicationContext(
      medication,
      lastNonSkippedTakenAt(events),
      TZ,
    );
    const card = (days: number) =>
      complianceOver(events, medication.schedules, days, medication.createdAt, {
        now: NOW,
        medicationContext: ctx,
      }).rate;
    expect(target?.current).toBe(card(7));
    expect(target?.average30).toBe(card(30));
    expect(target?.current).toBe(100);
  });

  it("gives a skip day no band and a missed day a red one", () => {
    const strip = target?.consistency7d ?? [];
    // Oldest first: days 6..0 before NOW.
    expect(strip).toEqual(["in", "in", "in", "in", null, null, "in"]);
    // Day 7 had a due dose and no row: the ledger counts it missed.
    expect(target?.daysLogged30d).toBeGreaterThan(5);
  });

  it("binds a pinned take and counts an auto-missed dose as the card does", () => {
    // Day 8 taken at 14:00 and pinned onto its 08:00 slot; day 9 flipped
    // to missed by the auto-miss job.
    const pinnedAt = slot(8);
    pinnedAt.setUTCHours(14, 0, 0, 0);
    const withPinAndMiss: TargetIntakeEvent[] = [
      ...events,
      {
        ...event(8, "taken"),
        takenAt: pinnedAt,
        attributionSource: "USER_PIN",
      },
      { ...event(9, "skipped"), autoMissed: true },
    ];
    const ctx = buildComplianceMedicationContext(
      medication,
      lastNonSkippedTakenAt(withPinAndMiss),
      TZ,
    );
    const goal = buildMedicationTarget({
      activeMedications: [medication],
      intakeEvents: withPinAndMiss,
      timezone: TZ,
      now: NOW,
    });
    const card = complianceOver(
      withPinAndMiss,
      medication.schedules,
      30,
      medication.createdAt,
      { now: NOW, medicationContext: ctx },
    );
    expect(goal?.average30).toBe(card.rate);
  });

  it("reads the intake rows with the card's select", () => {
    // Without the pin and auto-miss fields the ledger reads a pinned take as
    // ad hoc plus a missed slot, under the card beside it.
    const source = readSource("src/lib/targets/build-response.ts", [
      "export async function buildTargetsResponse",
      "prisma.medicationIntakeEvent.findMany(",
    ]);
    const read = source.slice(
      source.indexOf("prisma.medicationIntakeEvent.findMany("),
    );
    expect(read.slice(0, read.indexOf("});"))).toMatch(
      /select:\s*COMPLIANCE_EVENT_SELECT\b/,
    );
  });

  it("builds no rate or band of its own", () => {
    const source = readSource("src/lib/targets/medication-builder.ts", [
      "export function buildMedicationTarget",
      "dailyComplianceRatesFromLedger(",
    ]);
    expect(source).not.toMatch(/totalExpected|\.scheduledFor/);
  });
});
