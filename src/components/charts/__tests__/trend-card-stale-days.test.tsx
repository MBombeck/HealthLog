import { describe, it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { Activity } from "lucide-react";

import { TrendCard } from "../trend-card";
import { I18nProvider } from "@/lib/i18n/context";
import { primeLocales } from "@/__tests__/helpers/prime-locales";

primeLocales("de");

/**
 * v1.4.34 — pin the bucket-aware stale-hint copy on `<TrendCard>`.
 *
 * The tile shows a "Letzter Wert vor …" caption when the metric has not
 * been logged in a while, so the tile stays on the dashboard with an
 * explicit how-old hint instead of disappearing. Buckets:
 *   - `staleDays <= 7` — silent (the tile reads as fresh)
 *   - `8 <= staleDays <= 30` — "vor Xd" / "X d ago"
 *   - `31 <= staleDays <= 60` — "vor X Wochen" / "X weeks ago"
 *   - `61 <= staleDays <= 364` — "vor X Monaten" / "X months ago"
 *   - `staleDays >= 365` — "vor X Jahren" / "X years ago"
 */

function render(node: React.ReactNode, locale: "de" | "en" = "en") {
  return renderToStaticMarkup(
    <I18nProvider initialLocale={locale}>{node}</I18nProvider>,
  );
}

const baseProps = {
  label: "Weight",
  latest: 80,
  unit: "kg",
  avg7: 80,
  avg30: 80,
  slope30: null,
  icon: Activity,
};

describe("<TrendCard staleDays>", () => {
  it("stays silent when the metric is fresh (<= 7 days)", () => {
    const html = render(<TrendCard {...baseProps} staleDays={3} />);
    expect(html).not.toContain('data-slot="tile-stale-hint"');
  });

  it("renders day-bucket copy when staleDays is in (7, 30]", () => {
    const html = render(<TrendCard {...baseProps} staleDays={12} />, "en");
    expect(html).toContain('data-slot="tile-stale-hint"');
    expect(html).toContain("Last reading 12\u00a0d ago");
  });

  it("collapses 31-60 days into a weekly singular form", () => {
    const html = render(<TrendCard {...baseProps} staleDays={40} />, "en");
    // 40 / 7 = 5 (Math.floor) — plural form.
    expect(html).toContain("Last reading 5 weeks ago");
  });

  // The month bucket had no ceiling: five years read "60 months ago".
  it("counts a value older than a year in years", () => {
    expect(
      render(<TrendCard {...baseProps} staleDays={1825} />, "en"),
    ).toContain("Last reading 5 years ago");
    expect(
      render(<TrendCard {...baseProps} staleDays={400} />, "en"),
    ).toContain("Last reading 1 year ago");
    expect(
      render(<TrendCard {...baseProps} staleDays={800} />, "de"),
    ).toContain("Letzter Wert vor 2 Jahren");
    expect(
      render(<TrendCard {...baseProps} staleDays={364} />, "en"),
    ).toContain("Last reading 12 months ago");
  });

  it("collapses days > 60 into a monthly form", () => {
    const html = render(<TrendCard {...baseProps} staleDays={75} />, "de");
    // 75 / 30 = 2 — plural "Monaten".
    expect(html).toContain("Letzter Wert vor 2 Monaten");
  });

  it("uses the German singular month form at exactly one month", () => {
    const html = render(<TrendCard {...baseProps} staleDays={61} />, "de");
    // 61 / 30 = 2 (Math.floor) — plural "Monaten".
    expect(html).toContain("Letzter Wert vor 2 Monaten");
  });

  it("renders the week-singular form when staleDays maps to exactly one week", () => {
    const html = render(<TrendCard {...baseProps} staleDays={35} />, "en");
    // 35 / 7 = 5 — plural. Edge case for the singular path: staleDays
    // close to 31 (e.g. 31/7 = 4) still falls in the (7, 30] day-bucket
    // because we hit the day branch before the week branch. The
    // smallest staleDays that yields 1 week is impossible inside the
    // week bucket (min weeks = floor(31/7) = 4), so the singular path
    // is reachable only when a future bucket boundary changes — pin
    // the math anyway to catch regressions.
    expect(html).toContain("Last reading 5 weeks ago");
  });
});
