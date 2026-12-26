/**
 * The environment section of a day for the day view: the movement block and
 * the day's stored weather (`DayWeather`, #2138), from one account read.
 *
 * The weather is the stored environment row of that date in the account's
 * units, with the notable-day flags decided here so no client counts them.
 * The warm night is the verdict the overview and the Coach give
 * (`isHotNightOn`). No row stored for the day: no `weather`, and the view
 * shows no weather and says nothing about it.
 */
import { readDayMovement } from "@/lib/dawarich/movement";
import type { DayResponse } from "@/lib/day/contract";
import { prisma } from "@/lib/db";
import { europeanAirBand, usAirBand } from "@/lib/environment/air-index-bands";
import { highPollenKinds, isVeryPoorAir } from "@/lib/environment/day-flags";
import { isHotNightOn } from "@/lib/environment/hot-nights";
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

export interface DayEnvironment {
  movement: DayResponse["movement"] | undefined;
  weather: DayWeather | undefined;
}

export async function readDayEnvironment(
  userId: string,
  day: string,
): Promise<DayEnvironment> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      dawarichUrlEncrypted: true,
      unitPreference: true,
      environmentAirQualityEnabled: true,
    },
  });
  if (!user) return { movement: undefined, weather: undefined };
  const [movement, row] = await Promise.all([
    readDayMovement(userId, day, user),
    prisma.environmentContext.findUnique({
      where: { userId_date: { userId, date: day } },
      select: {
        tempMin: true,
        tempMax: true,
        precipSum: true,
        pressureDelta: true,
        eaqiMax: true,
        usaqiMax: true,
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
  if (!row) return { movement, weather: undefined };
  // The verdict the overview and the Coach give, read only for a stored day.
  const hotNight = await isHotNightOn(userId, day, row.tempMin);

  const preference = resolveUnitPreference(user.unitPreference);
  // The air part counts only while it is on and once the day was fetched: an
  // unfetched day is not clean air (the same rule as the overview).
  const air =
    isAirQualityActive(user.environmentAirQualityEnabled) &&
    row.aqFetchedAt !== null;
  const weather: DayWeather = {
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
    ...(air && {
      airQuality: {
        european:
          row.eaqiMax === null
            ? null
            : { value: row.eaqiMax, band: europeanAirBand(row.eaqiMax) },
        us:
          row.usaqiMax === null
            ? null
            : { value: row.usaqiMax, band: usAirBand(row.usaqiMax) },
      },
    }),
    flags: {
      hotNight,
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
  return { movement, weather };
}
