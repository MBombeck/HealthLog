/**
 * The dose badges read the ledger the medication card reads. The adherence
 * badge divided by the doses with a row, so a forgotten dose with no row
 * counted for nothing and a deliberate skip counted against the person: a
 * beta account unlocked it while every card read under 10 %. The on-time
 * badge kept a three-hour grace of its own, so a dose the history calls late
 * made a perfect day.
 */
import { describe, expect, it } from "vitest";
import { readSource } from "@/__tests__/helpers/source-files";
import {
  buildComplianceMedicationContext,
  lastNonSkippedTakenAt,
} from "@/lib/analytics/compliance";
import { complianceOver } from "@/lib/analytics/compliance/__tests__/ledger-questions";
import { getDoseDays, type BadgeMedication } from "../care-metrics";

const DAY = 86_400_000;
const NOW = new Date("2026-07-21T12:00:00.000Z");
const START = new Date(NOW.getTime() - 45 * DAY);
const TZ = "UTC";
const TODAY = "2026-07-21";

const medication: BadgeMedication = {
  id: "med-1",
  active: true,
  pausedAt: null,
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
    autoMissed: false,
    attributionSource: "AUTO" as const,
    source: "WEB",
  };
}

type Dose = ReturnType<typeof dose>;

function daysOf(events: Dose[], tz = TZ, now = NOW) {
  return getDoseDays({
    medications: [medication],
    events,
    from: START,
    now,
    tz,
  });
}

function cardRate30(events: Dose[]): number {
  const ctx = buildComplianceMedicationContext(
    medication,
    lastNonSkippedTakenAt(events),
    TZ,
  );
  return complianceOver(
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
    const keys = daysOf(events).goodAdherence;
    expect(cardRate30(events)).toBeLessThan(80);
    expect(keys).not.toContain(TODAY);
  });

  it("keeps a deliberate skip out of the denominator", () => {
    // Every dose answered; a quarter of them deliberately skipped.
    const events = Array.from({ length: 45 }, (_, n) =>
      dose(n, n % 4 === 0 ? "skipped" : "taken"),
    );
    const keys = daysOf(events).goodAdherence;
    expect(cardRate30(events)).toBeGreaterThanOrEqual(80);
    expect(keys).toContain(TODAY);
  });

  it("counts an imported take, as the card does", () => {
    // Every dose taken, a third of them through a dose-history import.
    const events = Array.from({ length: 45 }, (_, n) => ({
      ...dose(n, "taken"),
      source: n % 3 === 0 ? "IMPORT" : "WEB",
    }));
    const keys = daysOf(events).goodAdherence;
    expect(cardRate30(events)).toBe(100);
    expect(keys).toContain(TODAY);

    // The badge read keeps imported rows for the ledger and drops them only
    // for the streaks, or an imported take reads as a missed slot.
    const source = readSource("src/lib/gamification/achievements-result.ts", [
      "export async function buildAchievementsResult",
      "getDoseDays({",
    ]);
    const read = source.slice(
      source.indexOf("prisma.medicationIntakeEvent.findMany("),
    );
    expect(read.slice(0, read.indexOf("}),"))).not.toMatch(/IMPORT/);
    expect(source).toMatch(
      /getDoseDays\(\{\s*medications,\s*events: ledgerIntakeEvents\b/,
    );
  });
});

describe("a medication switched off before its pauses were recorded", () => {
  const off: BadgeMedication = {
    ...medication,
    id: "med-off",
    active: false,
    pausedAt: new Date(NOW.getTime() - 40 * DAY),
    // Off since then, with no pause on record.
    pauseEras: [],
  };
  const events = Array.from({ length: 26 }, (_, n) => dose(n, "taken"));
  const read = (medications: BadgeMedication[]) =>
    getDoseDays({ medications, events, from: START, now: NOW, tz: TZ });

  it("expects nothing from the day it was switched off", () => {
    expect(read([medication, off])).toEqual(read([medication]));
    expect(read([medication, off]).missFree).toHaveLength(26);
  });

  it("still counts the doses it missed before that", () => {
    const recent = { ...off, pausedAt: new Date(NOW.getTime() - 3 * DAY) };
    expect(read([medication, recent]).missFree).toHaveLength(3);
  });
});

describe("days without a missed dose", () => {
  const missFree = (events: Dose[], tz?: string, now?: Date) =>
    daysOf(events, tz, now).missFree;

  it("holds the days whose doses were taken or deliberately skipped", () => {
    expect(
      missFree([dose(3, "taken"), dose(2, "skipped"), dose(1, "taken")]),
    ).toEqual(["2026-07-18", "2026-07-19", "2026-07-20"]);
  });

  it("leaves out a day with a dose nobody recorded, whether or not the pass stamped it", () => {
    const stamped = { ...dose(2, "taken"), takenAt: null, autoMissed: true };
    expect(missFree([dose(3, "taken"), stamped, dose(1, "taken")])).toEqual([
      "2026-07-18",
      "2026-07-20",
    ]);
    expect(missFree([dose(3, "taken"), dose(1, "taken")])).toEqual([
      "2026-07-18",
      "2026-07-20",
    ]);
  });

  it("counts a take over the stamp of the auto-miss pass", () => {
    expect(missFree([{ ...dose(1, "taken"), autoMissed: true }])).toEqual([
      "2026-07-20",
    ]);
  });

  it("earns nothing from an imported dose", () => {
    expect(missFree([{ ...dose(1, "taken"), source: "IMPORT" }])).toEqual([]);
  });

  it("files a dose under the person's own day", () => {
    // 08:00 in Honolulu is 18:00Z, in Kiritimati 18:00Z the day before.
    for (const [tz, at] of [
      ["Pacific/Honolulu", "2026-07-20T18:00:00Z"],
      ["Pacific/Kiritimati", "2026-07-19T18:00:00Z"],
    ]) {
      const instant = new Date(at);
      expect(
        missFree(
          [{ ...dose(1, "taken"), scheduledFor: instant, takenAt: instant }],
          tz,
        ),
      ).toEqual(["2026-07-20"]);
    }
  });
});

describe("days with every dose on time", () => {
  const late = (n: number, minutes: number) => {
    const taken = dose(n, "taken");
    return {
      ...taken,
      takenAt: new Date(taken.scheduledFor.getTime() + minutes * 60_000),
    };
  };

  it("needs the dose inside its own window, as the history words it", () => {
    expect(daysOf([late(2, 30), late(1, 150)]).onTime).toEqual(["2026-07-19"]);
  });

  it("is not reached by a skipped dose", () => {
    expect(daysOf([dose(1, "skipped")]).onTime).toEqual([]);
  });
});
