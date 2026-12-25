/**
 * The one rule for the adult WHO weight and BMI cut-offs, the one BMI chart
 * band geometry, the one record height, and the report's one BMI.
 */
import { describe, expect, it } from "vitest";

import { whoWeightBandsApply } from "@/lib/analytics/classifications";
import { buildWhoBmiBands } from "@/lib/analytics/value-bands";
import { withoutRestatedRows } from "@/lib/doctor-report-helpers";
import { recordHeightCm } from "@/hooks/use-record-height";

describe("whoWeightBandsApply", () => {
  const adult = { ageYears: 40, managedProfile: false, pregnancy: false };

  it("grades an adult's record", () => {
    expect(whoWeightBandsApply(adult)).toBe(true);
    expect(whoWeightBandsApply({ ...adult, ageYears: 18 })).toBe(true);
  });

  it("does not grade a record under 18", () => {
    expect(whoWeightBandsApply({ ...adult, ageYears: 8 })).toBe(false);
    expect(whoWeightBandsApply({ ...adult, ageYears: 17 })).toBe(false);
  });

  it("does not grade a managed record without a date of birth", () => {
    expect(
      whoWeightBandsApply({ ...adult, ageYears: null, managedProfile: true }),
    ).toBe(false);
    // An own account without a date of birth keeps the adult bands.
    expect(whoWeightBandsApply({ ...adult, ageYears: null })).toBe(true);
    // A managed adult's record with a date of birth is graded.
    expect(whoWeightBandsApply({ ...adult, managedProfile: true })).toBe(true);
  });

  it("does not grade a pregnancy, whatever the age", () => {
    expect(whoWeightBandsApply({ ...adult, pregnancy: true })).toBe(false);
  });
});

describe("buildWhoBmiBands", () => {
  it("draws the WHO band the BMI charts drew before", () => {
    expect(buildWhoBmiBands()).toEqual([
      { min: 0, max: 17, color: "var(--destructive)", opacity: 0.16 },
      { min: 17, max: 18.5, color: "var(--warning)", opacity: 0.18 },
      { min: 18.5, max: 24.9, color: "var(--success)", opacity: 0.2 },
      { min: 24.9, max: 29.9, color: "var(--warning)", opacity: 0.18 },
      { min: 29.9, max: 120, color: "var(--destructive)", opacity: 0.16 },
    ]);
  });
});

describe("recordHeightCm", () => {
  it("is the viewer's own height on their own record", () => {
    expect(recordHeightCm(false, 180, undefined)).toBe(180);
    expect(recordHeightCm(false, null, 118)).toBeNull();
  });

  it("is the record's height under a switch, never the delegate's", () => {
    expect(recordHeightCm(true, 180, 118)).toBe(118);
    expect(recordHeightCm(true, 180, null)).toBeNull();
    expect(recordHeightCm(true, null, 118)).toBe(118);
  });

  it("is unknown under a switch until the record's read lands", () => {
    expect(recordHeightCm(true, 180, undefined)).toBeUndefined();
  });
});

describe("withoutRestatedRows", () => {
  it("drops the stored BMI series beside the report's own BMI", () => {
    const map = { WEIGHT: 1, BODY_MASS_INDEX: 2, RECOVERY_SCORE: 3, PULSE: 4 };
    expect(withoutRestatedRows(map, false)).toEqual({ WEIGHT: 1, PULSE: 4 });
  });

  it("keeps the stored BMI series where the report has none of its own", () => {
    const map = { WEIGHT: 1, BODY_MASS_INDEX: 2, RECOVERY_SCORE: 3 };
    expect(withoutRestatedRows(map, true)).toEqual({
      WEIGHT: 1,
      BODY_MASS_INDEX: 2,
    });
  });
});
