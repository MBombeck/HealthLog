/**
 * The amount a form offers: that of the slot, and off the plan the one the
 * supply books (`scheduling/slot-dose.ts` answers the units by the same rule).
 */
import { describe, expect, it } from "vitest";

import {
  doseToOffer,
  type OfferFor,
  type OfferedMedication,
} from "@/lib/medications/plan-amount";
import type { SlotDose } from "@/lib/medications/slot-dose-text";

type Plan = OfferedMedication["schedules"][number];
const fixed = (dose: string | null, unitsPerDose: number | null): Plan => ({
  dose,
  unitsPerDose,
  scheduleType: "SCHEDULED",
});
const prn = (dose: string | null, unitsPerDose: number | null): Plan => ({
  dose,
  unitsPerDose,
  scheduleType: "PRN",
});
const rolling = (dose: string | null, unitsPerDose: number | null): Plan => ({
  ...fixed(dose, unitsPerDose),
  rollingIntervalDays: 3,
});

const offer = (kind: OfferFor["kind"], schedules: Plan[], dose = "1 tablets") =>
  doseToOffer(kind === "slot" ? { kind, slotDose: null } : { kind }, {
    dose,
    unitsPerDose: 1,
    schedules,
  });

const HINT = { dose: null, unit: null, differs: true };

describe("a dose on no slot", () => {
  it("is for the as-needed plan, beside a scheduled one too", () => {
    for (const beside of [[], [fixed("3 tablets", 3)]]) {
      expect(offer("extra", [prn("2 tablets", 2), ...beside])).toMatchObject({
        dose: "2 tablets",
        units: 2,
      });
    }
  });

  it("is for the medication's own amount, never a scheduled plan's", () => {
    expect(offer("extra", [fixed("2 tablets", 2)])).toMatchObject({
      dose: "1 tablets",
      units: 1,
    });
  });

  it("never calls two units of an as-needed plan one", () => {
    expect(offer("extra", [prn(null, 2)])).toMatchObject({
      dose: null,
      units: 2,
      unit: "tablets",
    });
  });

  it("compares an as-needed plan with the scheduled ones, not back", () => {
    const plans = [fixed(null, 1), prn(null, 2)];
    expect(offer("extra", plans, "10 mg")).toMatchObject(HINT);
    expect(offer("slot", plans, "10 mg")).toMatchObject({ dose: "10 mg" });
  });

  it("has no amount where as-needed plans disagree", () => {
    expect(offer("extra", [prn(null, 2), prn(null, 3)])).toMatchObject({
      ...HINT,
      ambiguous: true,
    });
  });

  it("has one only for certain where a plan counts from the last dose", () => {
    expect(offer("extra", [rolling("2 tablets", 2)])?.dose).toBe("2 tablets");
    expect(
      offer("extra", [fixed(null, null), rolling("4 tablets", 4)]),
    ).toMatchObject(HINT);
  });
});

describe("a slot whose amount the server does not know", () => {
  it("takes what all scheduled plans share, else points to the plan", () => {
    expect(
      offer("slot", [fixed("2 tablets", 2), fixed("2 tablets", 2)])?.dose,
    ).toBe("2 tablets");
    expect(
      offer("slot", [fixed("1 tablets", 1), fixed("0.5 tablets", 0.5)]),
    ).toMatchObject(HINT);
  });
});

describe("a dose that may be either", () => {
  it("is offered only when both cases agree", () => {
    expect(offer("unknown", [fixed(null, null)])?.dose).toBe("1 tablets");
    expect(offer("unknown", [fixed("2 tablets", 2)])).toBeNull();
  });
});

it("is the slot's amount when the server knows it", () => {
  const slotDose: SlotDose = {
    dose: null,
    units: 2,
    unit: "tablets",
    differs: true,
    ambiguous: false,
  };
  expect(
    doseToOffer({ kind: "slot", slotDose }, { dose: "5 mg", schedules: [] }),
  ).toEqual(slotDose);
});
