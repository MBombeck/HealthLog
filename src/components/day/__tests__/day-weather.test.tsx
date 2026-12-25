/**
 * The day's weather renders the server's values as they come: no row, no
 * section; a null is no value that day, never a zero.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { I18nProvider } from "@/lib/i18n/context";

import { DayWeatherSection } from "../day-weather";

function render(weather: Parameters<typeof DayWeatherSection>[0]["weather"]) {
  return renderToStaticMarkup(
    <I18nProvider initialLocale="en">
      <DayWeatherSection weather={weather} />
    </I18nProvider>,
  );
}

const base = {
  temperature: { unit: "celsius" as const, min: 21.4, max: 30.2 },
  precipitation: { unit: "mm" as const, total: 4.2 },
  pressureSwingHpa: 7.3,
  flags: {
    hotNight: true,
    veryPoorAir: false,
    highPollen: ["birch" as const],
  },
};

describe("DayWeatherSection", () => {
  it("renders no section without a stored row", () => {
    expect(render(undefined)).toBe("");
  });

  it("shows each value and the flags the server decided", () => {
    const html = render(base);
    expect(html).toContain('data-slot="day-weather"');
    expect(html).toContain("21.4 °C");
    expect(html).toContain("30.2 °C");
    expect(html).toContain("4.2 mm");
    expect(html).toContain("7.3 hPa");
    expect(html).toContain("Warm night");
    expect(html).toContain("High pollen: birch");
    expect(html).not.toContain("Very poor air");
  });

  it("reads Fahrenheit and inches as sent", () => {
    const html = render({
      ...base,
      temperature: { unit: "fahrenheit", min: 70.5, max: 86.4 },
      precipitation: { unit: "in", total: 0.17 },
    });
    expect(html).toContain("70.5 °F");
    expect(html).toContain("0.17 in");
  });

  it("leaves out a value the day has none of, and the flag line without flags", () => {
    const html = render({
      ...base,
      precipitation: { unit: "mm", total: null },
      flags: { hotNight: false, veryPoorAir: false, highPollen: [] },
    });
    expect(html).not.toContain('data-weather="precip"');
    expect(html).not.toContain('data-slot="day-weather-flags"');
  });

  it("shows each air index with its word, and only the one the day has", () => {
    const html = render({
      ...base,
      airQuality: {
        european: { value: 42, band: "moderate" },
        us: { value: 110, band: "unhealthy_for_sensitive_groups" },
      },
    });
    expect(html).toContain("42, moderate");
    expect(html).toContain("110, unhealthy for sensitive groups");

    const one = render({
      ...base,
      airQuality: { european: null, us: { value: 0, band: "good" } },
    });
    expect(one).not.toContain('data-weather="air-european"');
    expect(one).toContain("0, good");

    expect(render(base)).not.toContain('data-weather="air-');
  });

  it("says very poor air once: in the index row, or as the note without one", () => {
    const flags = { hotNight: false, veryPoorAir: true, highPollen: [] };
    const us = { value: 132, band: "unhealthy_for_sensitive_groups" as const };
    const row = render({
      ...base,
      flags,
      airQuality: { european: { value: 84, band: "very_poor" }, us },
    });
    expect(row).toContain("84, very poor");
    expect(row).not.toContain("Very poor air");

    for (const airQuality of [undefined, { european: null, us }]) {
      expect(render({ ...base, flags, airQuality })).toContain("Very poor air");
    }
  });

  it("renders nothing when the row holds no value and no flag", () => {
    expect(
      render({
        temperature: { unit: "celsius", min: null, max: null },
        precipitation: { unit: "mm", total: null },
        pressureSwingHpa: null,
        flags: { hotNight: false, veryPoorAir: false, highPollen: [] },
      }),
    ).toBe("");
  });
});
