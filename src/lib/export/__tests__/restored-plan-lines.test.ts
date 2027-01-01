import { describe, expect, it } from "vitest";

import {
  payloadWithLines,
  restoredLinesOf,
  restoredPlanFact,
} from "@/lib/export/restored-plan-lines";

type Medication = Parameters<typeof restoredLinesOf>[0];
type Dose = Parameters<typeof restoredPlanFact>[0];

const ARCHIVED = [
  { timesOfDay: ["08:00"], lineId: "tablet" },
  { timesOfDay: ["20:00"], lineId: "dropped" },
];
const medication = (id?: string) =>
  ({
    id,
    schedules: [{ lineId: "tablet" }, { lineId: "shot" }],
    scheduleRevisions: [{ payload: ARCHIVED }],
  }) as unknown as Medication;

it("keeps the lines of a disaster-recovery file", () => {
  const lines = restoredLinesOf(medication("row"));
  expect(lines("tablet")).toBe("tablet");
  expect(lines(undefined)).toBeNull();
});

describe("a portable file", () => {
  const lines = restoredLinesOf(medication());

  it("gives each line one fresh id, in the archive too", () => {
    const fresh = ["tablet", "shot", "dropped"].map(lines);
    expect(new Set(fresh).size).toBe(3);
    for (const id of fresh) {
      expect(id).toMatch(/^[0-9a-f-]{36}$/);
    }
    expect(payloadWithLines(ARCHIVED, lines)).toEqual([
      { timesOfDay: ["08:00"], lineId: fresh[0] },
      { timesOfDay: ["20:00"], lineId: fresh[2] },
    ]);
  });

  it("leaves a dose empty that names a line the file does not hold", () => {
    expect(lines("someone else's")).toBeNull();
    expect(
      restoredPlanFact(
        { planLineId: "someone else's", outsidePlan: false } as Dose,
        lines,
      ),
    ).toEqual({
      planLineId: null,
      plannedAt: null,
      plannedZone: null,
      outsidePlan: null,
    });
  });
});

it("leaves an archive written before the column alone", () => {
  const old = [{ timesOfDay: ["08:00"] }];
  expect(payloadWithLines(old, restoredLinesOf(medication()))).toEqual(old);
});
