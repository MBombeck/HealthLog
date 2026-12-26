/**
 * The amount one scheduled dose is for, as the server resolved it
 * (`scheduling/slot-dose.ts`), and the words for it.
 *
 * Client-safe: every surface that names the dose of a slot (the reminder, the
 * intake form, "take all due", the day, the report) says it through
 * {@link slotDoseText}, so none of them picks an amount of its own.
 */
import type { Locale } from "@/lib/i18n/config";

import { COUNT_UNITS } from "./dose-units";
import { formatDose } from "./format-dose";
import { formatUnitsPerDose, parseUnitsPerDoseInput } from "./units-per-dose";

/** The published amount of one slot. */
export interface SlotDose {
  /** The dose text that applies to this slot; null when none does for sure. */
  dose: string | null;
  /** Units the slot takes from stock; null when not recorded or ambiguous. */
  units: number | null;
  /** What `units` counts (a dose unit key such as `tablets`), when certain. */
  unit: string | null;
  /** The slot is for another amount than the medication's own `dose` says. */
  differs: boolean;
  /** Two plans with different amounts share this instant. */
  ambiguous: boolean;
}

type Translate = (
  key: string,
  params?: Record<string, string | number>,
) => string;

const COUNTED_DOSE_RE = /^\s*(\d+(?:[.,]\d+)?)\s+([a-z]+)\s*$/i;

/**
 * The count a dose text names ("2 tablets"), or null for any other text. A
 * strength ("5 mg") never says how many tablets that is, and is never
 * converted.
 */
export function countInText(
  dose: string | null | undefined,
): { count: number; unit: string } | null {
  const match = dose ? COUNTED_DOSE_RE.exec(dose) : null;
  const count = match ? parseUnitsPerDoseInput(match[1]!) : null;
  const unit = match?.[2]!.toLowerCase();
  return count && unit && COUNT_UNITS.has(unit) ? { count, unit } : null;
}

/** What a unit of stock is called: certain only when text and units agree. */
export function countedUnitOf(
  dose: string | null | undefined,
  units: number | null,
): string | null {
  const named = countInText(dose);
  return named && named.count === units ? named.unit : null;
}

/** "2 tablets", "½ tablet": the count in the reader's grammar. */
function countText(
  units: number,
  unit: string,
  t: Translate,
  locale: Locale,
): string {
  // "½ tablet": less than one takes the singular, except where the plural
  // rules carry a form for fractions.
  const singular = units < 1 && locale !== "pl" && locale !== "ru";
  return t(`medications.slotDose.count.${unit}`, {
    count: singular ? 1 : units,
    amount: formatUnitsPerDose(units, locale),
  });
}

/**
 * The amount in words. "" when nothing is known about it: a surface then
 * shows no amount, and never the medication's own in its place.
 */
export function slotDoseText(
  slot: SlotDose | null | undefined,
  t: Translate,
  locale: Locale,
): string {
  if (!slot) return "";
  if (slot.ambiguous) return t("medications.slotDose.ambiguous");
  if (slot.dose) {
    const named = countInText(slot.dose);
    return named
      ? countText(named.count, named.unit, t, locale)
      : formatDose(slot.dose, t, locale);
  }
  if (slot.units !== null && slot.unit) {
    return countText(slot.units, slot.unit, t, locale);
  }
  return slot.differs ? t("medications.slotDose.differs") : "";
}

/**
 * The amount as an editable value: the one a form may offer to record. Null
 * for a slot whose amount cannot be named; the form then leaves the field to
 * the person.
 */
export function slotDoseValue(
  slot: SlotDose | null | undefined,
  t: Translate,
  locale: Locale,
): string | null {
  if (!slot || slot.ambiguous) return null;
  if (slot.dose) return slot.dose;
  return slot.units !== null && slot.unit
    ? // An editable text keeps plain spaces.
      countText(slot.units, slot.unit, t, locale).replaceAll("\u00a0", " ")
    : null;
}

/** A medication's own dose with its plans, as the medication reads serve it. */
export interface OwnDose {
  dose?: string | null;
  unitsPerDose?: number | null;
  schedules: ReadonlyArray<{
    dose?: string | null;
    unitsPerDose?: number | null;
  }>;
}

/**
 * The amount a take is offered with: the one of its slot, else the one every
 * plan of the medication shares. Null when the plans differ and the slot does
 * not say which applies, so nothing is offered as if it were certain.
 */
export function doseToOffer(
  slot: SlotDose | null | undefined,
  { dose, unitsPerDose, schedules }: OwnDose,
): SlotDose | null {
  if (slot) return slot;
  const amounts = new Set(
    schedules.map(
      (s) => `${s.dose || ""}|${s.unitsPerDose ?? unitsPerDose ?? ""}`,
    ),
  );
  if (amounts.size > 1) return null;
  const [plan] = schedules;
  const shared = plan?.dose || dose;
  if (!shared) return null;
  // A count that the plan's own units contradict is not one to offer.
  const named = countInText(shared);
  const units = plan?.unitsPerDose ?? null;
  if (named && units !== null && named.count !== units) return null;
  return {
    dose: shared,
    units: null,
    unit: null,
    differs: false,
    ambiguous: false,
  };
}
