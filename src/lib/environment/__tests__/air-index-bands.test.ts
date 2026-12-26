import { describe, expect, it } from "vitest";

import { europeanAirBand, usAirBand } from "../air-index-bands";
import { isVeryPoorAir } from "../day-flags";

describe("europeanAirBand", () => {
  it.each([
    [0, "good"],
    [19, "good"],
    [20, "fair"],
    [39, "fair"],
    [40, "moderate"],
    [59, "moderate"],
    [60, "poor"],
    [79, "poor"],
    [80, "very_poor"],
    [100, "very_poor"],
    [101, "extremely_poor"],
  ])("names %i %s", (value, band) => {
    expect(europeanAirBand(value)).toBe(band);
  });

  it("reads very poor or worse exactly where the day's note starts", () => {
    for (let value = 0; value <= 150; value += 1) {
      const band = europeanAirBand(value);
      expect(band === "very_poor" || band === "extremely_poor").toBe(
        isVeryPoorAir(value),
      );
    }
  });
});

describe("usAirBand", () => {
  it.each([
    [0, "good"],
    [50, "good"],
    [51, "moderate"],
    [100, "moderate"],
    [101, "unhealthy_for_sensitive_groups"],
    [150, "unhealthy_for_sensitive_groups"],
    [151, "unhealthy"],
    [200, "unhealthy"],
    [201, "very_unhealthy"],
    [300, "very_unhealthy"],
    [301, "hazardous"],
  ])("names %i %s", (value, band) => {
    expect(usAirBand(value)).toBe(band);
  });
});
