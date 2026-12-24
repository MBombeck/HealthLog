/**
 * The side effects one medication offers, in words: what the list answer of
 * `/api/medications/{id}/side-effects` carries as `taxonomy`, and the names
 * the doctor report prints. The server resolves it, the web and the apps
 * render it, so an entry added here reaches them without a release.
 */
import type {
  MedicationSideEffectCategory,
  MedicationSideEffectEntry,
} from "@/generated/prisma/enums";
import {
  GENERAL_SIDE_EFFECT_ENTRIES,
  GLP1_SIDE_EFFECT_CATEGORIES,
  SIDE_EFFECT_NOTE_MAX,
  SIDE_EFFECT_SEVERITY_LADDER,
  entriesByCategory,
  sideEffectNoteRequired,
} from "@/lib/medications/side-effects/taxonomy";

type Translate = (key: string) => string;

export const SIDE_EFFECT_CATEGORY_LABEL_KEYS: Record<
  MedicationSideEffectCategory,
  string
> = {
  GI: "medications.sideEffects.categories.gi",
  METABOLIC: "medications.sideEffects.categories.metabolic",
  INJECTION_SITE: "medications.sideEffects.categories.injectionSite",
  COGNITIVE: "medications.sideEffects.categories.cognitive",
  GLP1_SPECIFIC: "medications.sideEffects.categories.glp1Specific",
  GENERAL: "medications.sideEffects.categories.general",
};

export interface SideEffectTaxonomyEntry {
  entry: MedicationSideEffectEntry;
  label: string;
  /** True: the entry is refused without a note. */
  noteRequired: boolean;
}

export interface SideEffectTaxonomy {
  set: "general" | "glp1";
  groups: Array<{
    /** A stable id for the UI, not the category its entries are stored under. */
    key: string;
    /** Null: no group header. */
    label: string | null;
    entries: SideEffectTaxonomyEntry[];
  }>;
  severity: Array<{ value: number; label: string }>;
  noteMaxLength: number;
}

export function sideEffectEntryLabel(
  entry: MedicationSideEffectEntry,
  t: Translate,
): string {
  // SCREAMING_SNAKE → camelCase, the shape of the message keys.
  const key = entry
    .toLowerCase()
    .replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());
  return t(`medications.sideEffects.entries.${key}`);
}

export function sideEffectSeverityLabel(
  severity: number,
  t: Translate,
): string {
  const step = SIDE_EFFECT_SEVERITY_LADDER[severity - 1];
  return step ? t(`medications.sideEffects.severity.${step}`) : `${severity}`;
}

/** Which list a medication gets: GLP-1 its own, an injection its site group. */
export function resolveSideEffectTaxonomy(
  medication: { treatmentClass: string; deliveryForm: string },
  t: Translate,
): SideEffectTaxonomy {
  const entries = (codes: readonly MedicationSideEffectEntry[]) =>
    codes.map((entry) => ({
      entry,
      label: sideEffectEntryLabel(entry, t),
      noteRequired: sideEffectNoteRequired(entry),
    }));
  const group = (category: MedicationSideEffectCategory) => ({
    key: category,
    label: t(SIDE_EFFECT_CATEGORY_LABEL_KEYS[category]),
    entries: entries(entriesByCategory(category)),
  });
  const glp1 = medication.treatmentClass === "GLP1";

  return {
    set: glp1 ? "glp1" : "general",
    groups: glp1
      ? GLP1_SIDE_EFFECT_CATEGORIES.map(group)
      : [
          {
            key: "COMMON",
            label: null,
            entries: entries(GENERAL_SIDE_EFFECT_ENTRIES),
          },
          ...(medication.deliveryForm === "INJECTION"
            ? [group("INJECTION_SITE")]
            : []),
        ],
    severity: SIDE_EFFECT_SEVERITY_LADDER.map((_, i) => ({
      value: i + 1,
      label: sideEffectSeverityLabel(i + 1, t),
    })),
    noteMaxLength: SIDE_EFFECT_NOTE_MAX,
  };
}
