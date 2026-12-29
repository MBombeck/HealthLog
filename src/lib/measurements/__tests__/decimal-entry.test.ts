import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { locales } from "@/lib/i18n/config";
import {
  formatDecimalEntry,
  parseDecimalEntry,
  readOptionalDecimal,
} from "@/lib/measurements/entry-units";

describe("parseDecimalEntry", () => {
  it.each(locales)("reads either decimal mark in %s", (locale) => {
    expect(parseDecimalEntry("7,5", locale)).toBe(7.5);
    expect(parseDecimalEntry(" 7.5 ", locale)).toBe(7.5);
    expect(parseDecimalEntry("0,125", locale)).toBe(0.125);
    expect(parseDecimalEntry("0.034", locale)).toBe(0.034);
    expect(parseDecimalEntry(".5", locale)).toBe(0.5);
    expect(parseDecimalEntry("5,", locale)).toBe(5);
    expect(parseDecimalEntry("-1,5", locale)).toBe(-1.5);
    expect(parseDecimalEntry("72", locale)).toBe(72);
  });

  it("refuses a lone group instead of reading a thousandth of it", () => {
    expect(parseDecimalEntry("250.000", "de")).toBeNull();
    expect(parseDecimalEntry("10,000", "en")).toBeNull();
  });

  it("reads the reader's own three decimals", () => {
    expect(parseDecimalEntry("1,234", "de")).toBe(1.234);
    expect(parseDecimalEntry("1.234", "en")).toBe(1.234);
  });

  it("reads a grouping that cannot be anything else", () => {
    expect(parseDecimalEntry("1.234,5", "de")).toBe(1234.5);
    expect(parseDecimalEntry("1,234.5", "en")).toBe(1234.5);
    expect(parseDecimalEntry("250 000", "fr")).toBe(250_000);
    expect(parseDecimalEntry("1 234,5", "fr")).toBe(1234.5);
  });

  it("reads a group in a field that counts whole things", () => {
    for (const locale of ["de", "en"] as const) {
      expect(parseDecimalEntry("10.000", locale, { whole: true })).toBe(10_000);
      expect(parseDecimalEntry("10,000", locale, { whole: true })).toBe(10_000);
      // A leading zero groups nothing, here as little as elsewhere.
      expect(parseDecimalEntry("0.450", locale, { whole: true })).toBe(0.45);
    }
  });

  it.each(["", "  ", "5 mg", "38,5abc", "1 2", "abc", "1.2.3"])(
    "answers null for %j",
    (raw) => {
      expect(parseDecimalEntry(raw, "de")).toBeNull();
    },
  );
});

describe("readOptionalDecimal", () => {
  it("tells an empty field from one that is not a number", () => {
    expect(readOptionalDecimal(" ", "de")).toBeNull();
    expect(readOptionalDecimal("5 mg", "de")).toBeUndefined();
    expect(readOptionalDecimal("5", "de")).toBe(5);
  });
});

describe("formatDecimalEntry", () => {
  it.each(locales)(
    "opens a field on text %s reads back unchanged",
    (locale) => {
      for (const value of [
        0, 5, 1.234, 82.5, 0.004, 1234, 250_000, 1234.567, -0.5, 1e-7,
        100.90191999999999,
      ]) {
        const text = formatDecimalEntry(value, locale);
        expect(parseDecimalEntry(text, locale)).toBe(value);
      }
    },
  );

  it("writes the reader's decimal mark", () => {
    expect(formatDecimalEntry(82.5, "de")).toBe("82,5");
    expect(formatDecimalEntry(82.5, "en")).toBe("82.5");
  });
});

describe("one reader for typed numbers", () => {
  function sources(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) {
        return name === "__tests__" ? [] : sources(path);
      }
      return /\.tsx?$/.test(name) ? [path] : [];
    });
  }

  it("no component turns a decimal comma into a point on its own", () => {
    const files = sources(join(process.cwd(), "src/components"));
    expect(files.length).toBeGreaterThan(500);
    const own = files.filter((file) =>
      /replace\(\s*(?:","|\/,\/g?)\s*,\s*"\."\s*\)/.test(
        readFileSync(file, "utf8"),
      ),
    );
    expect(own).toEqual([]);
  });
});
