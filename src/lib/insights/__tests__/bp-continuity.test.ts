/**
 * Blood-pressure medication continuity per day follows the cadence. The
 * status text divided each day's takes by the number of schedule rows and
 * the overview did the same on other day boundaries, so a Monday-to-Friday
 * tablet read 0 % every weekend and a row with two times read 100 % after
 * one dose.
 */
import { describe, expect, it } from "vitest";
import { readSourceFolder } from "@/__tests__/helpers/source-files";
import {
  bpContinuityByDay,
  type ContinuityIntakeEvent,
  type ContinuityMedication,
} from "../bp-continuity";

const DAY = 86_400_000;
// Wednesday 2026-07-22, noon UTC.
const NOW = new Date("2026-07-22T12:00:00.000Z");
const FROM = new Date(NOW.getTime() - 14 * DAY);

function medication(
  schedule: Partial<ContinuityMedication["schedules"][number]>,
): ContinuityMedication {
  return {
    id: "med-bp",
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
        ...schedule,
      },
    ],
  };
}

const taken = (iso: string): ContinuityIntakeEvent => ({
  medicationId: "med-bp",
  scheduledFor: new Date(iso),
  takenAt: new Date(iso),
  skipped: false,
  autoMissed: false,
  attributionSource: "AUTO" as const,
});

describe("bpContinuityByDay", () => {
  it("expects nothing at the weekend for a Monday-to-Friday tablet", () => {
    const events: ContinuityIntakeEvent[] = [];
    for (let n = 1; n <= 14; n++) {
      const d = new Date(NOW.getTime() - n * DAY);
      const weekday = d.getUTCDay();
      if (weekday === 0 || weekday === 6) continue;
      events.push(taken(`${d.toISOString().slice(0, 10)}T08:00:00.000Z`));
    }
    const byDay = bpContinuityByDay({
      medications: [medication({ daysOfWeek: "1,2,3,4,5" })],
      events,
      from: FROM,
      now: NOW,
      timeZone: "UTC",
      dayZone: "UTC",
    });
    expect(byDay.get("2026-07-18")).toBeUndefined(); // Saturday
    expect(byDay.get("2026-07-19")).toBeUndefined(); // Sunday
    expect(byDay.get("2026-07-17")).toBe(1); // Friday
    expect([...byDay.values()].every((v) => v === 1)).toBe(true);
  });

  it("expects both doses of a row with two times", () => {
    const byDay = bpContinuityByDay({
      medications: [medication({ timesOfDay: ["08:00", "20:00"] })],
      events: [taken("2026-07-20T08:00:00.000Z")],
      from: FROM,
      now: NOW,
      timeZone: "UTC",
      dayZone: "UTC",
    });
    expect(byDay.get("2026-07-20")).toBe(0.5);
  });

  it("counts a due dose nobody recorded as missed", () => {
    const byDay = bpContinuityByDay({
      medications: [medication({})],
      events: [],
      from: FROM,
      now: NOW,
      timeZone: "UTC",
      dayZone: "UTC",
    });
    expect(byDay.get("2026-07-20")).toBe(0);
  });
});

describe("insights count expected doses from the cadence", () => {
  it("uses the number of schedule rows only to ask whether there is one", () => {
    const files = readSourceFolder("src/lib/insights", {
      floor: 150,
      include: (rel) =>
        /\.tsx?$/.test(rel) &&
        !/\.test\.tsx?$/.test(rel) &&
        !rel.includes("__tests__/"),
    });
    const offenders: string[] = [];
    for (const [rel, text] of files) {
      text.split("\n").forEach((line, i) => {
        const code = line.replace(/\/\/.*$/, "");
        if (!/schedules\.length/.test(code)) return;
        if (/schedules\.length\s*(?:===|!==|>|<|>=|<=)\s*0\b/.test(code)) {
          return;
        }
        offenders.push(`${rel}:${i + 1}`);
      });
    }
    expect(offenders).toEqual([]);
  });
});
