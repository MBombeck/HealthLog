"use client";

import { useCallback } from "react";

import { useUnitDisplay } from "@/hooks/use-unit-display";
import type { DayValue } from "@/lib/day/contract";
import { useFormatters, useTranslations } from "@/lib/i18n/context";
import { formatDurationMinutes } from "@/lib/i18n/duration";
import { numberPair, type NumberPair } from "@/lib/i18n/number-pair";
import { metricName } from "@/lib/measurements/type-label-keys";
import { measurementUnitLabel } from "@/lib/measurements/unit-label";
import { durationEntryUnit } from "@/lib/measurements/entry-units";
import { getUnitForType } from "@/lib/measurements/unit-map";
import { isWholeNumberMetric } from "@/lib/measurements/value-domain";

import type { DayValueTile } from "./day-values-model";

/**
 * Two spellings of one unit: the day route sends a duration in "min", the
 * client's unit map knows it as "minutes". Read as the same unit, so a night
 * reads as "6 h 52 min" and not as a bare 412.
 */
const UNIT_ALIASES: Readonly<Record<string, string>> = { min: "minutes" };

/** True when the row carries the type's canonical unit, in either spelling. */
function isCanonicalUnit(row: Pick<DayValue, "type" | "unit">): boolean {
  const canonical = getUnitForType(row.type);
  return row.unit === canonical || UNIT_ALIASES[row.unit] === canonical;
}

export interface FormattedDayValue {
  label: string;
  /** The number (or duration) as it is read. */
  value: string;
  /** The unit beside it, or "" when the value carries its own. */
  unit: string;
  /** The usual range in the same spelling, or null without a band. */
  usual: string | null;
  /** The usual range per row, for the spoken form. */
  usualParts: Array<{ lo: string; hi: string }> | null;
}

/**
 * Formats a day's values the way every other surface in the app shows them:
 * the person's unit preference, the locale's decimal separator, sleep as a
 * duration. The server sends canonical units; a row whose unit is not the
 * canonical one is shown as sent.
 */
export function useDayValueFormat() {
  const { t } = useTranslations();
  const fmt = useFormatters();
  const units = useUnitDisplay();

  const labelFor = useCallback(
    (tileKey: string): string => {
      // A tile title is one line: the glossary's short form ("HRV (SDNN)"),
      // the same name the start page and the score pages print.
      return metricName(tileKey, t).short;
    },
    [t],
  );

  const number = useCallback(
    (row: Pick<DayValue, "type" | "unit">, raw: number): string => {
      const canonical = isCanonicalUnit(row);
      const shown = canonical ? units.toDisplay(row.type, raw) : raw;
      if (durationEntryUnit(row.type) !== null && canonical) {
        return formatDurationMinutes(raw, t);
      }
      if (isWholeNumberMetric(row.type)) {
        return fmt.number(Math.round(shown), 0);
      }
      const decimals =
        canonical && units.isTransformed(row.type)
          ? units.decimalsFor(row.type)
          : 1;
      const scale = 10 ** decimals;
      return fmt.number(Math.round(shown * scale) / scale);
    },
    [fmt, t, units],
  );

  const unitFor = useCallback(
    (row: Pick<DayValue, "type" | "unit">): string => {
      if (durationEntryUnit(row.type) !== null) return "";
      // A device score reads in points, as on its chart.
      if (row.unit === "score") return t("insights.deviceScore.unitScore");
      return isCanonicalUnit(row)
        ? units.unitFor(row.type)
        : measurementUnitLabel(row.type, row.unit, t);
    },
    [t, units],
  );

  /** Two values of one type side by side, as {@link numberPair} reads. */
  const pair = useCallback(
    (
      row: Pick<DayValue, "type" | "unit">,
      from: number,
      to: number,
    ): NumberPair => {
      const canonical = isCanonicalUnit(row);
      const unit = unitFor(row);
      if (durationEntryUnit(row.type) !== null && canonical) {
        const duration = (minutes: number) => formatDurationMinutes(minutes, t);
        return numberPair(from, to, 0, duration, unit);
      }
      const shown = (raw: number) =>
        canonical ? units.toDisplay(row.type, raw) : raw;
      const decimals = isWholeNumberMetric(row.type)
        ? 0
        : canonical && units.isTransformed(row.type)
          ? units.decimalsFor(row.type)
          : 1;
      return numberPair(shown(from), shown(to), decimals, fmt.number, unit);
    },
    [fmt, t, unitFor, units],
  );

  const formatTile = useCallback(
    (tile: DayValueTile): FormattedDayValue => {
      const label = labelFor(tile.key);
      const first = tile.values[0];
      if (!first)
        return { label, value: "", unit: "", usual: null, usualParts: null };
      const join = (part: (row: DayValue) => string | null) => {
        const parts = tile.values.map(part);
        return parts.every((p) => p !== null) ? parts.join("/") : null;
      };
      const value = join((row) => number(row, row.value)) ?? "";
      const usualParts = tile.values.every((row) => row.band !== null)
        ? tile.values.map((row) => ({
            lo: number(row, row.band!.lo),
            hi: number(row, row.band!.hi),
          }))
        : null;
      const usual = usualParts
        ? usualParts.map((part) => `${part.lo}–${part.hi}`).join("/")
        : null;
      return { label, value, unit: unitFor(first), usual, usualParts };
    },
    [labelFor, number, unitFor],
  );

  return { labelFor, formatTile, number, unitFor, pair };
}
