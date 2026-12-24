"use client";

/**
 * v1.43 — which marker a reviewed lab value goes to.
 *
 * Shared by the scan review and the document review. The server resolves a
 * printed name to one of the account's markers (its name, an alias, or a
 * catalog abbreviation such as "T.Bili") and, when nothing resolves, offers up
 * to three markers to choose from. This renders that resolution: the marker a
 * value was matched to, or a choice between the suggestions and a new marker.
 * A choice is remembered by the server as another spelling of the marker, so
 * the next report from the same lab matches on its own.
 *
 * Nothing is computed here: the match and the suggestions come from the
 * review DTO. A match under the printed name says nothing (the field above
 * shows it); one under another name, and a new marker, are one meta line.
 */
import { useId } from "react";

import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { useTranslations } from "@/lib/i18n/context";
import { labUnitLabel } from "@/lib/labs/dimensionless";

export interface MarkerSuggestionDto {
  biomarkerId: string;
  name: string;
  unit: string;
  matchKind: "catalog" | "similar";
}

/** The value for "a new marker" in the choice. */
const NEW_MARKER = "";

/** Whether two names read the same, case and spacing aside. */
function sameName(a: string, b: string): boolean {
  const norm = (s: string) => s.trim().replace(/\s+/g, " ").toLowerCase();
  return norm(a) === norm(b);
}

export function MarkerMatchField({
  matchedName,
  analyte,
  suggestions,
  chosenId,
  onChoose,
  slot,
}: {
  /** The marker the server matched, by name; null when nothing matched. */
  matchedName: string | null;
  /** The name as the report prints it, shown in the field above. */
  analyte: string;
  suggestions: readonly MarkerSuggestionDto[];
  /** The suggestion the person picked, or null for a new marker. */
  chosenId: string | null;
  onChoose: (suggestion: MarkerSuggestionDto | null) => void;
  /** `data-slot` prefix for tests. */
  slot: string;
}) {
  const { t } = useTranslations();
  const selectId = useId();

  if (matchedName !== null) {
    // The analyte field already shows the name; a line only when the value
    // goes to a marker under another name, as a meta line, not a chip.
    if (sameName(matchedName, analyte)) return null;
    return (
      <p
        className="text-muted-foreground truncate text-xs"
        title={matchedName}
        data-slot={`${slot}-matched`}
      >
        {t("labs.ocr.linksExisting", { name: matchedName })}
      </p>
    );
  }

  if (suggestions.length === 0) {
    return (
      <p className="text-muted-foreground text-xs" data-slot={`${slot}-new`}>
        {t("labs.ocr.newBiomarker")}
      </p>
    );
  }

  return (
    <div className="space-y-1.5" data-slot={`${slot}-choice`}>
      <Label htmlFor={selectId} className="text-xs">
        {t("labs.match.chooseLabel")}
      </Label>
      <NativeSelect
        id={selectId}
        value={chosenId ?? NEW_MARKER}
        onChange={(event) =>
          onChoose(
            suggestions.find((s) => s.biomarkerId === event.target.value) ??
              null,
          )
        }
      >
        {suggestions.map((suggestion) => (
          <option key={suggestion.biomarkerId} value={suggestion.biomarkerId}>
            {t("labs.match.suggestionOption", {
              name: suggestion.name,
              unit: labUnitLabel(suggestion.unit, t),
            })}
          </option>
        ))}
        <option value={NEW_MARKER}>{t("labs.match.newMarkerOption")}</option>
      </NativeSelect>
    </div>
  );
}
