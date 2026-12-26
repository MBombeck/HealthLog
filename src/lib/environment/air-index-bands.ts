/**
 * The word that goes with an air-quality index value (#2138). The only place
 * the bands of the two indices are written down; clients read the band the
 * server names. Leaf module, safe on the client.
 *
 * European index: the EEA's six levels (airindex.eea.europa.eu) on the 0 to
 * 100 scale Open-Meteo gives them, 20 points each and above 100 for the last
 * (open-meteo.com/en/docs/air-quality-api). A value on a boundary opens the
 * next band, like the "very poor air" note, whose mark is the same constant.
 *
 * US index: the US EPA's categories 0-50, 51-100, 101-150, 151-200, 201-300
 * and 301 up (airnow.gov/aqi/aqi-basics). A value on a boundary closes its
 * band.
 *
 * Both arrive as whole numbers.
 */
import { VERY_POOR_AIR_EAQI } from "./day-flags";

export const EUROPEAN_AIR_BANDS = [
  "good",
  "fair",
  "moderate",
  "poor",
  "very_poor",
  "extremely_poor",
] as const;
export type EuropeanAirBand = (typeof EUROPEAN_AIR_BANDS)[number];

export const US_AIR_BANDS = [
  "good",
  "moderate",
  "unhealthy_for_sensitive_groups",
  "unhealthy",
  "very_unhealthy",
  "hazardous",
] as const;
export type UsAirBand = (typeof US_AIR_BANDS)[number];

export function europeanAirBand(value: number): EuropeanAirBand {
  if (value < 20) return "good";
  if (value < 40) return "fair";
  if (value < 60) return "moderate";
  if (value < VERY_POOR_AIR_EAQI) return "poor";
  return value <= 100 ? "very_poor" : "extremely_poor";
}

export function usAirBand(value: number): UsAirBand {
  if (value <= 50) return "good";
  if (value <= 100) return "moderate";
  if (value <= 150) return "unhealthy_for_sensitive_groups";
  if (value <= 200) return "unhealthy";
  return value <= 300 ? "very_unhealthy" : "hazardous";
}
