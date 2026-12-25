"use client";

import type { DayResponse } from "@/lib/day/contract";
import { useFormatters, useTranslations } from "@/lib/i18n/context";

import { DAY_SECTION_LABEL } from "./day-sections";

type DayWeather = NonNullable<DayResponse["weather"]>;

const POLLEN_LABEL_KEY: Readonly<
  Record<DayWeather["flags"]["highPollen"][number], string>
> = {
  alder: "environment.pollen.alder",
  birch: "environment.pollen.birch",
  grass: "environment.pollen.grass",
  mugwort: "environment.pollen.mugwort",
  olive: "environment.pollen.olive",
  ragweed: "environment.pollen.ragweed",
};

type AirQuality = NonNullable<DayWeather["airQuality"]>;

const EUROPEAN_BAND_KEY: Readonly<
  Record<NonNullable<AirQuality["european"]>["band"], string>
> = {
  good: "day.weather.europeanBand.good",
  fair: "day.weather.europeanBand.fair",
  moderate: "day.weather.europeanBand.moderate",
  poor: "day.weather.europeanBand.poor",
  very_poor: "day.weather.europeanBand.veryPoor",
  extremely_poor: "day.weather.europeanBand.extremelyPoor",
};

const US_BAND_KEY: Readonly<
  Record<NonNullable<AirQuality["us"]>["band"], string>
> = {
  good: "day.weather.usBand.good",
  moderate: "day.weather.usBand.moderate",
  unhealthy_for_sensitive_groups: "day.weather.usBand.unhealthySensitive",
  unhealthy: "day.weather.usBand.unhealthy",
  very_unhealthy: "day.weather.usBand.veryUnhealthy",
  hazardous: "day.weather.usBand.hazardous",
};

/**
 * The day's stored weather (#2138), as the server resolved it: values in the
 * account's units, the notable-day flags already decided. Same anatomy as
 * "On the move". No row, no section; a field the day has no value for is
 * left out, never shown as zero.
 */
export function DayWeatherSection({
  weather,
}: {
  weather: DayWeather | undefined;
}) {
  const { t } = useTranslations();
  const fmt = useFormatters();
  if (!weather) return null;
  const degrees = (value: number) =>
    t(
      weather.temperature.unit === "fahrenheit"
        ? "day.weather.fahrenheit"
        : "day.weather.celsius",
      { value: fmt.number(value, 1) },
    );

  const rows: Array<{ key: string; label: string; value: string }> = [];
  if (weather.temperature.min !== null) {
    rows.push({
      key: "low",
      label: t("environment.fields.tempMin"),
      value: degrees(weather.temperature.min),
    });
  }
  if (weather.temperature.max !== null) {
    rows.push({
      key: "high",
      label: t("day.weather.high"),
      value: degrees(weather.temperature.max),
    });
  }
  if (weather.precipitation.total !== null) {
    rows.push({
      key: "precip",
      label: t("environment.fields.precip"),
      value: t(
        weather.precipitation.unit === "in"
          ? "day.weather.inches"
          : "day.weather.millimetres",
        {
          value: fmt.number(
            weather.precipitation.total,
            weather.precipitation.unit === "in" ? 2 : 1,
          ),
        },
      ),
    });
  }
  if (weather.pressureSwingHpa !== null) {
    rows.push({
      key: "pressure",
      label: t("environment.fields.pressureDelta"),
      value: t("day.weather.hectopascals", {
        value: fmt.number(weather.pressureSwingHpa, 1),
      }),
    });
  }

  const { european = null, us = null } = weather.airQuality ?? {};
  if (european !== null) {
    rows.push({
      key: "air-european",
      label: t("day.weather.airEuropean"),
      value: t("day.weather.airValue", {
        value: fmt.integer(european.value),
        band: t(EUROPEAN_BAND_KEY[european.band]),
      }),
    });
  }
  if (us !== null) {
    rows.push({
      key: "air-us",
      label: t("day.weather.airUs"),
      value: t("day.weather.airValue", {
        value: fmt.integer(us.value),
        band: t(US_BAND_KEY[us.band]),
      }),
    });
  }

  const flags: string[] = [];
  if (weather.flags.hotNight) flags.push(t("environment.chip.hotNight"));
  if (weather.flags.highPollen.length > 0) {
    flags.push(
      t("environment.chip.pollenHigh", {
        kinds: weather.flags.highPollen
          .map((kind) => t(POLLEN_LABEL_KEY[kind]))
          .join(", "),
      }),
    );
  }
  // The European row already says "very poor"; the note stands in without it.
  if (weather.flags.veryPoorAir && european === null) {
    flags.push(t("environment.chip.veryPoorAir"));
  }
  if (rows.length === 0 && flags.length === 0) return null;

  return (
    <section className="space-y-2" data-slot="day-weather">
      <h3 className={DAY_SECTION_LABEL}>{t("day.groups.weather")}</h3>
      {rows.length > 0 ? (
        <dl className="grid grid-cols-2 gap-x-3 gap-y-2">
          {rows.map((row) => (
            <div key={row.key} className="min-w-0" data-weather={row.key}>
              <dt className="text-muted-foreground truncate text-xs">
                {row.label}
              </dt>
              <dd className="text-sm break-words tabular-nums">{row.value}</dd>
            </div>
          ))}
        </dl>
      ) : null}
      {flags.length > 0 ? (
        <ul
          className="flex flex-wrap gap-x-3 gap-y-1 text-sm"
          data-slot="day-weather-flags"
        >
          {flags.map((flag) => (
            <li key={flag}>{flag}</li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
