import { describe, expect, it } from "vitest";

import {
  forgetSharedMinutes,
  lineOf,
  noteOutsidePlan,
  notePlannedDose,
  planFactOf,
  planFactOfDose,
  planFactOfMove,
} from "@/lib/medications/scheduling/plan-line";

const ZONE = "Europe/Berlin";
const EIGHT = "2026-07-06T06:00:00.000Z";
const NONE = {
  planLineId: null,
  plannedAt: null,
  plannedZone: null,
  outsidePlan: null,
};

function planned(iso: string, line: string | undefined): Date {
  const at = new Date(iso);
  notePlannedDose(at, line, ZONE);
  return at;
}

describe("the line of a schedule row", () => {
  it("is the one it took over, else its own id", () => {
    expect(lineOf({ id: "new", lineId: "old" })).toBe("old");
    expect(lineOf({ id: "new", lineId: null })).toBe("new");
  });
  it("is not known when the row was read without the column", () => {
    expect(lineOf({ id: "new" })).toBeUndefined();
    expect(planFactOf(planned(EIGHT, lineOf({ id: "new" })))).toEqual({});
  });
});

describe("the fact a write stores", () => {
  it("is the line, the planned instant and the zone", () => {
    const at = planned(EIGHT, "tablet");
    expect(planFactOf(at)).toEqual({
      planLineId: "tablet",
      plannedAt: at,
      plannedZone: ZONE,
      outsidePlan: null,
    });
  });
  it("is empty for a copy of the slot, never another line", () => {
    planned(EIGHT, "tablet");
    expect(planFactOf(new Date(EIGHT))).toEqual({});
    expect(planFactOf(null)).toEqual({});
  });
  it("is outside the plan for a pin on the take's own time", () => {
    const at = planned(EIGHT, "tablet");
    expect(
      planFactOfDose({
        slot: at,
        takenAt: new Date(EIGHT),
        attributionSource: "USER_PIN",
      }),
    ).toEqual({ ...NONE, outsidePlan: true });
  });
  it("drops what a moved dose knew of its old slot", () => {
    expect(planFactOfMove(new Date(EIGHT))).toEqual(NONE);
  });
});

describe("a minute two lines share", () => {
  it("is neither's", () => {
    const tablet = planned(EIGHT, "tablet");
    const shot = planned(EIGHT, "shot");
    const later = planned("2026-07-06T07:00:00.000Z", "shot");
    forgetSharedMinutes([tablet, shot, later]);
    expect(planFactOf(tablet)).toEqual({});
    expect(planFactOf(shot)).toEqual({});
    expect(planFactOf(later).planLineId).toBe("shot");
  });
  it("stays the line's own when it is minted twice", () => {
    const one = planned(EIGHT, "tablet");
    const two = planned(EIGHT, "tablet");
    forgetSharedMinutes([one, two]);
    expect(planFactOf(one).planLineId).toBe("tablet");
  });
  it("leaves a dose outside the plan as it is", () => {
    const extra = new Date(EIGHT);
    noteOutsidePlan(extra);
    forgetSharedMinutes([extra, planned(EIGHT, "tablet")]);
    expect(planFactOf(extra).outsidePlan).toBe(true);
  });
});
