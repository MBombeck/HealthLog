/**
 * Side-effect taxonomy (pure module): every entry the log knows, the
 * category it is stored under, and which entries a medication offers.
 *
 * Single source of truth for the entry → category mapping and for the two
 * lists. The GLP-1 list derives from EMA EPAR §4.8 ("Undesirable effects")
 * for tirzepatide / semaglutide / liraglutide / dulaglutide. Every other
 * medication gets the short general list ({@link GENERAL_SIDE_EFFECT_ENTRIES}).
 * `./resolve-taxonomy.ts` puts them into words for the wire; no client keeps
 * a list of its own.
 *
 * The categories:
 *
 *   - GI                — gastrointestinal (very common during titration)
 *   - METABOLIC         — hypo / dehydration / appetite-suppression edges
 *   - INJECTION_SITE    — local-site reactions (EMA "common")
 *   - COGNITIVE         — brain-fog / dizziness / headache / mood / energy (HealthLog
 *                         keeps these on the medication record because
 *                         the user wants the drug-correlation surface;
 *                         the existing MoodEntry stream is independent).
 *   - GLP1_SPECIFIC     — the four drug-mechanism signatures (early
 *                         satiety, gastroparesis-like fullness, taste
 *                         change, gallbladder discomfort).
 *   - GENERAL           — what belongs to no organ system: a skin reaction,
 *                         and OTHER, whose text is the entry's own note.
 *
 * The DB stores `category` denormalised so range / category-filter
 * queries don't need a JOIN, but this module is the authority — the
 * API write path derives the category from the entry instead of
 * trusting the client.
 *
 * Severity is 1-5 Likert. The semantic-label helper returns a
 * locale-agnostic ladder key (`mild` → `verySevere`); the UI maps each
 * key to a translated label.
 */

// The enums entry, not the client: the side-effects form imports this module,
// and the client entry would pull the Prisma runtime into the browser bundle.
import {
  MedicationSideEffectCategory,
  MedicationSideEffectEntry,
} from "@/generated/prisma/enums";

export const SIDE_EFFECT_CATEGORIES: Record<
  MedicationSideEffectEntry,
  MedicationSideEffectCategory
> = {
  // GI (5)
  NAUSEA: "GI",
  VOMITING: "GI",
  DIARRHEA: "GI",
  CONSTIPATION: "GI",
  ABDOMINAL_PAIN: "GI",
  // Metabolic (4)
  HYPOGLYCEMIA_SYMPTOMS: "METABOLIC",
  DEHYDRATION: "METABOLIC",
  ANOREXIA: "METABOLIC",
  ELECTROLYTE_FATIGUE: "METABOLIC",
  // Injection-site (4)
  INJECTION_REDNESS: "INJECTION_SITE",
  INJECTION_SWELLING: "INJECTION_SITE",
  INJECTION_BRUISING: "INJECTION_SITE",
  INJECTION_INDURATION: "INJECTION_SITE",
  // Cognitive (5)
  BRAIN_FOG: "COGNITIVE",
  DIZZINESS: "COGNITIVE",
  LOW_MOOD: "COGNITIVE",
  LOW_ENERGY: "COGNITIVE",
  // Appended to the enum; a client with no code for it filed a headache
  // as DIZZINESS.
  HEADACHE: "COGNITIVE",
  // GLP-1 specific (4)
  EARLY_SATIETY: "GLP1_SPECIFIC",
  GASTROPARESIS_LIKE: "GLP1_SPECIFIC",
  DYSGEUSIA: "GLP1_SPECIFIC",
  GALLBLADDER_DISCOMFORT: "GLP1_SPECIFIC",
  // General (2)
  SKIN_REACTION: "GENERAL",
  OTHER: "GENERAL",
};

/**
 * Every category, in display order, which is also what a GLP-1 medication
 * offers: its five own groups, and GENERAL last, so that what is not among
 * them is not filed as something else. New categories append.
 */
