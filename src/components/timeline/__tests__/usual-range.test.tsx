/** The usual range behind the held line: inside its row, and in words. */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { primeLocales } from "@/__tests__/helpers/prime-locales";
import { I18nProvider } from "@/lib/i18n/context";
import { numberPair } from "@/lib/i18n/number-pair";

import type { SeriesValueFormat } from "../series-format";
import { createScale } from "../timeline-geometry";
import { usualBand, usualSpan, useUsualRangeText } from "../usual-range";

const { recordName } = vi.hoisted(() => ({
  recordName: { current: null as string | null },
}));
vi.mock("@/hooks/use-record-capabilities", () => ({
  useActiveRecordName: () => recordName.current,
}));

primeLocales("de");

const row = { top: 100, height: 40, lo: 80, hi: 90 };

describe("usualBand", () => {
  it("lies on the line's own scale", () => {
    expect(usualBand(row, { lo: 82.5, hi: 87.5 })).toEqual({
      y: 110,
      height: 20,
    });
  });

  it("is cut off at the row instead of moving the scale", () => {
    expect(usualBand(row, { lo: 70, hi: 85 })).toEqual({ y: 120, height: 20 });
    expect(usualBand(row, { lo: 0, hi: 500 })).toEqual({ y: 100, height: 40 });
  });

  it("is left out where the row shows none of it", () => {
    expect(usualBand(row, { lo: 95, hi: 99 })).toBeNull();
    expect(usualBand(row, { lo: 60, hi: 70 })).toBeNull();
  });
});

describe("usualSpan", () => {
  // A hundred days, ten pixels each.
  const scale = createScale(
    { from: "2026-01-01", to: "2026-04-10" },
    100,
    1100,
  );

  it("covers the thirty days before the point's day and no other", () => {
    expect(usualSpan(scale, "2026-03-01")).toEqual({ x: 390, width: 300 });
  });

  it("stops at the chart's edge, and is none where no day is shown", () => {
    expect(usualSpan(scale, "2026-01-11")).toEqual({ x: 100, width: 100 });
    expect(usualSpan(scale, "2026-01-01")).toBeNull();
  });
});

describe("useUsualRangeText", () => {
  const format: SeriesValueFormat = {
    number: (_key, value) => String(value),
    unit: () => "kg",
    pair: (_key, from, to, unit) =>
      numberPair(from, to, 1, (v, d) => v.toFixed(d), unit ?? ""),
  };
  function Line({ held, today }: { held: boolean; today: string }) {
    const range = held
      ? { key: "WEIGHT", day: "2026-11-30", lo: 78, hi: 82.5 }
      : null;
    return <p>{useUsualRangeText(range, "kg", format, today)}</p>;
  }
  const read = (held: boolean, today = "2026-11-30") =>
    renderToStaticMarkup(
      <I18nProvider initialLocale="de">
        <Line held={held} today={today} />
      </I18nProvider>,
    );

  it("says both ends with the same decimals, and never grades", () => {
    expect(read(true)).toBe(
      "<p>Dein üblicher Bereich: 78.0 bis 82.5\u00a0kg</p>",
    );
  });

  it("does not say 'your' in another person's record", () => {
    recordName.current = "Kid";
    try {
      expect(read(true)).toBe("<p>Üblich 78.0 bis 82.5\u00a0kg</p>");
      expect(read(true, "2026-12-01")).toBe(
        "<p>Damals üblicher Bereich: 78.0 bis 82.5\u00a0kg</p>",
      );
    } finally {
      recordName.current = null;
    }
  });

  it("says it was then where the point is not today's", () => {
    expect(read(true, "2026-12-01")).toBe(
      "<p>Dein üblicher Bereich damals: 78.0 bis 82.5\u00a0kg</p>",
    );
  });

  it("says nothing without a range", () => {
    expect(read(false)).toBe("<p></p>");
  });
});
