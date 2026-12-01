/**
 * A WHOOP cycle runs from one sleep onset to the next. Its day-level rows
 * (day strain, energy, the cycle's heart rate) belong to the day its waking
 * period covers, the day the WHOOP app shows them under, not to the evening
 * the cycle started on.
 */
import { describe, expect, it } from "vitest";

import { cycleMeasuredAt, mapCycle } from "@/lib/whoop/map";
import type { WhoopCycle } from "@/lib/whoop/wire-types";
import { userDayKey } from "@/lib/tz/format";

const BERLIN = "Europe/Berlin";

function cycle(start: string, end: string | null): WhoopCycle {
  return {
    id: 1,
    user_id: 1,
    created_at: start,
    updated_at: end ?? start,
    start,
    end,
    score_state: "SCORED",
    score: {
      strain: 10,
      kilojoule: 9000,
      average_heart_rate: 65,
      max_heart_rate: 160,
    },
  };
}

/** Long after every cycle below, so an open one stands at start + 12 h. */
const LATER = new Date("2027-01-01T00:00:00.000Z");

function dayOf(c: WhoopCycle, tz = BERLIN): string {
  return userDayKey(cycleMeasuredAt(c, tz, LATER), tz);
}

describe("cycleMeasuredAt", () => {
  it("puts a cycle that starts before midnight on the following day", () => {
    // Monday 23:10 Berlin (CEST) to Tuesday 22:50.
    expect(
      dayOf(cycle("2026-06-01T21:10:00.000Z", "2026-06-02T20:50:00.000Z")),
    ).toBe("2026-06-02");
  });

  it("puts a cycle that starts just after midnight on that same day", () => {
    // Tuesday 00:40 Berlin to Wednesday 00:20: ending past midnight must not
    // move it to Wednesday.
    expect(
      dayOf(cycle("2026-06-01T22:40:00.000Z", "2026-06-02T22:20:00.000Z")),
    ).toBe("2026-06-02");
  });

  it("keeps two cycles either side of midnight on consecutive days", () => {
    const early = cycle("2026-06-01T21:59:00.000Z", "2026-06-02T22:01:00.000Z");
    const late = cycle("2026-06-02T22:01:00.000Z", "2026-06-03T21:30:00.000Z");
    expect(dayOf(early)).toBe("2026-06-02");
    expect(dayOf(late)).toBe("2026-06-03");
  });

  it("gives the open cycle the instant it keeps once it closes", () => {
    const open = cycle("2026-06-01T21:10:00.000Z", null);
    const closed = cycle(
      "2026-06-01T21:10:00.000Z",
      "2026-06-02T20:50:00.000Z",
    );
    expect(cycleMeasuredAt(open, BERLIN, LATER)).toEqual(
      cycleMeasuredAt(closed, BERLIN, LATER),
    );
  });

  it("gives two short cycles on one day an instant each", () => {
    // A daytime sleep after a night shift, then an early night: both cover
    // Tuesday, and neither may overwrite the other.
    const nap = cycle("2026-06-01T11:00:00.000Z", "2026-06-01T21:30:00.000Z");
    const night = cycle("2026-06-01T21:30:00.000Z", "2026-06-02T21:00:00.000Z");
    expect(dayOf(nap)).toBe("2026-06-02");
    expect(dayOf(night)).toBe("2026-06-02");
    expect(cycleMeasuredAt(nap, BERLIN, LATER)).not.toEqual(
      cycleMeasuredAt(night, BERLIN, LATER),
    );
  });

  it("holds across the spring-forward night", () => {
    // Saturday 28 March 23:30 CET; clocks jump 02:00 -> 03:00 on Sunday.
    expect(
      dayOf(cycle("2026-03-28T22:30:00.000Z", "2026-03-29T21:00:00.000Z")),
    ).toBe("2026-03-29");
    // 01:30 CET, half an hour before the jump.
    expect(
      dayOf(cycle("2026-03-29T00:30:00.000Z", "2026-03-29T21:00:00.000Z")),
    ).toBe("2026-03-29");
  });

  it("holds across the fall-back night", () => {
    // Saturday 24 October 23:45 CEST; clocks fall 03:00 -> 02:00 on Sunday.
    expect(
      dayOf(cycle("2026-10-24T21:45:00.000Z", "2026-10-25T22:30:00.000Z")),
    ).toBe("2026-10-25");
    // 02:30 in the repeated hour, after the fall.
    expect(
      dayOf(cycle("2026-10-25T01:30:00.000Z", "2026-10-25T22:30:00.000Z")),
    ).toBe("2026-10-25");
  });

  it("lands on the covered day in the user's own zone", () => {
    // 23:30 in New York is already the next UTC day.
    const ny = cycle("2026-06-02T03:30:00.000Z", "2026-06-03T03:00:00.000Z");
    expect(dayOf(ny, "America/New_York")).toBe("2026-06-02");
    // 23:30 in Tokyo is 14:30 UTC the same day.
    const tokyo = cycle("2026-06-01T14:30:00.000Z", "2026-06-02T14:00:00.000Z");
    expect(dayOf(tokyo, "Asia/Tokyo")).toBe("2026-06-02");
  });
});

