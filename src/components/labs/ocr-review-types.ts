/**
 * v1.18.9 — the client-side review-row shape for the Lab-OCR screen.
 *
 * A proposed extraction row plus the user's per-row edit + confirm state. The
 * extract DTO seeds it; the review screen mutates it; only confirmed rows are
 * mapped back to the commit payload.
 */
import { foldForMatch } from "@/lib/i18n/fold-for-match";
import {
  BIOMARKER_SUGGESTION_LIMIT,
  resolveByOwnNames,
  similarMarkers,
  type IndexedMarker,
  type MarkerIndex,
  type MarkerMatch,
} from "@/lib/labs/marker-name-match";
import type { MarkerUnitFactor } from "@/lib/labs/unit-conversion/convert";
import type { OcrExtractedRowDto } from "@/lib/validations/labs-ocr";

import { readingUnitBlocked } from "./ocr-review-validation";

export interface OcrReviewRow {
  /** Stable client key for the list (the analyte+index at seed time). */
  key: string;
  analyte: string;
  value: number | null;
  valueText: string | null;
  unit: string | null;
  referenceLow: number | null;
  referenceHigh: number | null;
  /** The reference range as printed on the scanned report, verbatim. */
  referenceText: string | null;
  /** ISO calendar day (YYYY-MM-DD) or null. */
  takenAt: string | null;
  confidence: OcrExtractedRowDto["confidence"];
  biomarkerMatch: "new" | "existing";
  /**
   * The unit the matched marker is tracked in; null for a marker that does not
   * exist yet. A numeric row whose `unit` differs from it is converted on
   * Save when it can be (see `readingConversion`) and cannot be saved when not.
   */
  markerUnit: string | null;
  /** Which analyte the matched marker is (catalog slug or registry-only key), or null. */
  markerAnalyteKey: string | null;
  /**
   * The further units the matched marker takes, each with the factor the
   * person set into `markerUnit` (#1785). A row in one of them converts by it.
   */
  markerUnits: readonly MarkerUnitFactor[];
  /**
   * Non-null when the server flagged a likely duplicate of a live reading,
   * under the marker the scan matched (see `duplicateStands`).
   */
  duplicateOf: string | null;
  /**
   * v1.43 — the marker the server matched the name to (its name, an
   * alias, or a catalog abbreviation), and how; null when nothing matched.
   */
  biomarkerId: string | null;
  matchKind: "name" | "alias" | "catalog" | null;
  /** Up to three markers to choose from when nothing matched. */
  suggestions: OcrExtractedRowDto["suggestions"];
  /** The suggestion the person picked; null keeps the automatic outcome. */
  chosenBiomarkerId: string | null;
  /**
   * What the scan found for the printed name, kept by the first rename and
   * restored when the printed name is typed back.
   */
  scanned?: Pick<
    OcrReviewRow,
    "analyte" | "biomarkerId" | "matchKind" | "suggestions"
  >;
  /** Whether the row is selected for saving. Defaults false for duplicates. */
  confirmed: boolean;
}

/** Seed the review rows from the extract response. */
export function seedReviewRows(
  rows: OcrExtractedRowDto[],
  fallbackDate: string | null,
): OcrReviewRow[] {
  return rows.map((row, index) => ({
    key: `${row.analyte}-${index}`,
    analyte: row.analyte,
    value: row.value,
    valueText: row.valueText,
    unit: row.unit,
    referenceLow: row.referenceLow,
    referenceHigh: row.referenceHigh,
    referenceText: row.referenceText,
    takenAt: row.takenAt ?? fallbackDate,
    confidence: row.confidence,
    biomarkerMatch: row.biomarkerMatch,
    markerUnit: row.markerUnit,
    markerAnalyteKey: row.markerAnalyteKey,
    // An older server sends none.
    markerUnits: row.markerUnits ?? [],
    duplicateOf: row.duplicateOf,
    // A scan read before v1.43 carries none of the three.
    biomarkerId: row.biomarkerId ?? null,
    matchKind: row.matchKind ?? null,
    suggestions: row.suggestions ?? [],
    chosenBiomarkerId: null,
    // A flagged duplicate starts unchecked, and so does a reading in another
    // unit than its marker's that cannot be converted (it carries a badge
    // saying why, and ticking it marks the unit field until it is fixed); a
    // reading that converts starts confirmed, with a badge saying what Save
    // will store; everything else starts confirmed.
    confirmed:
      row.duplicateOf === null &&
      !readingUnitBlocked({
        value: row.value,
        valueText: row.valueText,
        unit: row.unit,
        markerUnit: row.markerUnit,
        markerAnalyteKey: row.markerAnalyteKey,
        markerUnits: row.markerUnits ?? [],
      }),
  }));
}

