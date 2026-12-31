/**
 * The words of one timeline item, in the reader's language (v1.42, #613).
 *
 * The server sends what the record holds: a life event's category, a visit's
 * kind and a document's kind as their codes, a lab day's analyte count as a
 * number, and a sentinel label for a trip or a cycle that has no name of its
 * own. Every surface that shows an item (the lanes, their hover titles, the
 * screen-reader table, the selection bar, the phone chronicle) reads it
 * through here, so a code is worded once and never reaches the screen raw.
 *
 * A code the bundle cannot word is left out rather than shown: an unknown
 * category reads as no category, not as `SOMETHING_NEW`.
 */
import { useMemo } from "react";

import { encounterKindText } from "@/components/encounters/encounter-labels";
import type { TimelineItem } from "@/lib/day/contract";
import type { Locale } from "@/lib/i18n/config";
import { useTranslations } from "@/lib/i18n/context";
import { imagingExamName } from "@/lib/imaging/labels";
import { formatDose } from "@/lib/medications/format-dose";

import {
  DOCUMENT_KIND_KEY,
  LIFE_EVENT_CATEGORY_KEY,
  keyOf,
} from "./label-keys";

type Translate = (
  key: string,
  params?: Record<string, string | number>,
) => string;
type TranslateCount = (
  baseKey: string,
  count: number,
  params?: Record<string, string | number>,
) => string;

export interface ItemWords {
  /** What the item is called. */
  label: string;
  /** Its second line (a dose, a count), or null when none. */
  sub: string | null;
  /**
   * A category or a count set apart from the name (a life event's "Home", a
   * lab day's "5 lab values"): shown as a chip, on its own muted line or in
   * brackets, never run on after the name, where "Moved into a bigger flat
   * Home" and "Hemoglobin, LDL 5 lab values" read as one title.
   */
  tag?: string | null;
}

export type ItemWordsFn = (item: TimelineItem) => ItemWords;

/** A code worded through `map`, or null for none or a code it lacks. */
function worded<K extends string>(
  t: Translate,
  map: Readonly<Record<K, string>>,
  code: string | null,
): string | null {
  const key = code === null ? undefined : keyOf(map, code);
  return key ? t(key) : null;
}

const ENCOUNTER_KIND_CODES: ReadonlySet<string> = new Set([
  "ROUTINE",
  "ACUTE",
  "SPECIALIST",
  "PREVENTIVE",
  "EMERGENCY",
  "HOSPITAL",
  "THERAPY",
  "OTHER",
  "PROCEDURE",
]);

/** A visit's kind code, worded; null for a code the bundle does not know. */
export function visitKindWords(t: Translate, code: string): string | null {
  return ENCOUNTER_KIND_CODES.has(code)
    ? encounterKindText(t, code as Parameters<typeof encounterKindText>[1])
    : null;
}

export function makeItemWords(
  t: Translate,
  tCount: TranslateCount,
  locale: Locale,
): ItemWordsFn {
  return (item) => {
    switch (item.kind) {
      case "medication":
      case "course":
      case "doseChange":
        // A dose reads as the medication card prints it ("400 mg").
        return {
          label: item.label,
          sub: item.sub ? formatDose(item.sub, t, locale) : null,
        };
      case "lifeEvent":
        return {
          label: item.label,
          sub: null,
          tag: worded(t, LIFE_EVENT_CATEGORY_KEY, item.sub),
        };
      case "travel":
        return { label: t("day.travel"), sub: null };
      case "cycle":
        return { label: t("nav.cycle"), sub: null };
      case "pregnancy":
        return { label: t("timeline.item.pregnancy"), sub: null };
      case "postpartum":
        return { label: t("timeline.item.postpartum"), sub: null };
      case "pause":
        return {
          label: t("day.event.paused", { label: item.label }),
          sub: null,
        };
      case "visit":
      case "procedure": {
        const kind = item.sub ? visitKindWords(t, item.sub) : null;
        // A visit without a reason or a practitioner is named by its kind.
        return item.label
          ? { label: item.label, sub: kind }
          : { label: kind ?? "", sub: null };
      }
      case "treatmentSeries": {
        // `sub` is "done/planned", or "done" for an open-ended series.
        const [done, planned] = (item.sub ?? "").split("/").map(Number);
        return {
          label: item.label || t("treatmentSeries.untitled"),
          sub: null,
          tag:
            Number.isInteger(done) && Number.isInteger(planned)
              ? t("treatmentSeries.progress", { done, planned })
              : Number.isInteger(done)
                ? t("treatmentSeries.sessionsDoneCount", { count: done })
                : null,
        };
      }
      case "labDay": {
        const count = Number(item.sub);
        // The label lists analyte names; the count is set apart from them.
        return {
          label: item.label,
          sub: null,
          tag:
            Number.isInteger(count) && count > 0
              ? tCount("timeline.item.labValues", count)
              : null,
        };
      }
      case "seizureDay": {
        const count = Number(item.sub);
        // The label lists the day's types; a day of untyped seizures is
        // named by the diary itself.
        return {
          label: item.label || t("nav.seizures"),
          sub: null,
          tag:
            Number.isInteger(count) && count > 0
              ? tCount("timeline.item.seizures", count)
              : null,
        };
      }
      case "imagingExam":
        return { label: imagingExamName(t, item.label, item.sub), sub: null };
      case "ecgDay": {
        const count = Number(item.sub);
        return {
          label: t("insights.navEcg"),
          sub: null,
          tag: count > 1 ? tCount("timeline.item.ecgRecordings", count) : null,
        };
      }
      case "document":
        return {
          label: item.label,
          sub: worded(t, DOCUMENT_KIND_KEY, item.sub),
        };
      default:
        // A dose, a dose change, a name: the record's own text.
        return { label: item.label, sub: item.sub };
    }
  };
}

/** A dose of `item`'s medication, as {@link makeItemWords} words one. */
export function doseText(
  item: TimelineItem,
  dose: string | null,
  words: ItemWordsFn,
): string | null {
  return dose ? words({ ...item, kind: "doseChange", sub: dose }).sub : null;
}

/**
 * The line an item reads as: its label, its second line (a dose change's
 * dose is drawn as its own mark, so it is left out here), its tag and the
 * unknown-start note in brackets: "Ramipril 5 mg (start unknown)",
 * "Hemoglobin, LDL (5 lab values)". The parts are set apart by a space,
 * never by a separator glyph.
 */
export function itemLine(
  item: TimelineItem,
  words: ItemWordsFn,
  startMissing: string,
): string {
  const { label, sub, tag } = words(item);
  const base = [
    label,
    item.kind === "doseChange" ? null : sub,
    tag ? `(${tag})` : null,
  ]
    .filter(Boolean)
    .join(" ");
  return item.startKnown || !startMissing ? base : `${base} (${startMissing})`;
}

/** {@link makeItemWords} with the bundle in hand. */
export function useItemWords(): ItemWordsFn {
  const { t, tCount, locale } = useTranslations();
  return useMemo(() => makeItemWords(t, tCount, locale), [t, tCount, locale]);
}
