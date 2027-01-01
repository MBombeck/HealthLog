import { beforeEach, describe, expect, it, vi } from "vitest";

import { makeFormatters, type TimeFormatPreference } from "@/lib/format-locale";
import { locales, type Locale } from "@/lib/i18n/config";
import { getServerTranslator } from "@/lib/i18n/server-translator";
import { alreadyRecordedAt } from "@/lib/medications/already-recorded";

const TAKEN = "2026-06-05T18:02:00.000Z";
/** Half an hour later: the same day in Berlin and in Auckland. */
const NOW = new Date("2026-06-05T18:30:00.000Z");

// The short date leaves the year out only in the current one.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  return () => vi.useRealTimers();
});

function say(
  opts: {
    locale?: Locale;
    zone?: string;
    clock?: TimeFormatPreference;
    now?: Date;
    takenAt?: string | null;
    form?: string;
  } = {},
) {
  const { locale = "en", zone = "Europe/Berlin", clock = "H24" } = opts;
  const fmt = makeFormatters(locale, zone, clock, "AUTO");
  return alreadyRecordedAt({
    t: getServerTranslator(locale).t,
    deliveryForm: opts.form,
    name: "Ramipril",
    takenAt: opts.takenAt === undefined ? TAKEN : opts.takenAt,
    now: opts.now ?? NOW,
    formatTime: fmt.time,
    formatDay: fmt.dateShortSmart,
  });
}

describe("what a dose that is already recorded says", () => {
  it("names the time of the recorded take", () => {
    expect(say()).toBe("Ramipril is already recorded as taken, 20:02");
    expect(say({ locale: "de" })).toBe(
      "Ramipril ist schon als genommen erfasst, 20:02",
    );
  });

  it("follows the 12 and 24 hour setting", () => {
    expect(say({ clock: "H12" })).toMatch(/taken, 08:02\sPM$/);
    expect(say({ clock: "H24" })).toMatch(/taken, 20:02$/);
  });

  it("reads the time and the day in the person's zone", () => {
    // 06:02 on 6 June in Auckland, where the reader's day is the same one.
    expect(say({ zone: "Pacific/Auckland" })).toBe(
      "Ramipril is already recorded as taken, 06:02",
    );
    // An hour before midnight in Berlin it is still today, after it not.
    const late = "2026-06-05T21:50:00.000Z";
    const now = new Date("2026-06-05T22:10:00.000Z");
    expect(say({ takenAt: late, now })).toContain("taken, 06/05, 23:50");
    expect(say({ takenAt: late, now, zone: "UTC" })).toContain("taken, 21:50");
  });

  it("adds the day when the take was on another one", () => {
    const now = new Date("2026-06-06T05:00:00.000Z");
    expect(say({ now })).toBe(
      "Ramipril is already recorded as taken, 06/05, 20:02",
    );
    expect(say({ now, locale: "de" })).toBe(
      "Ramipril ist schon als genommen erfasst, 20:02 am 05.06.",
    );
  });

  it("says applied for a cream", () => {
    expect(say({ form: "TOPICAL" })).toBe(
      "Ramipril is already recorded as applied, 20:02",
    );
  });

  it("names no time the answer does not carry", () => {
    expect(say({ takenAt: null })).toBeNull();
    expect(say({ takenAt: "not a time" })).toBeNull();
  });

  it.each(locales)("fills every part in %s", (locale) => {
    const today = say({ locale });
    const other = say({ locale, now: new Date("2026-06-07T12:00:00.000Z") });
    const applied = say({ locale, form: "TOPICAL" });
    expect(applied).not.toBe(today);
    for (const text of [today, other, applied]) {
      expect(text).toContain("Ramipril");
      expect(text).toContain("20:02");
      expect(text).not.toMatch(/[{}]/);
    }
    expect(other).not.toBe(today);
  });
});