/**
 * Whether the row still repeats the reading the scan flagged. The scan looked
 * under the marker it matched, so a value moved to another one is a reading of
 * its own; the save checks it there. A name nothing matched was compared by
 * its spelling alone, which a choice does not change.
 */
export function duplicateStands(row: OcrReviewRow): boolean {
  if (row.duplicateOf === null) return false;
  const scannedId = row.scanned ? row.scanned.biomarkerId : row.biomarkerId;
  return (
    row.chosenBiomarkerId === null ||
    scannedId === null ||
    row.chosenBiomarkerId === scannedId
  );
}

/** A moved row starts ticked or not as a scanned one does. */
function reticked(before: OcrReviewRow, after: OcrReviewRow): OcrReviewRow {
  const stands = duplicateStands(after);
  return duplicateStands(before) === stands
    ? after
    : { ...after, confirmed: !stands && !readingUnitBlocked(after) };
}

/**
 * Point a row at a suggestion the person picked, or back at a new marker. The
 * marker's unit, analyte and further units come with the choice, so the unit
 * check and the conversion badge judge the row against the marker it will be
 * filed under.
 */
export function chooseMarker(
  row: OcrReviewRow,
  choice: { biomarkerId: string; unit: string } | null,
  markerOf: (
    biomarkerId: string,
  ) => Pick<IndexedMarker, "analyteKey" | "units"> | null,
): OcrReviewRow {
  if (choice === null) {
    return reticked(row, {
      ...row,
      chosenBiomarkerId: null,
      biomarkerMatch: "new",
      markerUnit: null,
      markerAnalyteKey: null,
      markerUnits: [],
    });
  }
  return reticked(row, {
    ...row,
    chosenBiomarkerId: choice.biomarkerId,
    biomarkerMatch: "existing",
    markerUnit: choice.unit,
    markerAnalyteKey: markerOf(choice.biomarkerId)?.analyteKey ?? null,
    markerUnits: markerOf(choice.biomarkerId)?.units ?? [],
  });
}

/**
 * The person retyped a row's name. The marker it goes to follows the new
 * name by the account's own names and aliases, the steps the commit applies
 * first, and the suggestions are the account's markers alike to it; the
 * printed name brings back what the scan found. A choice made for the old name
 * no longer applies. Without the account's markers only the text changes, and
 * what the scan printed is kept.
 */
export function renameReviewRow(
  row: OcrReviewRow,
  analyte: string,
  index: MarkerIndex | null,
): OcrReviewRow {
  // A choice leaves these four as the scan set them, so they are the scan's
  // even when the first rename comes after one.
  const scanned = row.scanned ?? {
    analyte: row.analyte,
    biomarkerId: row.biomarkerId,
    matchKind: row.matchKind,
    suggestions: row.suggestions,
  };
  if (index === null) return { ...row, scanned, analyte };
  const printed =
    foldForMatch(analyte.trim()) === foldForMatch(scanned.analyte.trim());
  const match = printed
    ? scannedMatch(index, scanned)
    : resolveByOwnNames(index, analyte, {
        unit: row.unit,
        resultKind: row.valueText !== null ? "qualitative" : "numeric",
      });
  const base = { ...row, scanned, analyte, chosenBiomarkerId: null };
  if (match) {
    return {
      ...base,
      biomarkerMatch: "existing",
      markerUnit: match.marker.unit,
      markerAnalyteKey: match.marker.analyteKey,
      markerUnits: match.marker.units ?? [],
      biomarkerId: match.marker.id,
      matchKind: match.matchKind,
      suggestions: [],
    };
  }
  return {
    ...base,
    biomarkerMatch: "new",
    markerUnit: null,
    markerAnalyteKey: null,
    markerUnits: [],
    biomarkerId: null,
    matchKind: null,
    suggestions: printed
      ? scanned.suggestions
      : similarMarkers(index, analyte)
          .slice(0, BIOMARKER_SUGGESTION_LIMIT)
          .map((m) => ({
            biomarkerId: m.id,
            name: m.name,
            unit: m.unit,
            matchKind: "similar" as const,
          })),
  };
}

/** The scan's own match, looked up again in the account's markers. */
function scannedMatch(
  index: MarkerIndex,
  scanned: { biomarkerId: string | null; matchKind: OcrReviewRow["matchKind"] },
): MarkerMatch | null {
  if (scanned.biomarkerId === null || scanned.matchKind === null) return null;
  const marker = index.markers.find((m) => m.id === scanned.biomarkerId);
  return marker ? { marker, matchKind: scanned.matchKind } : null;
}
