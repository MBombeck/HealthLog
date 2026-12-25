"use client";

/**
 * v1.43 — which marker a reviewed lab value goes to.
 *
 * Shared by the scan review and the document review. The server resolves a
 * printed name to one of the account's markers (its name, an alias, or a
 * catalog abbreviation such as "T.Bili") and, when nothing resolves, offers up
 * to three. This is the choice built on that: the marker the value goes to,
 * and behind it the suggestions on top and every marker of the account below
 * them, under one search (#2231). A choice is remembered by the server as
 * another spelling of the marker, so the next report from the same lab matches
 * on its own.
 *
 * The match and the suggestions come from the review DTO; only the search is
 * done here. A match under the printed name says nothing (the field above
 * shows it), unless another marker carries that name with something added: a
 * report that prints "pH" does not say whether it is the blood's or the
 * urine's.
 */
import { useId, useMemo, useState } from "react";

import { Label } from "@/components/ui/label";
import { SearchSelect } from "@/components/ui/search-select";
import { useTranslations } from "@/lib/i18n/context";
import { labUnitLabel } from "@/lib/labs/dimensionless";

import {
  markerChoiceById,
  markerChoices,
  namesakeSuggestions,
  type MarkerChoice,
  type MarkerIndexRead,
  type MarkerSuggestionDto,
} from "./marker-index";

/** Whether two names read the same, case and spacing aside. */
function sameName(a: string, b: string): boolean {
  const norm = (s: string) => s.trim().replace(/\s+/g, " ").toLowerCase();
  return norm(a) === norm(b);
}

export function MarkerMatchField({
  matched,
  analyte,
  suggestions: offered,
  markers: { index, failed },
  chosenId,
  onChoose,
  slot,
}: {
  /** The marker the server matched; null when nothing matched. */
  matched: { id: string; name: string } | null;
  /** The name as the report prints it, shown in the field above. */
  analyte: string;
  suggestions: readonly MarkerSuggestionDto[];
  markers: MarkerIndexRead;
  /** The marker the person picked, or null for the automatic outcome. */
  chosenId: string | null;
  onChoose: (choice: MarkerChoice | null) => void;
  /** `data-slot` prefix for tests. */
  slot: string;
}) {
  const { t } = useTranslations();
  const fieldId = useId();
  const [term, setTerm] = useState("");
  // The analyte field already shows the name of a marker it matched, so such a
  // match asks only when the name fits another marker as well.
  const shownAbove =
    matched !== null && sameName(matched.name, analyte) ? matched.id : null;
  const suggestions = useMemo(
    () =>
      shownAbove === null
        ? offered
        : namesakeSuggestions(index, analyte, shownAbove),
    [shownAbove, index, analyte, offered],
  );
  const { suggested, own } = useMemo(
    () => markerChoices(index, suggestions, term),
    [index, suggestions, term],
  );

  if (shownAbove !== null && chosenId === null && suggestions.length === 0) {
    return null;
  }

  // An account without a marker has nothing to choose from.
  if (!matched && suggestions.length === 0 && index?.markers.length === 0) {
    return (
      <p className="text-muted-foreground text-xs" data-slot={`${slot}-new`}>
        {t("labs.ocr.newBiomarker")}
      </p>
    );
  }

  const text = (marker: { name: string; unit: string }) => {
    const unit = labUnitLabel(marker.unit, t).trim();
    return unit
      ? t("labs.match.suggestionOption", { name: marker.name, unit })
      : marker.name;
  };
  const byId = (id: string) => markerChoiceById(index, suggestions, id);
  const currentId = chosenId ?? matched?.id ?? null;
  const current = currentId === null ? null : byId(currentId);
  const options = (markers: readonly MarkerChoice[]) =>
    markers.map((marker) => ({ id: marker.biomarkerId, label: text(marker) }));

  return (
    <div className="space-y-1.5" data-slot={`${slot}-choice`}>
      <Label htmlFor={fieldId} className="text-xs">
        {t("labs.match.chooseLabel")}
      </Label>
      <SearchSelect
        slot={slot}
        id={fieldId}
        label={t("labs.match.chooseLabel")}
        value={currentId}
        selected={
          current
            ? text(current)
            : (matched?.name ?? t("labs.match.newMarkerOption"))
        }
        term={term}
        onTermChange={setTerm}
        onOpenChange={() => setTerm("")}
        searchLabel={t("labs.filter.searchLabel")}
        // Nothing was searched yet, or nothing could be.
        pending={index === null && !failed && suggested.length === 0}
        emptyLabel={t(
          failed ? "labs.biomarker.loadError" : "labs.filter.noMatchesTitle",
        )}
        groups={[
          {
            heading: t("labs.match.suggestionsTitle"),
            optionSlot: `${slot}-suggestion`,
            options: options(suggested),
            onSelect: (id) => onChoose(byId(id)),
          },
          {
            heading:
              suggested.length > 0
                ? t("labs.biomarker.manageTitle")
                : undefined,
            options: options(own),
            onSelect: (id) => onChoose(byId(id)),
          },
        ]}
        // A name that resolves goes to its marker whatever is asked for here;
        // another name in the field above is the way to a new one.
        action={
          matched
            ? undefined
            : {
                label: t("labs.match.newMarkerOption"),
                slot: `${slot}-new-option`,
                onSelect: () => onChoose(null),
              }
        }
      />
    </div>
  );
}
