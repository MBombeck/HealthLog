import { describe, expect, it } from "vitest";

import { locales } from "../config";
import { resolveIntlLocale } from "@/lib/format-locale";
import {
  ISO_WEEKDAYS,
  dayPickerWeekStart,
  isoWeekdayOf,
  weekdayName,
  weekdayOrder,
  weekStartFor,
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
  it("matches the runtime's CLDR week data for every locale", () => {
    for (const locale of locales) {
      const intl = new Intl.Locale(resolveIntlLocale(locale)) as Intl.Locale & {
        getWeekInfo?: () => { firstDay: number };
        weekInfo?: { firstDay: number };
      };
      const info = intl.getWeekInfo?.() ?? intl.weekInfo;
      if (!info) continue;
      expect(weekStartFor(locale), locale).toBe(info.firstDay);
    }
  });

  it("orders the week from its first day", () => {
    expect(weekdayOrder(1)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(weekdayOrder(7)).toEqual([7, 1, 2, 3, 4, 5, 6]);
  });

  it("hands react-day-picker the same day", () => {
    expect(dayPickerWeekStart("en")).toBe(0);
    expect(dayPickerWeekStart("de")).toBe(1);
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
