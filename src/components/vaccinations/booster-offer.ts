import {
  customLookupOf,
  resolveVaccineEntry,
} from "@/lib/vaccinations/resolve-vaccine-entry";
import type { Vaccination } from "./use-vaccinations";

/**
 * Whether a freshly created dose should raise the offer at all. Only an entry
 * that carries a booster interval and an antigen to key it on does — a
 * catalogue pick or the person's own definition alike; a free-text row and a
 * one-off vaccine never prompt. Neither does a dose whose antigen already
 * has a planned booster: the mint keys on the primary antigen, so a second
 * offer could only re-anchor the reminder the person already has, and a past
 * dose would pull it backwards (#1116).
 */
export function boosterOfferFor(
  record: Vaccination,
  planned: readonly { antigen: string }[] = [],
): {
  intervalMonths: number;
  /** The catalogue slug, or null for the person's own definition. */
  slug: string | null;
  /** The definition's own name, or null for a catalogue entry. */
  name: string | null;
} | null {
  const entry = resolveVaccineEntry(
    record,
    customLookupOf([record.customVaccine]),
  );
  if (
    !entry ||
    entry.boosterIntervalMonths === null ||
    entry.components.length === 0
  ) {
    return null;
  }
  const [primary] = entry.components;
  if (planned.some((renewal) => renewal.antigen === primary)) return null;
  return {
    intervalMonths: entry.boosterIntervalMonths,
    slug: entry.slug,
    name: entry.name,
  };
}
