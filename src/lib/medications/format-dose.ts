import { NBSP } from "@/lib/format/unit-join";
import { resolveIntlLocale } from "@/lib/format-locale";
import type { Locale } from "@/lib/i18n/config";

import { DOSE_UNIT_KEYS } from "./dose-units";

/**
 * Display-time dose formatter.
 *
 * The wizard composes `Medication.dose` as a free-text string
 * `"{amount} {unitKey}"` storing the RAW unit key (e.g. "1 pieces",
 * "5 mg"). Rendered verbatim that leaks the untranslated English key onto
 * the card — "Test ABC 1 pieces" even on a German UI. This helper splits
 * the amount from the unit and, when the unit is one of the canonical
 * {@link DOSE_UNIT_KEYS}, swaps it for the localised label
 * (`medications.wizard.steps.step3.unit.<key>`). A custom free-text dose
 * the wizard never produced (e.g. "1 puff morning") passes through
 * unchanged.
 *
 * The amount keeps its digits and takes the reader's decimal separator
 * ("2.5 mg" reads "2,5 mg" in German), and the amount and unit are joined by
 * a no-break space, so every surface that names a dose (the card, the
 * emergency card, a day, the timeline) prints it the same way.
 *
 * Pure + SSR-safe: takes the `t` accessor as a parameter, no React hook.
 */

// Mirrors `parseDoseExpression` in wizard-payload.ts — split on a leading
// number ("5 mg" → {amount:"5", unit:"mg"}); no number → {amount:"", unit:raw}.
const DOSE_EXPR_RE = /^\s*(\d+(?:[.,]\d+)?)\s*(.*)$/;

const KNOWN_UNITS = new Set<string>(DOSE_UNIT_KEYS);

/** A translator that fills placeholders: a counted unit takes its number. */
export type DoseTranslate = (
  key: string,
  params?: Record<string, string | number>,
) => string;

function localiseAmount(amount: string, locale: Locale): string {
  const decimal =
    new Intl.NumberFormat(resolveIntlLocale(locale))
      .formatToParts(1.5)
      .find((part) => part.type === "decimal")?.value ?? ".";
  return amount.replace(/[.,]/, decimal);
}

export function formatDose(
  raw: string | null | undefined,
  t: DoseTranslate,
  locale: Locale,
): string {
  if (!raw) return "";
  const trimmed = raw.trim();
  if (!trimmed) return "";

  const match = DOSE_EXPR_RE.exec(trimmed);
  const amount = match ? localiseAmount(match[1] ?? "", locale) : "";
  const unit = match ? (match[2] ?? "").trim() : trimmed;

  const key = unit.toLowerCase();
  if (KNOWN_UNITS.has(key)) {
    const label = t(`medications.wizard.steps.step3.unit.${key}`, {
      count: match ? Number(match[1]?.replace(",", ".")) : 1,
    });
    return amount ? `${amount}${NBSP}${label}` : label;
  }

  // Custom free-text dose (the wizard never minted this unit) — leave it be.
  return raw;
}

/**
 * A report as a reader prints it: every dose text through {@link formatDose}.
 * The data itself keeps the stored text, which the FHIR export carries.
 */
export function withFormattedDoses<
  T extends {
    medications?: { dose: string | null }[];
    medicationAdministrations?: { doseText: string | null }[];
    bpHomeWeeks?: { medications: { dose: string | null }[] }[] | null;
  },
>(report: T, t: DoseTranslate, locale: Locale): T {
  return {
    ...report,
    ...(report.medications && {
      medications: report.medications.map((m) => ({
        ...m,
        dose: formatDose(m.dose, t, locale) || null,
      })),
    }),
    ...(report.medicationAdministrations && {
      medicationAdministrations: report.medicationAdministrations.map((a) => ({
        ...a,
        doseText: formatDose(a.doseText, t, locale) || null,
      })),
    }),
    ...(report.bpHomeWeeks && {
      bpHomeWeeks: report.bpHomeWeeks.map((week) => ({
        ...week,
        medications: week.medications.map((m) => ({
          ...m,
          dose: formatDose(m.dose, t, locale) || null,
        })),
      })),
    }),
  };
}
