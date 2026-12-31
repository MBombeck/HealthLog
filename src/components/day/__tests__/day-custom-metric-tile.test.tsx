import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

import type { DayResponse } from "@/lib/day/contract";
import { I18nProvider } from "@/lib/i18n/context";

import messages from "../../../../messages/de.json";
import { DayValues } from "../day-sections";

const { opens } = vi.hoisted(() => ({ opens: { value: true } }));
vi.mock("@/hooks/use-open-href", () => ({
  useOpenHref: () => (href: string | null | undefined) =>
    opens.value ? (href ?? null) : null,
}));

const GRIP = {
  metricId: "cm1",
  name: "Griffkraft",
  unit: "kg",
  decimals: 1,
  value: 41.5,
  count: 2,
  band: null,
};

function render(metrics: NonNullable<DayResponse["customMetrics"]>) {
  return renderToStaticMarkup(
    <I18nProvider initialLocale="de" initialMessages={messages}>
      <DayValues day={{ values: [], customMetrics: metrics }} focusTypes={[]} />
    </I18nProvider>,
  );
}

describe("an own metric among the day's values", () => {
  it("shows on a day without any other reading, in its own unit", () => {
    const html = render([GRIP]);
    expect(html).toContain("Griffkraft");
    expect(html).toContain("41,5");
    expect(html).toContain("Schnitt aus 2 Messungen");
    expect(html).toContain('href="/custom-metrics/cm1"');
    expect(render([{ ...GRIP, count: 1 }])).not.toContain("Messung");
  });

  it("draws the usual-range line once there is a range", () => {
    expect(render([GRIP])).not.toContain('data-slot="day-number-line"');
    const html = render([{ ...GRIP, band: { lo: 39.25, hi: 44, n: 12 } }]);
    expect(html).toContain('data-slot="day-number-line"');
    expect(html).toContain("39,3");
  });

  it("is plain text where the metric's page is not open to the reader", () => {
    opens.value = false;
    expect(render([GRIP])).not.toContain("href=");
    opens.value = true;
  });

  it("counts towards the first eight, and in the number of all values", () => {
    const own = (n: number) =>
      Array.from({ length: n }, (_, i) => ({ ...GRIP, metricId: `cm${i}` }));
    const tiles = (html: string) =>
      html.match(/data-slot="day-custom-metric"/g)?.length;
    expect(tiles(render(own(8)))).toBe(8);
    expect(render(own(8))).not.toContain('data-slot="day-values-all"');
    expect(tiles(render(own(11)))).toBe(8);
    expect(render(own(11))).toContain("Alle 11 Werte");
  });

  it("leaves the group out when there is nothing", () => {
    expect(render([])).toBe("");
  });
});
