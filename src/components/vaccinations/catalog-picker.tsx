"use client";

/**
 * The catalogue arm of the identity pair.
 *
 * Searches the static antigen catalogue by its localised display name and by
 * the generic synonyms shipped with each entry — never a trade name, because
 * none exist in the catalogue; a person who types a brand matches nothing here
 * and falls back to the free-text arm, which is exactly where a Pass's own
 * wording belongs. Picking an entry sets `antigenSlug`; it never touches what
 * the person typed in the free-text field.
 *
 * The list is a static import, so the search is an in-memory filter with no
 * round trip and no provider dependency. Grouped by category so a lifetime Pass
 * (childhood through travel) reads in the order a person recognises.
 *
 * v1.42 (#1005) — the person's own vaccine definitions list above the
 * catalogue under their own heading, and the popover ends in "Add own
 * vaccine" for a product neither list has. Picking a definition sets
 * `customVaccineId` and clears the catalogue pick, and the other way round:
 * a dose names one entry, and the catalogue would win a tie anyway. The
 * caller applies each pick as one change (`onChange` clears the definition,
 * `onCustomChange` the slug), so two updates never race over one draft;
 * clearing calls `onChange(null)` and empties both.
 */
import { useMemo, useState } from "react";

import { SearchSelect } from "@/components/ui/search-select";
import { useTranslations } from "@/lib/i18n/context";
import {
  VACCINE_CATALOG,
  type VaccineSeed,
} from "@/lib/vaccinations/vaccine-catalog";
import {
  customLookupOf,
  resolveVaccineEntry,
} from "@/lib/vaccinations/resolve-vaccine-entry";
import { CatalogInfo } from "./catalog-info";
import type { CustomVaccine } from "./use-vaccinations";
import { foldForMatch } from "@/lib/i18n/fold-for-match";

export function CatalogPicker({
  value,
  onChange,
  customValue = null,
  customs = [],
  onCustomChange,
  onAddCustom,
  disabled,
}: {
  /** The chosen catalogue slug, or null. */
  value: string | null;
  /** A catalogue pick, or `null` to clear every pick. */
  onChange: (slug: string | null) => void;
  /** The chosen own definition's id, or null. */
  customValue?: string | null;
  /** The record's own definitions, listed above the catalogue. */
  customs?: readonly CustomVaccine[];
  onCustomChange?: (id: string | null) => void;
  /** Opens the definition sheet; absent when the caller may not add one. */
  onAddCustom?: () => void;
  disabled?: boolean;
}) {
  const { t } = useTranslations();
  const [term, setTerm] = useState("");

  const name = (slug: string) => t(`vaccinations.catalog.${slug}`);

  const matches = useMemo(() => {
    const needle = foldForMatch(term);
    const scored = VACCINE_CATALOG.filter((entry) => {
      if (!needle) return true;
      if (foldForMatch(name(entry.slug)).includes(needle)) return true;
      if (foldForMatch(entry.slug).includes(needle)) return true;
      return (entry.synonyms ?? []).some((s) =>
        foldForMatch(s).includes(needle),
      );
    });
    return scored;
    // `name` closes over `t`, which is stable per locale; term drives the recompute.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [term, t]);

  const customMatches = useMemo(() => {
    const needle = foldForMatch(term);
    return customs.filter(
      (custom) => !needle || foldForMatch(custom.name).includes(needle),
    );
  }, [customs, term]);

  const selected: VaccineSeed | undefined = value
    ? VACCINE_CATALOG.find((entry) => entry.slug === value)
    : undefined;
  const selectedCustom =
    !selected && customValue
      ? (customs.find((custom) => custom.id === customValue) ?? null)
      : null;
  const customEntry = selectedCustom
    ? resolveVaccineEntry(
        { customVaccineId: selectedCustom.id },
        customLookupOf([selectedCustom]),
      )
    : null;

  return (
    <div className="space-y-2">
      <SearchSelect
        slot="vaccination-catalog"
        label={t("vaccinations.form.catalogLabel")}
        value={selected?.slug ?? selectedCustom?.id ?? null}
        selected={
          selected ? name(selected.slug) : (selectedCustom?.name ?? null)
        }
        placeholder={t("vaccinations.form.catalogNone")}
        term={term}
        onTermChange={setTerm}
        searchLabel={t("vaccinations.form.catalogSearch")}
        emptyLabel={t("vaccinations.form.catalogNoMatch")}
        groups={[
          {
            heading: t("vaccinations.custom.title"),
            optionSlot: "vaccination-custom-option",
            options: customMatches.map((custom) => ({
              id: custom.id,
              label: custom.name,
            })),
            onSelect: (id) => onCustomChange?.(id),
          },
          {
            heading:
              customMatches.length > 0
                ? t("vaccinations.custom.catalogGroup")
                : undefined,
            options: matches.map((entry) => ({
              id: entry.slug,
              label: name(entry.slug),
            })),
            onSelect: onChange,
          },
        ]}
        onClear={() => onChange(null)}
        clearLabel={t("vaccinations.form.catalogClear")}
        action={
          onAddCustom
            ? {
                label: t("vaccinations.custom.add"),
                slot: "vaccination-custom-add",
                onSelect: onAddCustom,
              }
            : undefined
        }
        disabled={disabled}
      />

      {/* Rung 1: the catalogue's sourced sentences for the chosen entry, or
          the person's own definition read back in the same words. */}
      {selected ? <CatalogInfo slug={selected.slug} /> : null}
      {customEntry ? <CatalogInfo entry={customEntry} /> : null}
    </div>
  );
}
