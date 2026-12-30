import { describe, expect, it } from "vitest";

import { encodeCadence } from "@/components/medications/scheduling/encode-cadence";
import type { CadenceSubControls } from "@/components/medications/scheduling/types";

describe("encodeCadence", () => {
  const baseSub: CadenceSubControls = {
    weekdays: ["MO", "WE", "FR"],
    intervalWeeks: 2,
    dayOfMonth: 15,
    intervalMonths: 3,
    yearlyDate: "2026-01-01",
    rollingDays: 7,
  };

  it("daily → FREQ=DAILY", () => {
    const v = encodeCadence("daily", baseSub);
    expect(v).toEqual({
      kind: "daily",
      rrule: "FREQ=DAILY",
      rollingIntervalDays: null,
      oneShot: false,
    });
  });

  it("weekdays (Mo, We, Fr) → FREQ=WEEKLY;BYDAY=MO,WE,FR", () => {
    const v = encodeCadence("weekdays", baseSub);
    expect(v.rrule).toBe("FREQ=WEEKLY;BYDAY=MO,WE,FR");
    expect(v.kind).toBe("weekdays");
    expect(v.rollingIntervalDays).toBeNull();
    expect(v.oneShot).toBe(false);
  });

  it("weekdays with empty set defaults to [MO]", () => {
    const v = encodeCadence("weekdays", { ...baseSub, weekdays: [] });
    expect(v.rrule).toBe("FREQ=WEEKLY;BYDAY=MO");
  });

  it("everyNWeeks (n=2, We) → FREQ=WEEKLY;INTERVAL=2;BYDAY=WE", () => {
    const v = encodeCadence("everyNWeeks", {
      ...baseSub,
      weekdays: ["WE"],
      intervalWeeks: 2,
    });
    expect(v.rrule).toBe("FREQ=WEEKLY;INTERVAL=2;BYDAY=WE");
  });

  it("everyNWeeks with empty weekdays defaults to MO", () => {
    const v = encodeCadence("everyNWeeks", {
      ...baseSub,
      weekdays: [],
      intervalWeeks: 4,
    });
    expect(v.rrule).toBe("FREQ=WEEKLY;INTERVAL=4;BYDAY=MO");
  });

  it("monthly (day=1) → FREQ=MONTHLY;BYMONTHDAY=1", () => {
    const v = encodeCadence("monthly", { ...baseSub, dayOfMonth: 1 });
    expect(v.rrule).toBe("FREQ=MONTHLY;BYMONTHDAY=1");
  });

  it("everyNMonths (n=3, day=15) → FREQ=MONTHLY;INTERVAL=3;BYMONTHDAY=15", () => {
    const v = encodeCadence("everyNMonths", baseSub);
    expect(v.rrule).toBe("FREQ=MONTHLY;INTERVAL=3;BYMONTHDAY=15");
  });

  it("yearly (Jan 1) → FREQ=YEARLY;BYMONTH=1;BYMONTHDAY=1", () => {
    const v = encodeCadence("yearly", { ...baseSub, yearlyDate: "2026-01-01" });
    expect(v.rrule).toBe("FREQ=YEARLY;BYMONTH=1;BYMONTHDAY=1");
  });

  it("yearly with missing date defaults to Jan 1", () => {
    const v = encodeCadence("yearly", { ...baseSub, yearlyDate: "" });
    expect(v.rrule).toBe("FREQ=YEARLY;BYMONTH=1;BYMONTHDAY=1");
  });

  it("rolling → rollingIntervalDays only", () => {
    const v = encodeCadence("rolling", { ...baseSub, rollingDays: 7 });
    expect(v).toEqual({
      kind: "rolling",
      rrule: null,
      rollingIntervalDays: 7,
      oneShot: false,
    });
  });

  it("oneShot → empty rrule + rolling, oneShot=true", () => {
    const v = encodeCadence("oneShot", baseSub);
    expect(v).toEqual({
      kind: "oneShot",
      rrule: null,
      rollingIntervalDays: null,
      oneShot: true,
    });
  });

  it("clamps intervalWeeks to [1, 52]", () => {
    expect(
      encodeCadence("everyNWeeks", { ...baseSub, intervalWeeks: 0 }).rrule,
    ).toBe("FREQ=WEEKLY;INTERVAL=1;BYDAY=MO,WE,FR");
    expect(
      encodeCadence("everyNWeeks", { ...baseSub, intervalWeeks: 999 }).rrule,
    ).toBe("FREQ=WEEKLY;INTERVAL=52;BYDAY=MO,WE,FR");
  });

  it("clamps dayOfMonth to [1, 31]", () => {
    expect(encodeCadence("monthly", { ...baseSub, dayOfMonth: 99 }).rrule).toBe(
      "FREQ=MONTHLY;BYMONTHDAY=31",
    );
    expect(encodeCadence("monthly", { ...baseSub, dayOfMonth: 0 }).rrule).toBe(
      "FREQ=MONTHLY;BYMONTHDAY=1",
    );
  });

  it("clamps rollingDays to [1, 365]", () => {
    expect(
      encodeCadence("rolling", { ...baseSub, rollingDays: 0 })
        .rollingIntervalDays,
    ).toBe(1);
    expect(
      encodeCadence("rolling", { ...baseSub, rollingDays: 9999 })
        .rollingIntervalDays,
    ).toBe(365);
  });
});
