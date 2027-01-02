import { translateOrNull } from "@/lib/i18n/translate-code";
import { metricName } from "@/lib/measurements/type-label-keys";
import type { ModuleKey } from "@/lib/modules/registry";

/** The record families a file import counts beside measurement types. */
const FAMILY: Readonly<
  Record<string, { labelKey: string; module: ModuleKey | null }>
> = {
  lab: { labelKey: "modules.labs.label", module: "labs" },
  condition: { labelKey: "modules.illness.label", module: "illness" },
  vaccination: {
    labelKey: "modules.vaccinations.label",
    module: "vaccinations",
  },
  medication: { labelKey: "modules.medications.label", module: "medications" },
  visit: { labelKey: "encounters.sectionTitle", module: null },
};

/** The area a record family belongs to, or null (a measurement type, a visit). */
export function moduleOfImportLine(key: string): ModuleKey | null {
  return Object.hasOwn(FAMILY, key) ? FAMILY[key]!.module : null;
}

/** What one line of an import result is about, in the reader's language. */
export function importLineName(key: string, t: (key: string) => string) {
  return Object.hasOwn(FAMILY, key)
    ? t(FAMILY[key]!.labelKey)
    : metricName(key, t).full;
}

const REASON: ReadonlyMap<string, string> = new Map([
  ["out_of_range", "reasonValueOutOfRange"],
  ["value_out_of_range", "reasonValueOutOfRange"],
  ["aggregate_out_of_range", "reasonValueOutOfRange"],
  ["invalid_value", "reasonInvalidValue"],
  ["no_value", "reasonInvalidValue"],
  ["invalid_time", "reasonInvalidTimestamp"],
  ["no_date", "reasonInvalidTimestamp"],
  ["future_date", "reasonImplausibleTimestamp"],
  ["missing_unit", "reasonUnknownUnit"],
  ["unit_mismatch", "reasonUnknownUnit"],
  ["deleted_in_healthlog", "reasonDeletedHere"],
]);

/**
 * Why a record was left out, for the reasons a person can act on; null for
 * the rest, which the count alone says.
 */
export function importSkipReason(
  reason: string,
  t: (key: string) => string,
): string | null {
  const known = REASON.get(reason);
  return known
    ? translateOrNull(t, `settings.sections.export.import.csv.${known}`)
    : null;
}

/** Skip counters under one readable line each, largest first. */
export function readableSkips(
  skips: ReadonlyArray<{ key: string; reason?: string; count: number }>,
  t: (key: string) => string,
): Array<{ text: string; count: number }> {
  const out = new Map<string, number>();
  for (const { key, reason, count } of skips) {
    const why = reason ? importSkipReason(reason, t) : null;
    const name = importLineName(key, t);
    const text = why ? `${name} (${why})` : name;
    out.set(text, (out.get(text) ?? 0) + count);
  }
  return [...out]
    .map(([text, count]) => ({ text, count }))
    .sort((a, b) => b.count - a.count);
}
