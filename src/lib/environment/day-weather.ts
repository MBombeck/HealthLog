/**
 * The day's weather block (`DayWeather`, #2138), resolved for the day view:
 * the stored environment row of that date, in the account's units, with the
 * notable-day flags from `day-flags.ts` worked out here so no client counts
 * them itself.
 *
 * `undefined` when no row is stored for the day: the field is then left off,
 * and the view shows no weather and says nothing about it.
 */
import type { DayResponse } from "@/lib/day/contract";
import { prisma } from "@/lib/db";
import {
  highPollenKinds,
  isHotNight,
  isVeryPoorAir,
} from "@/lib/environment/day-flags";
import { isAirQualityActive } from "@/lib/environment/open-meteo-air-quality";
import {
  applyDisplayTransform,
  getQuantityTransform,
  resolveUnitPreference,
  type QuantityKind,
  type UnitPreference,
} from "@/lib/measurements/display-transform";

type DayWeather = NonNullable<DayResponse["weather"]>;

function inUnit(
  value: number | null,
  kind: QuantityKind,
  preference: UnitPreference,
): number | null {
  if (value === null) return null;
  const transform = getQuantityTransform(kind, preference);
  // The metric branch is the identity and comes back unrounded.
  const scale = 10 ** transform.decimals;
  return Math.round(applyDisplayTransform(value, transform) * scale) / scale;
}

export async function readDayWeather(
  userId: string,
  day: string,
): Promise<DayWeather | undefined> {
  const [user, row] = await Promise.all([
    prisma.user.findUnique({
      where: { id: userId },
      select: { unitPreference: true, environmentAirQualityEnabled: true },
    }),
    prisma.environmentContext.findUnique({
      where: { userId_date: { userId, date: day } },
      select: {
        tempMin: true,
        tempMax: true,
        precipSum: true,
        pressureDelta: true,
        eaqiMax: true,
        aqFetchedAt: true,
        pollenAlderMax: true,
        pollenBirchMax: true,
        pollenGrassMax: true,
        pollenMugwortMax: true,
        pollenOliveMax: true,
        pollenRagweedMax: true,
      },
    }),
  ]);
  if (!user || !row) return undefined;
  const preference = resolveUnitPreference(user.unitPreference);
  // The air part counts only while it is on and once the day was fetched: an
  // unfetched day is not clean air (the same rule as the overview).
  const air =
    isAirQualityActive(user.environmentAirQualityEnabled) &&
    row.aqFetchedAt !== null;
  return {
    temperature: {
      unit: preference === "imperial" ? "fahrenheit" : "celsius",
      min: inUnit(row.tempMin, "airTemperature", preference),
      max: inUnit(row.tempMax, "airTemperature", preference),
    },
    precipitation: {
      unit: preference === "imperial" ? "in" : "mm",
      total: inUnit(row.precipSum, "precipitation", preference),
    },
    pressureSwingHpa:
      row.pressureDelta === null
        ? null
        : Math.round(row.pressureDelta * 10) / 10,
    flags: {
      hotNight: isHotNight(row.tempMin),
      veryPoorAir: air && isVeryPoorAir(row.eaqiMax),
      highPollen: air
        ? highPollenKinds({
            alder: row.pollenAlderMax,
            birch: row.pollenBirchMax,
            grass: row.pollenGrassMax,
            mugwort: row.pollenMugwortMax,
            olive: row.pollenOliveMax,
            ragweed: row.pollenRagweedMax,
          })
        : [],
    },
  };
}
