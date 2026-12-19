/**
 * The environment section of a day for the day view: the movement block and
 * the day's stored weather (`DayWeather`, #2138), from one account read.
 *
 * The weather is the stored environment row of that date in the account's
 * units, with the notable-day flags decided here so no client counts them.
 * The warm night is the same verdict the overview and the Coach give
 * (`hotNightDates` over `storedNightOf`), judged against the stored nights of
 * the year before the day. No row stored for the day: no `weather`, and the
 * view shows no weather and says nothing about it.
 */
import { readDayMovement } from "@/lib/dawarich/movement";
import type { DayResponse } from "@/lib/day/contract";
import { prisma } from "@/lib/db";
import {
  hotNightDates,
  highPollenKinds,
  isVeryPoorAir,
} from "@/lib/environment/day-flags";
import { storedNightOf } from "@/lib/environment/hot-nights";
import { isAirQualityActive } from "@/lib/environment/open-meteo-air-quality";
import {
  applyDisplayTransform,
  getQuantityTransform,
  resolveUnitPreference,
  type QuantityKind,
  type UnitPreference,
} from "@/lib/measurements/display-transform";
import { shiftDateKey } from "@/lib/tz/format";

type DayWeather = NonNullable<DayResponse["weather"]>;

/**
 * Stored days before the day its warm-night verdict reads: a year holds the
 * 30 comparable nights at any place the person returns to.
 */
const HOT_NIGHT_LOOKBACK_DAYS = 365;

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
  const [movement, rows] = await Promise.all([
    readDayMovement(userId, day, user),
    // The day's row and the nights its warm-night verdict compares with, in
    // one bounded read.
    prisma.environmentContext.findMany({
      where: {
        userId,
        date: { gte: shiftDateKey(day, -HOT_NIGHT_LOOKBACK_DAYS), lte: day },
      },
      orderBy: { date: "asc" },
      select: {
        date: true,
        locationEncrypted: true,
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
  const row = rows.at(-1);
  if (!row || row.date !== day) return { movement, weather: undefined };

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
    flags: {
      hotNight: hotNightDates(rows.map(storedNightOf)).has(day),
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
