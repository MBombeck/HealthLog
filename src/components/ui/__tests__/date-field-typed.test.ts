import { describe, expect, it } from "vitest";

import { formatDate } from "@/lib/date-format";
import { DATE_FORMAT_PREFERENCES } from "@/lib/format-locale";
import { locales } from "@/lib/i18n/config";
import { parseTypedDate } from "../date-field";

// A fixed clock, so the two-digit-year window is the same on every run.
const NOW = new Date(2026, 11, 1, 12, 0, 0);

describe("parseTypedDate — digits without separators", () => {
  it.each([
    ["DMY", "30112026", "2026-11-30"],
    ["MDY", "11302026", "2026-11-30"],
    ["YMD", "20261130", "2026-11-30"],
    ["DMY", "301126", "2026-11-30"],
    ["MDY", "113026", "2026-11-30"],
    ["YMD", "261130", "2026-11-30"],
    ["DMY", "01022026", "2026-02-01"],
    ["MDY", "01022026", "2026-01-02"],
    ["DMY_SLASH", "01022026", "2026-02-01"],
    ["DMY_SLASH", "4/10/2026", "2026-10-04"],
  ] as const)("%s reads %s as %s", (order, typed, iso) => {
    expect(parseTypedDate(typed, order, "en", NOW)).toBe(iso);
  });

  it.each(locales)("reads back what it prints in %s", (locale) => {
    for (const pref of DATE_FORMAT_PREFERENCES) {
      const shown = formatDate("2026-11-05", pref, locale);
      const label = `${pref} ${shown}`;
      expect(parseTypedDate(shown, pref, locale, NOW), label).toBe(
        "2026-11-05",
      );
      const digits = shown.replace(/\D/g, "");
      expect(parseTypedDate(digits, pref, locale, NOW), label).toBe(
        "2026-11-05",
      );
    }
  });

  it("puts the year first in Korean and Chinese", () => {
    for (const locale of ["ko", "zh-CN"] as const) {
      for (const typed of ["2026/11/30", "2026. 11. 30.", "26/11/30"]) {
        expect(parseTypedDate(typed, "AUTO", locale, NOW), typed).toBe(
          "2026-11-30",
        );
      }
      expect(parseTypedDate("20101105", "AUTO", locale, NOW)).toBe(
        "2010-11-05",
      );
    }
  });

  it.each([
    ["DMY", "31022026", "no 31 February"],
    ["DMY", "29022027", "2027 is no leap year"],
    ["DMY", "00012026", "day zero"],
    ["DMY", "01132026", "month 13"],
    ["MDY", "30112026", "month 30 in month-first order"],
    ["YMD", "30112026", "year 3011, month 20"],
    ["DMY", "3011202", "seven digits"],
    ["DMY", "3011", "four digits"],
    ["DMY", "301120261", "nine digits"],
    ["DMY", "3011a026", "a letter"],
    ["DMY", "30 11 2026", "spaces are not separators"],
  ] as const)("%s rejects %s (%s)", (order, typed, reason) => {
    expect(parseTypedDate(typed, order, "en", NOW), reason).toBeNull();
  });

  it("accepts a leap day", () => {
    expect(parseTypedDate("29022028", "DMY", "de", NOW)).toBe("2028-02-29");
  });
});

describe("parseTypedDate — two-digit years", () => {
  it("puts a year at most 20 ahead in this century, the rest in the last", () => {
    expect(parseTypedDate("010146", "DMY", "de", NOW)).toBe("2046-01-01");
    expect(parseTypedDate("010147", "DMY", "de", NOW)).toBe("1947-01-01");
    expect(parseTypedDate("150385", "DMY", "de", NOW)).toBe("1985-03-15");
    expect(parseTypedDate("010100", "DMY", "de", NOW)).toBe("2000-01-01");
  });

  it("applies the same window to a separated short year", () => {
    expect(parseTypedDate("15.3.85", "DMY", "de", NOW)).toBe("1985-03-15");
    expect(parseTypedDate("1/2/30", "MDY", "en", NOW)).toBe("2030-01-02");
  });

  it("moves with the clock", () => {
    const later = new Date(2090, 0, 1);
    expect(parseTypedDate("010110", "DMY", "de", later)).toBe("2110-01-01");
    expect(parseTypedDate("010111", "DMY", "de", later)).toBe("2011-01-01");
  });
});

describe("parseTypedDate — what already worked", () => {
  it("keeps separated and ISO input", () => {
    expect(parseTypedDate("30.11.2026", "DMY", "de", NOW)).toBe("2026-11-30");
    expect(parseTypedDate("11/30/2026", "MDY", "en", NOW)).toBe("2026-11-30");
    expect(parseTypedDate("2026-11-30", "DMY", "de", NOW)).toBe("2026-11-30");
  });
});

describe("parseTypedDate — every separator", () => {
  it.each([
    ["DMY", "de", "15.03.1996"],
    ["DMY", "de", "15/03/1996"],
    ["DMY", "de", "15-03-1996"],
    ["DMY", "de", "15.3.1996"],
    ["MDY", "en", "03.15.1996"],
    ["MDY", "en", "03/15/1996"],
    ["MDY", "en", "3/15/1996"],
    ["MDY", "en", "03-15-1996"],
    ["YMD", "en", "1996.03.15"],
    ["YMD", "en", "1996/03/15"],
    ["YMD", "en", "1996-03-15"],
    ["YMD", "en", "1996/3/15"],
  ] as const)("%s reads %s", (order, locale, typed) => {
    expect(parseTypedDate(typed, order, locale, NOW)).toBe("1996-03-15");
  });

  it("rejects a separator that is not one of the three", () => {
    expect(parseTypedDate("15,03,1996", "DMY", "de", NOW)).toBeNull();
  });
});