export const SIDE_EFFECT_CATEGORY_ORDER: readonly MedicationSideEffectCategory[] =
  [
    "GI",
    "METABOLIC",
    "INJECTION_SITE",
    "COGNITIVE",
    "GLP1_SPECIFIC",
    "GENERAL",
  ] as const;

/**
 * What every other medication offers, in picker order. One flat list across
 * three stored categories; tiredness is LOW_ENERGY, the code it always had.
 */
export const GENERAL_SIDE_EFFECT_ENTRIES: readonly MedicationSideEffectEntry[] =
  [
    "NAUSEA",
    "VOMITING",
    "DIARRHEA",
    "CONSTIPATION",
    "ABDOMINAL_PAIN",
    "DIZZINESS",
    "LOW_ENERGY",
    "HEADACHE",
    "SKIN_REACTION",
    "OTHER",
  ] as const;

/** The longest note, in UTF-16 code units. */
export const SIDE_EFFECT_NOTE_MAX = 280;

/** OTHER says nothing without its text, so the note is not optional there. */
export function sideEffectNoteRequired(entry: string): boolean {
  return entry === "OTHER";
}

/**
 * Entries grouped under each category in picker-UI order. The order
 * within a category mirrors the EMA EPAR §4.8 listing where one
 * exists, then EMA-derived HealthLog clustering for the rest.
 */
export const SIDE_EFFECT_ENTRIES_BY_CATEGORY: Record<
  MedicationSideEffectCategory,
  readonly MedicationSideEffectEntry[]
> = {
  GI: ["NAUSEA", "VOMITING", "DIARRHEA", "CONSTIPATION", "ABDOMINAL_PAIN"],
  METABOLIC: [
    "HYPOGLYCEMIA_SYMPTOMS",
    "DEHYDRATION",
    "ANOREXIA",
    "ELECTROLYTE_FATIGUE",
  ],
  INJECTION_SITE: [
    "INJECTION_REDNESS",
    "INJECTION_SWELLING",
    "INJECTION_BRUISING",
    "INJECTION_INDURATION",
  ],
  COGNITIVE: ["BRAIN_FOG", "DIZZINESS", "HEADACHE", "LOW_MOOD", "LOW_ENERGY"],
  GLP1_SPECIFIC: [
    "EARLY_SATIETY",
    "GASTROPARESIS_LIKE",
    "DYSGEUSIA",
    "GALLBLADDER_DISCOMFORT",
  ],
  GENERAL: ["SKIN_REACTION", "OTHER"],
} as const;

/** Lookup helper — returns the entries for a category, in picker order. */
export function entriesByCategory(
  category: MedicationSideEffectCategory,
): readonly MedicationSideEffectEntry[] {
  return SIDE_EFFECT_ENTRIES_BY_CATEGORY[category];
}

/**
 * Lookup helper — returns the category for an entry. The API write
 * path uses this instead of trusting a client-supplied category, so a
 * mismatched payload never lands in the DB.
 */
export function categoryForEntry(
  entry: MedicationSideEffectEntry,
): MedicationSideEffectCategory {
  return SIDE_EFFECT_CATEGORIES[entry];
}

/** 1-5 Likert severity scale. */
export type SideEffectSeverity = 1 | 2 | 3 | 4 | 5;

/** Locale-agnostic semantic labels for the severity ladder. */
export type SideEffectSeverityLabel =
  "mild" | "moderate" | "significant" | "severe" | "verySevere";

/**
 * The severity steps in ascending order: step `n` (1 to 5) is the label at
 * `n - 1`, in words at `medications.sideEffects.severity.<label>`.
 */
export const SIDE_EFFECT_SEVERITY_LADDER: readonly SideEffectSeverityLabel[] = [
  "mild",
  "moderate",
  "significant",
  "severe",
  "verySevere",
] as const;

/**
 * Type guard — narrows a raw number into the SideEffectSeverity union.
 * The Zod schema enforces this on the wire; the guard is for code
 * paths that read the persisted integer back.
 */
export function isSideEffectSeverity(
  value: number,
): value is SideEffectSeverity {
  return (
    value === 1 || value === 2 || value === 3 || value === 4 || value === 5
  );
}
