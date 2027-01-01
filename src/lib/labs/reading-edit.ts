/**
 * The numbers an edit of a linked reading sends, in the unit the reading is
 * stored in.
 *
 *   - Typed in another unit (the form was opened before the marker changed its
 *     unit, or an app still shows the old one) they are converted like a new
 *     reading.
 *   - Typed without a unit shortly after such a change they are refused: the
 *     stored number is right, and nothing says what the new one is in.
 *   - A reading stored without a unit (`unit-moved.ts`) takes the unit the
 *     edit names and becomes a reading of its marker like any other.
 *   - A bound ("<0.5") follows the same rules, except that it is never
 *     converted: it keeps the unit it is stated in.
 */
import { markerHasNoUnit, unitNotStated } from "./dimensionless";
import { readingInMarkerUnit, type ReadingMarker } from "./reading-conversion";
import { censoredBound } from "./reading-keys";
import { asStored } from "./same-figure";
import { unitForStorage, unitIsMissing } from "./serialise";
import { unitMovedRecently } from "./unit-moved";
import { sameLabUnit } from "./unit-normalise";

interface Numbers {
  value?: number;
  valueText?: string;
  sourceReferenceLow?: number | null;
  sourceReferenceHigh?: number | null;
}

export type EditedNumbers =
  | {
      ok: true;
      numbers: Numbers;
      /** What was typed, when `numbers.value` is a conversion of it. */
      source: { sourceValue: number; sourceUnit: string } | null;
      /** The reading had no unit and now has its marker's. */
      namesUnit: boolean;
      /** The unit a bound is stored under, when the edit says it. */
      textUnit?: string;
    }
  | { ok: false; reason: "moved" | "mismatch" };

export async function numbersForEdit(
  client: Parameters<typeof readingInMarkerUnit>[0],
  reading: {
    unit: string;
    value: number | null;
    valueText: string | null;
    sourceReferenceLow: number | null;
    sourceReferenceHigh: number | null;
  },
  marker: (ReadingMarker & { unitChangedAt: Date | null }) | null,
  edit: Numbers,
  typedIn: string | undefined,
): Promise<EditedNumbers> {
  const sent = {
    ...edit,
    value: asStored(edit.value, reading.value),
    sourceReferenceLow: asStored(
      edit.sourceReferenceLow,
      reading.sourceReferenceLow,
    ),
    sourceReferenceHigh: asStored(
      edit.sourceReferenceHigh,
      reading.sourceReferenceHigh,
    ),
  };
  const asSent = {
    ok: true,
    numbers: sent,
    source: null,
    namesUnit: false,
  } as const;
  if (!marker) return asSent;
  if (reading.value === null) {
    const unit = boundUnit(reading, marker, sent.valueText, typedIn);
    return typeof unit === "object" ? unit : { ...asSent, textUnit: unit };
  }
  const namesUnit =
    typedIn !== undefined && unitNotStated(reading.unit, marker);
  if (typedIn === undefined) {
    const changes = (
      ["value", "sourceReferenceLow", "sourceReferenceHigh"] as const
    ).some((key) => sent[key] != null && sent[key] !== reading[key]);
    return changes &&
      sameLabUnit(reading.unit, marker.unit) &&
      unitMovedRecently(marker.unitChangedAt)
      ? { ok: false, reason: "moved" }
      : asSent;
  }
  if (!namesUnit) {
    if (sameLabUnit(typedIn, reading.unit)) return asSent;
    if (!sameLabUnit(reading.unit, marker.unit)) {
      return { ok: false, reason: "moved" };
    }
  }
  // A reading that gets its unit moves as a whole; any other only what is sent.
  const bound = (key: "sourceReferenceLow" | "sourceReferenceHigh") =>
    sent[key] === undefined && namesUnit ? reading[key] : sent[key];
  const low = bound("sourceReferenceLow");
  const high = bound("sourceReferenceHigh");
  const value = sent.value ?? reading.value;
  const moved = await readingInMarkerUnit(client, {
    marker,
    value,
    unit: typedIn,
    sourceReferenceLow: low ?? null,
    sourceReferenceHigh: high ?? null,
    mayAdoptUnit: false,
  });
  if (!moved.ok) {
    return { ok: false, reason: namesUnit ? "mismatch" : "moved" };
  }
  const sendsValue = namesUnit || sent.value !== undefined;
  return {
    ok: true,
    numbers: {
      value: sendsValue ? moved.value : undefined,
      sourceReferenceLow:
        low === undefined ? undefined : moved.sourceReferenceLow,
      sourceReferenceHigh:
        high === undefined ? undefined : moved.sourceReferenceHigh,
    },
    source:
      sendsValue && moved.converted
        ? { sourceValue: moved.sourceValue, sourceUnit: moved.sourceUnit }
        : null,
    namesUnit,
  };
}

/**
 * The unit an edited bound is stored under; undefined when the edit says
 * nothing about it (another text, or one sent back as it is).
 */
function boundUnit(
  reading: { unit: string; value: number | null; valueText: string | null },
  marker: { unit: string; unitChangedAt: Date | null },
  sentText: string | undefined,
  typedIn: string | undefined,
): string | undefined | { ok: false; reason: "moved" | "mismatch" } {
  const missing = unitIsMissing(reading, marker);
  const text = sentText ?? reading.valueText ?? "";
  if (censoredBound(text)?.unit !== null) return undefined;
  if (sentText === undefined && !missing) return undefined;
  if (typedIn === undefined) {
    return !missing && unitMovedRecently(marker.unitChangedAt)
      ? { ok: false, reason: "moved" }
      : undefined;
  }
  return markerHasNoUnit(typedIn) && !markerHasNoUnit(marker.unit)
    ? { ok: false, reason: "mismatch" }
    : unitForStorage(text, typedIn, marker);
}
