import { describe, expect, it } from "vitest";

import { locales } from "../config";
import {
  ISO_WEEKDAYS,
  dayPickerWeekStart,
  isoWeekdayOf,
  weekdayName,
  weekdayOrder,
  weekStartFor,
  weekStartForTags,
} from "../weekdays";
import { makeFormatters } from "@/lib/format-locale";
import {
  formatDateWithWeekday,
  formatDateWithWeekdaySmart,
} from "@/lib/date-format";

describe("weekdayName", () => {
  it("names ISO weekdays in the UI language", () => {
    expect(ISO_WEEKDAYS.map((d) => weekdayName("en", d, "short"))).toEqual([
      "Mon",
      "Tue",
      "Wed",
      "Thu",
      "Fri",
      "Sat",
      "Sun",
    ]);
    // Standalone form: no abbreviation dot outside a date.
    expect(weekdayName("de", 3, "short")).toBe("Mi");
    expect(weekdayName("en", 7, "long")).toBe("Sunday");
  });

  it("gives seven distinct short names in every locale", () => {
    for (const locale of locales) {
      const names = ISO_WEEKDAYS.map((d) => weekdayName(locale, d, "short"));
      expect(new Set(names).size).toBe(7);
    }
  });

  it("maps getDay() values to ISO weekdays", () => {
    expect(isoWeekdayOf(0)).toBe(7);
    expect(isoWeekdayOf(1)).toBe(1);
    expect(isoWeekdayOf(6)).toBe(6);
  });
});

describe("first day of the week", () => {
  it("follows a region, never a bare language", () => {
    expect(weekStartFor("en-US")).toBe(7);
    expect(weekStartFor("en-GB")).toBe(1);
    expect(weekStartFor("en")).toBe(1);
    expect(weekStartFor("de")).toBe(1);
    expect(weekStartFor("de-DE")).toBe(1);
    expect(weekStartFor("ar-EG")).toBe(6);
    expect(weekStartFor(undefined)).toBe(1);
    expect(weekStartFor("not a tag")).toBe(1);
  });

  it("takes the first browser language that names a region", () => {
    expect(weekStartForTags(["en", "en-US"])).toBe(7);
    expect(weekStartForTags(["en-GB", "en-US"])).toBe(1);
    expect(weekStartForTags(["en", "de"])).toBe(1);
    expect(weekStartForTags([])).toBe(1);
  });

  it("falls back to the same table where the engine has no week data", () => {
    const proto = Intl.Locale.prototype as unknown as Record<string, unknown>;
    const saved = Object.getOwnPropertyDescriptors(proto);
    try {
      for (const key of ["getWeekInfo", "weekInfo"]) {
        Object.defineProperty(proto, key, {
          configurable: true,
          get: () => undefined,
        });
      }
      expect(weekStartFor("en-US")).toBe(7);
      expect(weekStartFor("en-GB")).toBe(1);
      expect(weekStartFor("ar-EG")).toBe(6);
    } finally {
      for (const key of ["getWeekInfo", "weekInfo"]) {
        if (saved[key]) Object.defineProperty(proto, key, saved[key]);
        else delete proto[key];
      }
    }
  });

  it("keeps the fallback table in line with the runtime's CLDR data", () => {
    const proto = Intl.Locale.prototype as unknown as Record<string, unknown>;
    const letters = [..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"];
    const regions = letters.flatMap((a) => letters.map((b) => a + b));
    const live = new Map<string, number>();
    for (const region of regions) {
      const l = new Intl.Locale(`und-${region}`) as Intl.Locale & {
        getWeekInfo?: () => { firstDay: number };
      };
      const day = l.getWeekInfo?.().firstDay;
      if (day === 6 || day === 7) live.set(region, day);
    }
    if (live.size === 0) return; // engine without week data
    const saved = Object.getOwnPropertyDescriptors(proto);
    try {
      for (const key of ["getWeekInfo", "weekInfo"]) {
        Object.defineProperty(proto, key, {
          configurable: true,
          get: () => undefined,
        });
      }
      // Withdrawn region codes (BU, YD, …) carry CLDR week data too; only
      // current ones are in the table.
      const current = [...live].filter(
        ([region]) =>
          new Intl.DisplayNames("en", { type: "region" }).of(region) !== region,
      );
      expect(current.length).toBeGreaterThan(40);
      for (const [region, day] of current) {
        expect(weekStartFor(`en-${region}`), region).toBe(day);
      }
    } finally {
      for (const key of ["getWeekInfo", "weekInfo"]) {
        if (saved[key]) Object.defineProperty(proto, key, saved[key]);
        else delete proto[key];
      }
    }
  });

  it("orders the week from its first day", () => {
    expect(weekdayOrder(1)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(weekdayOrder(7)).toEqual([7, 1, 2, 3, 4, 5, 6]);
  });

  it("hands react-day-picker the same day", () => {
    expect(dayPickerWeekStart(7)).toBe(0);
    expect(dayPickerWeekStart(1)).toBe(1);
  });
});

describe("weekday in a date with a pinned date order", () => {
  // Wednesday 2 December 2026, 14:21 in Berlin.
  const instant = new Date("2026-12-02T13:21:00.000Z");

  it("spells the weekday in the UI language, keeps the pinned order", () => {
    const enDmy = makeFormatters("en", "Europe/Berlin", "AUTO", "DMY");
    expect(enDmy.dateWithWeekday(instant)).toBe("Wed, 02.12.");
    const deMdy = makeFormatters("de", "Europe/Berlin", "AUTO", "MDY");
    expect(deMdy.dateWithWeekday(instant)).toBe("Mi., 12/02");
  });

  it("leaves the unpinned rendering as it was", () => {
    const en = makeFormatters("en", "Europe/Berlin", "AUTO", "AUTO");
    expect(en.dateWithWeekday(instant)).toBe("Wed, 12/02");
    const de = makeFormatters("de", "Europe/Berlin", "AUTO", "AUTO");
    expect(de.dateWithWeekday(instant)).toBe("Mi., 02.12.");
  });

  it("does the same for calendar-date keys", () => {
    expect(formatDateWithWeekday("2026-12-02", "DMY", "en")).toBe(
      "Wed, 02.12.",
    );
    expect(formatDateWithWeekdaySmart("2025-12-02", "DMY", "en")).toBe(
      "Tue, 02.12.2025",
    );
  });
});