describe("the open cycle", () => {
  // Monday 23:10 Berlin (CEST); start + 12 h is Tuesday 11:10.
  const open = cycle("2026-06-01T21:10:00.000Z", null);

  it("is visible today before start + 12 h", () => {
    // Tuesday 07:30 Berlin.
    const now = new Date("2026-06-02T05:30:00.000Z");
    const at = cycleMeasuredAt(open, BERLIN, now);
    expect(at.getTime()).toBeLessThanOrEqual(now.getTime());
    expect(userDayKey(at, BERLIN)).toBe("2026-06-02");
    // A reader bounded by `measuredAt <= now` over today finds it.
    const rows = mapCycle(open, BERLIN, now);
    expect(
      rows.filter(
        (r) =>
          r.measuredAt <= now &&
          userDayKey(r.measuredAt, BERLIN) === "2026-06-02",
      ),
    ).toHaveLength(4);
  });

  it("never slips back onto yesterday before midnight", () => {
    // Monday 23:40 Berlin: the cycle covers Tuesday, which has not begun.
    const now = new Date("2026-06-01T21:40:00.000Z");
    const at = cycleMeasuredAt(open, BERLIN, now);
    expect(userDayKey(at, BERLIN)).toBe("2026-06-02");
    expect(at.toISOString()).toBe("2026-06-01T22:00:00.000Z");
  });

  it("stops at start + 12 h and keeps it once the cycle closes", () => {
    const afternoon = new Date("2026-06-02T13:00:00.000Z");
    const closed = cycle(
      "2026-06-01T21:10:00.000Z",
      "2026-06-02T20:50:00.000Z",
    );
    expect(cycleMeasuredAt(open, BERLIN, afternoon)).toEqual(
      cycleMeasuredAt(closed, BERLIN, afternoon),
    );
    expect(cycleMeasuredAt(closed, BERLIN, afternoon).toISOString()).toBe(
      "2026-06-02T09:10:00.000Z",
    );
  });

  it("holds the floor on the spring-forward day", () => {
    // Saturday 23:30 CET; Sunday begins at 23:00 UTC, and at 05:00 UTC the
    // open cycle stands at now on Sunday.
    const spring = cycle("2026-03-28T22:30:00.000Z", null);
    const at = cycleMeasuredAt(
      spring,
      BERLIN,
      new Date("2026-03-29T05:00:00.000Z"),
    );
    expect(at.toISOString()).toBe("2026-03-29T05:00:00.000Z");
    expect(userDayKey(at, BERLIN)).toBe("2026-03-29");
  });
});

describe("mapCycle day placement", () => {
  it("stamps every cycle row on the day the cycle covers", () => {
    const rows = mapCycle(
      cycle("2026-06-01T21:10:00.000Z", "2026-06-02T20:50:00.000Z"),
      BERLIN,
      LATER,
    );
    expect(rows.map((r) => r.type).sort()).toEqual([
      "AVERAGE_HEART_RATE",
      "DAY_STRAIN",
      "ENERGY_EXPENDITURE_KJ",
      "MAX_HEART_RATE",
    ]);
    for (const row of rows) {
      expect(userDayKey(row.measuredAt, BERLIN)).toBe("2026-06-02");
    }
  });
});
