/** The arrow beside a last value: where it stands and how it is spoken. */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { primeLocales } from "@/__tests__/helpers/prime-locales";
import type { TimelineSeries } from "@/lib/day/contract";
import { I18nProvider } from "@/lib/i18n/context";
import { numberPair } from "@/lib/i18n/number-pair";

import { MeanPartsLine } from "../mean-parts-line";
import {
  chronicleMeans,
  meanParts,
  type SeriesValueFormat,
} from "../series-format";
import { SeriesRowLabel } from "../series-row-label";

primeLocales("de");

const format: SeriesValueFormat = {
  number: (_key, value) => String(value),
  unit: () => "",
  pair: (_key, from, to) => numberPair(from, to, 0, String),
};

const line = (key: string, direction?: "up" | "down"): TimelineSeries => ({
  key,
  unit: "x",
  points: [
    { t: "2026-09-01", mean: 1, count: 5 },
    { t: "2026-10-01", mean: 2, count: 5 },
  ],
  ...(direction ? { direction } : {}),
});

const partsOf = (series: TimelineSeries[], month: string) =>
  meanParts(
    chronicleMeans(series, "month", ["2026-10-01", "2026-09-01"]).get(month)!
      .values,
    format,
    (key) => key,
  );

describe("the direction sign", () => {
  it("rides on the latest value only", () => {
    const series = [line("WEIGHT", "down")];
    expect(partsOf(series, "2026-10-01")[0].direction).toBe("down");
    expect(partsOf(series, "2026-09-01")[0].direction).toBeUndefined();
  });

  it("stands beside a folded blood pressure only when both went one way", () => {
    const pressure = (sys?: "up" | "down", dia?: "up" | "down") =>
      partsOf(
        [line("BLOOD_PRESSURE_SYS", sys), line("BLOOD_PRESSURE_DIA", dia)],
        "2026-10-01",
      )[0].direction;
    expect(pressure("down", "down")).toBe("down");
    expect(pressure("down")).toBeUndefined();
    expect(pressure("down", "up")).toBeUndefined();
  });

  it("is spoken in words, and absent without a change", () => {
    const html = (direction?: "up" | "down") =>
      renderToStaticMarkup(
        <I18nProvider initialLocale="de">
          <MeanPartsLine
            parts={[{ key: "WEIGHT", text: "80 kg", direction }]}
            seriesColor={() => "red"}
          />
        </I18nProvider>,
      );
    expect(html("up")).toContain("im gezeigten Zeitraum gestiegen");
    expect(html()).not.toContain("svg");
  });

  it("leaves the value of a chart label where it was", () => {
    const label = (direction?: "up" | "down") =>
      renderToStaticMarkup(
        <svg>
          <SeriesRowLabel
            top={0}
            columnRight={150}
            name="Weight"
            value="80 kg"
            direction={direction}
          />
        </svg>,
      );
    const marked = label("up");
    expect(marked).toContain('data-direction="up"');
    expect(marked.replace(/<svg xmlns.*?<\/svg>/, "")).toBe(label());
  });
});
