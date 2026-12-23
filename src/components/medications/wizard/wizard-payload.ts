/**
 * v1.5.4 — Medication wizard payload + pure helpers.
 *
 * The wizard is a popup that drives the same eight-step decision in
 * a "one question per breath" cadence. The pure helpers here
 * (state machine, validation gate, request body builder, summary
 * formatter) carry the test surface; the dialog and step components
 * compose them.
 *
 * Step encoding:
 *   1. Name (medication-global)
 *   2. Treatment class / clinical category (medication-global)
 *   3. Dose (medication-global)
 *   4. Course window (medication-global)
 *   5. Cadence (per-schedule)
 *   6. Sub-cadence detail (per-schedule, conditional)
 *   7. Times of day (per-schedule)
 *   8. Schedule list + reminders + summary (medication-global)
 *
 * The visible step counter follows the path the user actually walks
 * for the ACTIVE schedule:
 *
 *   ONE_SHOT_PATH  = [1, 2, 3, 4, 8]       — 5 steps
 *   DAILY_PATH     = [1, 2, 3, 4, 5, 7, 8] — 7 steps
 *   RECURRING_PATH = [1, 2, 3, 4, 5, 6, 7, 8] — 8 steps
 *
 * The mode is set in Step 5: "Einmalig" picks `oneShot`; every other
 * radio picks `recurring`. The cadence kind drives the path between
 * daily (skips Step 6) and the calendar-anchored / rolling shapes.
 *
 * Compose-mode: a medication can hold N parallel schedules. Steps 5-7
 * mutate the schedule at `activeScheduleIndex`; Step 8 surfaces the
 * full list with add / edit / remove actions. The flat
 * `(mode, cadence, subControls, timesOfDay)` fields on the payload
 * mirror the active draft so the step components stay
 * single-schedule-aware. The list-mutating helpers below keep that
 * mirror in sync.
 *
 * Each row in Step 2 maps to a `(treatmentClass, category)` pair that
 * the request body carries. GLP-1-Injektion is the only row that picks
 * `treatmentClass = "GLP1"`; every other row inherits `GENERIC` and
 * differs only on the clinical-category bucket the analytics layer
 * reads. The mapping table is the single source of truth.
 */

import { encodeCadence } from "@/components/medications/scheduling/cadence-picker";
import { dateToIsoString } from "@/components/medications/scheduling/course-window-row";
import {
  type CadenceSubControls,
  type CadenceValue,
  DEFAULT_SUB_CONTROLS,
} from "@/components/medications/scheduling/types";
import {
  type MedicationTreatmentClass,
  type MedicationCategoryValue,
  type MedicationDeliveryForm,
} from "@/lib/validations/medication";
import type { InjectionSiteKey } from "@/lib/medications/injection-sites";
import type { ScheduleInput } from "@/lib/medications/schedule-input";
import { parseUnitsPerDoseInput } from "@/lib/medications/units-per-dose";

import { validateStep } from "./wizard-step-gate";
import {
  draftTimes,
  encodeScheduleDraft,
  hydrateScheduleDraft,
  rruleInterval,
  sortTimes,
  type StoredDraft,
} from "./wizard-schedule";
import {
  EMPTY_EXTRAS,
  extrasBody,
  hydrateExtras,
  type ExtrasBody,
  type ExtrasInitial,
  type WizardExtras,
} from "./wizard-extras";
import type { DoseWindowEntry } from "@/components/medications/scheduling/dose-window";
import { changedFields } from "@/lib/api/changed-fields";
import { dayKeyAsUtcMidnight } from "@/lib/tz/date-only";
import { DEFAULT_TIMEZONE, userDayKey } from "@/lib/tz/format";

// ────────────────────────────────────────────────────────────────────
// Step 2 — treatment-class taxonomy
// ────────────────────────────────────────────────────────────────────

/**
 * Step 2 row identifiers. Distinct from `MedicationCategoryValue` so a
 * single picker row can map onto the orthogonal `(treatmentClass,
 * category)` pair the schema persists.
 */
export type WizardTreatmentRow =
  | "bloodPressure"
  | "diabetes"
  | "hormone"
  | "glp1"
  | "painRelief"
  | "allergy"
  | "vitamin"
  | "supplement"
  | "antibiotic"
  | "mentalHealth"
  | "thyroid"
  | "digestive"
  | "skin"
  | "sleepAid"
  | "other";

/**
 * The taxonomy rows in their visible order (D-1 §3 Step 2): Blutdruck ·
 * Diabetes · Hormone · GLP-1-Injektion · Schmerz · Allergie · Vitamine ·
 * Nahrungsergänzung · Antibiotikum · Psychische Gesundheit · Schilddrüse ·
 * Verdauung · Haut · Schlafmittel · Sonstiges. v1.39.4 gave every stored
 * category a row; before, a thyroid, digestive, skin or sleep-aid
 * medication hydrated as
 * "Sonstiges" and an edit saved it back as OTHER.
 */
export const WIZARD_TREATMENT_ROWS: readonly WizardTreatmentRow[] = [
  "bloodPressure",
  "diabetes",
  "hormone",
  "glp1",
  "painRelief",
  "allergy",
  "vitamin",
  "supplement",
  "antibiotic",
  "mentalHealth",
  "thyroid",
  "digestive",
  "skin",
  "sleepAid",
  "other",
];

/**
 * Mapping table: Step 2 row → `(treatmentClass, category)` pair the
 * request body carries. GLP-1 is the only row that bends the Prisma
 * treatment-class enum; every other row inherits `GENERIC`.
 */
export const WIZARD_TREATMENT_MAPPING: Record<
  WizardTreatmentRow,
  {
    treatmentClass: MedicationTreatmentClass;
    category: MedicationCategoryValue;
  }
> = {
  bloodPressure: { treatmentClass: "GENERIC", category: "BLOOD_PRESSURE" },
  diabetes: { treatmentClass: "GENERIC", category: "DIABETES" },
  hormone: { treatmentClass: "GENERIC", category: "HORMONE" },
  glp1: { treatmentClass: "GLP1", category: "OTHER" },
  painRelief: { treatmentClass: "GENERIC", category: "PAIN_RELIEF" },
  allergy: { treatmentClass: "GENERIC", category: "ALLERGY" },
  vitamin: { treatmentClass: "GENERIC", category: "VITAMIN" },
  supplement: { treatmentClass: "GENERIC", category: "SUPPLEMENT" },
  antibiotic: { treatmentClass: "GENERIC", category: "ANTIBIOTIC" },
  mentalHealth: { treatmentClass: "GENERIC", category: "MENTAL_HEALTH" },
  thyroid: { treatmentClass: "GENERIC", category: "THYROID" },
  digestive: { treatmentClass: "GENERIC", category: "DIGESTIVE" },
  skin: { treatmentClass: "GENERIC", category: "SKIN" },
  sleepAid: { treatmentClass: "GENERIC", category: "SLEEP_AID" },
  other: { treatmentClass: "GENERIC", category: "OTHER" },
};

/**
 * Reverse-map a `(treatmentClass, category)` pair onto the Step 2 row
 * the wizard pre-selects on edit. GLP-1 takes priority (a GLP-1
 * medication is a GLP-1 row regardless of the side-table value).
 * Unknown categories fall back to "other".
 */
export function rowFromTreatment(
  treatmentClass: string | undefined,
  category: string | undefined,
): WizardTreatmentRow {
  if (treatmentClass === "GLP1") return "glp1";
  switch (category) {
    case "BLOOD_PRESSURE":
      return "bloodPressure";
    case "DIABETES":
      return "diabetes";
    case "HORMONE":
      return "hormone";
    case "PAIN_RELIEF":
      return "painRelief";
    case "ALLERGY":
      return "allergy";
    case "VITAMIN":
      return "vitamin";
    case "SUPPLEMENT":
      return "supplement";
    case "ANTIBIOTIC":
      return "antibiotic";
    case "MENTAL_HEALTH":
      return "mentalHealth";
    case "THYROID":
      return "thyroid";
    case "DIGESTIVE":
      return "digestive";
    case "SKIN":
      return "skin";
    case "SLEEP_AID":
      return "sleepAid";
    default:
      return "other";
  }
}

/**
 * v1.40 (#1041) — the custom category an edit hydrates to. A GLP-1
 * medication is the GLP-1 row whatever its category says, as above.
 */
function customCategoryKeyOf(
  treatmentClass: string | undefined,
  category: string | undefined,
): string | null {
  return treatmentClass !== "GLP1" && category?.startsWith("custom:")
    ? category
    : null;
}

// ────────────────────────────────────────────────────────────────────
// Wizard payload + per-schedule draft
// ────────────────────────────────────────────────────────────────────

/**
 * One schedule under construction inside the wizard. A medication can
 * hold N parallel drafts (e.g. short-acting insulin to meals + a
 * long-acting evening dose on the same medication).
 */
export interface ScheduleDraft {
  mode: "oneShot" | "recurring" | "asNeeded" | null;
  cadence: CadenceValue;
  subControls: CadenceSubControls;
  timesOfDay: string[];
  /**
   * #219 — per-schedule dose override (empty = inherit the medication
   * `dose`). Lets a "1-0.5-0.5" split ride ONE medication with three
   * schedules at different doses instead of three separate drugs.
   */
  dose?: string;
  /**
   * #219 — per-schedule units-consumed-per-dose (empty = inherit the
   * medication `unitsPerDose`). Decrements the right tablet count for a
   * morning-whole / noon-half plan. Holds what the editor shows: a button
   * value ("0.5") or the text typed into the Other field ("1,5", "1 1/2"),
   * read by `parseUnitsPerDoseInput` when the body is built.
   */
  unitsPerDose?: string;
  /**
   * v1.15.18 — per-dose explicit on-time windows. One entry per dose
   * time the user widened beyond the symmetric ±1h default; a time with
   * no entry keeps the default band. Empty when every dose uses the
   * default (the wire then omits / sends `[]`, leaving the column NULL).
   */
  doseWindows?: DoseWindowEntry[];
  /** The stored schedule an edit opened this draft from; absent on create. */
  stored?: StoredDraft;
}

/**
 * The wizard's working state. The cadence + sub-controls mirror the
 * picker primitives; the treatment row collapses Step 2's
 * `(treatmentClass, category)` decision into a single value the
 * mapping table re-expands at submit time.
 *
 * Steps 1-4 + 8 are medication-global. Steps 5-7 edit the schedule
 * at `activeScheduleIndex`. The flat `(mode, cadence, subControls,
 * timesOfDay)` fields mirror the active draft so the step components
 * stay single-schedule-aware; the list-mutating helpers below keep
 * the mirror in sync.
 */
export interface WizardPayload extends WizardExtras {
  name: string;
  doseAmount: string;
  doseUnit: string;
  treatmentRow: WizardTreatmentRow | null;
  /**
   * v1.40 (#1041) — one of the person's own categories, picked from the
   * custom rows under the built-in ones. Set together with `treatmentRow:
   * "other"` (the treatment class a custom category files under); null when
   * a built-in row is picked.
   */
  customCategoryKey?: string | null;
  /**
   * v1.6.0 — route of administration. Drives the injection-site
   * rotation preview (shown when `INJECTION`) and, paired with
   * `mode === "oneShot"`, the one-time-injection shape. Defaults to
   * `ORAL`; the GLP-1 treatment row nudges it to `INJECTION` on
   * selection so the common case needs no extra tap.
   */
  deliveryForm: MedicationDeliveryForm;
  /**
   * v1.6.0 — doses per pen / vial for inventory math. Empty string =
   * inventory tracking off (maps to `undefined` / NULL on the wire).
   */
  dosesPerUnit: string;
  /**
   * v1.16.10 — inventory units one dose consumes (2 × 2 mg tablets for
   * a 4 mg dose). A button value or the text typed into the Other field
   * ("1,5", "1 1/2", #1034), read by `parseUnitsPerDoseInput`.
   */
  unitsPerDose: string;
  /**
   * v1.8.5 — per-medication injection-site tracking opt-in. Only
   * surfaced in Step 3 when `deliveryForm === "INJECTION"`. Default
   * false (opt-in). Toggling it off clears `allowedInjectionSites`.
   */
  trackInjectionSites: boolean;
  /**
   * v1.8.5 — per-medication allowed / preferred injection sites. Empty =
   * no restriction (every site offered). Only meaningful when
   * `trackInjectionSites` is true.
   */
  allowedInjectionSites: InjectionSiteKey[];
  /** Set in Step 5 — mirrors `schedules[activeScheduleIndex].mode`. */
  mode: "oneShot" | "recurring" | "asNeeded" | null;
  /** Mirrors `schedules[activeScheduleIndex].cadence`. */
  cadence: CadenceValue;
  /** Mirrors `schedules[activeScheduleIndex].subControls`. */
  subControls: CadenceSubControls;
  /** Mirrors `schedules[activeScheduleIndex].timesOfDay`. */
  timesOfDay: string[];
  /**
   * #219 — mirrors `schedules[activeScheduleIndex].dose`. The per-slot
   * dose + units inputs on Step 7 read + write these flat slots; the
   * active-draft helpers keep them in sync with the schedule list. Empty
   * string = inherit the medication-level value.
   */
  scheduleDose: string;
  /** #219 — mirrors `schedules[activeScheduleIndex].unitsPerDose`. */
  scheduleUnitsPerDose: string;
  /**
   * v1.15.18 — mirrors `schedules[activeScheduleIndex].doseWindows`. The
   * per-dose window editor in Step 7 reads + writes this flat slot; the
   * active-draft helpers keep it in sync with the schedule list.
   */
  doseWindows: DoseWindowEntry[];
  startsOn: Date | null;
  /**
   * What the stored medication does not name (a start date, a plan, an amount
   * beside a dose in words), so an edit may leave it so.
   */
  optional?: { start: boolean; plan: boolean; amount: boolean };
  /**
   * The end the person chose. A one-time dose ends on its start date, which
   * the body says (`buildCreateBody`); this value then waits unused.
   */
  endsOn: Date | null;
  notificationsEnabled: boolean;
  /**
   * v1.39.1 (#1033) — intake tracking. Off keeps the medication, dose and
   * schedule as a record: nothing due, no reminders, no adherence.
   */
  trackIntake: boolean;
  /**
   * v1.42.2 — record each scheduled dose as taken automatically once its
   * time has passed. No reminder is sent while it is on.
   */
  autoMarkTaken: boolean;
  /** Every parallel schedule under construction. Always >= 1 entry. */
  schedules: ScheduleDraft[];
  /** Which schedule Steps 5-7 currently edit. */
  activeScheduleIndex: number;
}

/** Default draft for a fresh schedule slot. */
export function emptyScheduleDraft(): ScheduleDraft {
  return {
    mode: null,
    cadence: encodeCadence("daily", DEFAULT_SUB_CONTROLS),
    subControls: { ...DEFAULT_SUB_CONTROLS },
    timesOfDay: ["08:00"],
  };
}

/** Defaults for a fresh wizard; it starts today in the profile zone `tz`. */
export function emptyWizardPayload(tz = DEFAULT_TIMEZONE): WizardPayload {
  const draft = emptyScheduleDraft();
  return {
    name: "",
    doseAmount: "",
    doseUnit: "mg",
    treatmentRow: null,
    deliveryForm: "ORAL",
    dosesPerUnit: "",
    unitsPerDose: "1",
    trackInjectionSites: false,
    allowedInjectionSites: [],
    mode: draft.mode,
    cadence: draft.cadence,
    subControls: draft.subControls,
    timesOfDay: draft.timesOfDay,
    scheduleDose: draft.dose ?? "",
    scheduleUnitsPerDose: draft.unitsPerDose ?? "",
    doseWindows: draft.doseWindows ?? [],
    startsOn: dayKeyAsUtcMidnight(userDayKey(new Date(), tz)),
    endsOn: null,
    notificationsEnabled: true,
    trackIntake: true,
    autoMarkTaken: false,
    ...EMPTY_EXTRAS,
    schedules: [draft],
    activeScheduleIndex: 0,
  };
}

// ────────────────────────────────────────────────────────────────────
// Active-draft mirror helpers
// ────────────────────────────────────────────────────────────────────

/**
 * Project the flat per-schedule fields onto the schedule slot at
 * `activeScheduleIndex`. Pure — returns a new payload with the
 * updated schedules array.
 */
export function commitActiveDraft(payload: WizardPayload): WizardPayload {
  const idx = payload.activeScheduleIndex;
  if (idx < 0 || idx >= payload.schedules.length) return payload;
  const current = payload.schedules[idx];
  const next: ScheduleDraft = {
    ...current,
    mode: payload.mode,
    cadence: payload.cadence,
    subControls: payload.subControls,
    timesOfDay: payload.timesOfDay,
    // #219 — project the per-slot dose / units flat mirror onto the draft.
    // Empty string collapses to undefined so the encode path omits the
    // field and the schedule inherits the medication-level value.
    dose: payload.scheduleDose.trim() === "" ? undefined : payload.scheduleDose,
    unitsPerDose:
      payload.scheduleUnitsPerDose.trim() === ""
        ? undefined
        : payload.scheduleUnitsPerDose,
    doseWindows: payload.doseWindows,
  };
  const schedules = payload.schedules.slice();
  schedules[idx] = next;
  return { ...payload, schedules };
}

/**
 * Pull the schedule slot at `index` onto the flat mirror fields and
 * set `activeScheduleIndex`. Used when Step 8 routes the user into a
 * Bearbeiten action.
 */
export function setActiveSchedule(
  payload: WizardPayload,
  index: number,
): WizardPayload {
  if (index < 0 || index >= payload.schedules.length) return payload;
  const draft = payload.schedules[index];
  return {
    ...payload,
    activeScheduleIndex: index,
    mode: draft.mode,
    cadence: draft.cadence,
    subControls: draft.subControls,
    timesOfDay: draft.timesOfDay,
    scheduleDose: draft.dose ?? "",
    scheduleUnitsPerDose: draft.unitsPerDose ?? "",
    doseWindows: draft.doseWindows ?? [],
  };
}

/**
 * Append a fresh empty schedule to the list, commit the currently
 * active draft so its in-flight edits are not lost, and land the
 * active pointer on the new slot.
 */
export function addSchedule(payload: WizardPayload): WizardPayload {
  const committed = commitActiveDraft(payload);
  const schedules = [...committed.schedules, emptyScheduleDraft()];
  return setActiveSchedule({ ...committed, schedules }, schedules.length - 1);
}

/**
 * Remove the schedule at `index`. Refuses when only one schedule
 * remains — a medication must carry at least one. The active pointer
 * clamps into the new list bounds and the flat mirror re-syncs.
 */
export function removeSchedule(
  payload: WizardPayload,
  index: number,
): WizardPayload {
  if (payload.schedules.length <= 1) return payload;
  if (index < 0 || index >= payload.schedules.length) return payload;
  const schedules = payload.schedules.filter((_, i) => i !== index);
  return setActiveSchedule(
    { ...payload, schedules },
    Math.min(payload.activeScheduleIndex, schedules.length - 1),
  );
}

// ────────────────────────────────────────────────────────────────────
// Path table — visible step counter
// ────────────────────────────────────────────────────────────────────

const ONE_SHOT_PATH: readonly number[] = [1, 2, 3, 4, 8];
/**
 * v1.16.11 — as-needed (PRN) walks the one-shot shape: picking
 * "Bei Bedarf" in Step 5 skips the sub-cadence + times steps entirely
 * (an as-needed medication carries no schedule), landing on the
 * summary. The dose step stays — dose text + unitsPerDose still feed
 * inventory consumption.
 */
const AS_NEEDED_PATH: readonly number[] = [1, 2, 3, 4, 8];
const DAILY_PATH: readonly number[] = [1, 2, 3, 4, 5, 7, 8];
/** No plan stored and none picked: Step 5 offers one, nothing has a time. */
const NO_PLAN_PATH: readonly number[] = [1, 2, 3, 4, 5, 8];
const RECURRING_PATH: readonly number[] = [1, 2, 3, 4, 5, 6, 7, 8];
/** Cadences Step 6 has nothing to ask about. */
const WITHOUT_DETAIL: ReadonlySet<CadenceValue["kind"]> = new Set([
  "daily",
  "everyNMonths",
  "yearly",
  "custom",
]);

/**
 * The ordered list of raw step numbers for the active mode + cadence: the
 * path the user actually walks.
 *
 * The mode is set in Step 5. Before that, the wizard renders the
 * recurring path so the displayed counter stays monotone.
 */
export function progressIndices(
  mode: WizardPayload["mode"],
  cadenceKind: CadenceValue["kind"],
  planOptional = false,
): readonly number[] {
  if (mode === null && planOptional) return NO_PLAN_PATH;
  if (mode === "oneShot") return ONE_SHOT_PATH;
  if (mode === "asNeeded") return AS_NEEDED_PATH;
  if (mode === "recurring" && WITHOUT_DETAIL.has(cadenceKind)) {
    return DAILY_PATH;
  }
  return RECURRING_PATH;
}

// The per-step gate lives in `./wizard-step-gate.ts`.
export { stepBlocker, validateStep } from "./wizard-step-gate";

// ────────────────────────────────────────────────────────────────────
// firstInvalidIndex — multi-step forward lookahead
// ────────────────────────────────────────────────────────────────────

/**
 * Walks `stepList` from `fromIndex` (inclusive) and returns the index of
 * the first slot whose `validateStep` gate fails, or `stepList.length`
 * when every slot from `fromIndex` onward validates.
 *
 * This generalises the single-step `canContinue` gate
 * (`validateStep(payload, step)`) into the forward-jump lookahead the
 * dot stepper uses: a forward jump to path-index `j` is allowed iff
 * `firstInvalidIndex(payload, stepList, i) >= j` — i.e. every gate
 * between the current slot `i` and the target `j` passes. The dot
 * stepper reuses the same value as its `reachableUntil` ceiling so the
 * gate and the visual reachability never drift.
 *
 * Pure: reuses `validateStep` verbatim, no new validation logic.
 */
export function firstInvalidIndex(
  payload: WizardPayload,
  stepList: readonly number[],
  fromIndex: number,
): number {
  for (let k = Math.max(0, fromIndex); k < stepList.length; k++) {
    if (!validateStep(payload, stepList[k])) return k;
  }
  return stepList.length;
}

// ────────────────────────────────────────────────────────────────────
// buildCreateBody — POST /api/medications request body
// ────────────────────────────────────────────────────────────────────

export interface CreateMedicationBody extends ExtrasBody {
  name: string;
  dose: string;
  /** A built-in value or the key of one of the person's own categories. */
  category: MedicationCategoryValue | `custom:${string}`;
  treatmentClass: MedicationTreatmentClass;
  /** v1.6.0 — route of administration (ORAL | INJECTION | OTHER). */
  deliveryForm: MedicationDeliveryForm;
  /** v1.6.0 — doses per pen / vial. Omitted when inventory is off. */
  dosesPerUnit?: number;
  /** v1.16.10 — inventory units per dose. Omitted at the default 1. */
  unitsPerDose?: number;
  /** v1.8.5 — injection-site tracking opt-in. Omitted for non-injections. */
  trackInjectionSites?: boolean;
  /** v1.8.5 — per-medication allowed sites. Omitted for non-injections. */
  allowedInjectionSites?: InjectionSiteKey[];
  notificationsEnabled: boolean;
  startsOn?: string;
  endsOn?: string;
  oneShot: boolean;
  /**
   * v1.16.11 (#316) — as-needed (PRN) medication. True emits an EMPTY
   * `schedules` array (the route 422s on any entry alongside the flag).
   */
  asNeeded: boolean;
  /**
   * v1.39.1 (#1033) — intake tracking. An as-needed medication always
   * tracks intake.
   */
  trackIntake: boolean;
  /**
   * v1.42.2 — auto-mark-taken. Off for as-needed.
   */
  autoMarkTaken: boolean;
  schedules: ScheduleInput[];
}

function composeDose(amount: string, unit: string): string {
  const a = amount.trim();
  const u = unit.trim();
  if (!a) return u;
  if (!u) return a;
  return `${a} ${u}`;
}

/**
 * Map a wizard payload onto the `POST /api/medications` body. The
 * route still requires the legacy `windowStart` / `windowEnd` pair for
 * the v1.5.x dual-write window; we derive them from the times.
 *
 * The treatment row drives both `treatmentClass` and `category` through
 * the mapping table. The route writes `category` to the side-table.
 *
 * Compose-mode: every entry in `payload.schedules` lands in the body's
 * `schedules` array. The active draft is committed first so any
 * in-flight edits flow into the encoded entry.
 *
 * For one-shot medications the wizard collapses to a single schedule;
 * recurrence fields are suppressed across the board and the route
 * normalises `endsOn` to equal `startsOn`.
 *
 * A draft with no mode picked is not a plan, so it is never an entry. A stored
 * as-needed slot stays a slot when nothing scheduled is left beside it: an
 * as-needed medication has none, and the slot's own dose and label would go.
 */
export function buildCreateBody(payload: WizardPayload): CreateMedicationBody {
  const committed = commitActiveDraft(payload);
  const dose = composeDose(committed.doseAmount, committed.doseUnit);
  const mapping =
    committed.treatmentRow !== null
      ? WIZARD_TREATMENT_MAPPING[committed.treatmentRow]
      : WIZARD_TREATMENT_MAPPING.other;

  // A one-shot medication carries exactly one schedule with no
  // recurrence. We honour the active draft (it carries the times the
  // user picked); the route enforces the one-schedule invariant.
  // v1.16.11 — an as-needed medication carries NO schedule at all; the
  // wizard clears the list client-side (the server 422s otherwise).
  const isOneShot = committed.mode === "oneShot";
  // #219 — an as-needed slot only flips the WHOLE-medication asNeeded flag
  // (zero schedules, never due / scored) when EVERY draft is as-needed. When
  // an as-needed draft sits alongside scheduled ones it is emitted as a PRN
  // schedule on the same medication (see `encodeScheduleDraft`), so a
  // scheduled plan can carry an as-needed extra dose without a second drug.
  const hasScheduledDraft = committed.schedules.some(
    (d) => d.mode !== "asNeeded",
  );
  const keepsStoredSlot = committed.schedules.some(
    (d) => d.stored?.mode === "asNeeded",
  );
  const isAsNeeded = !isOneShot && !hasScheduledDraft && !keepsStoredSlot;
  const draftsToEmit = isAsNeeded
    ? []
    : isOneShot
      ? [
          committed.schedules[committed.activeScheduleIndex] ??
            committed.schedules[0],
        ]
      : committed.schedules.filter((d) => d.mode !== null);

  const parsedDosesPerUnit = Number.parseInt(committed.dosesPerUnit, 10);
  // #1034 — the shared reader, not `parseFloat`: "1,5" is 1.5 (parseFloat
  // reads 1), "1 1/2" and "1½" are 1.5, and a value the server would
  // refuse is null. Step 3 cannot be left while it is null.
  const parsedUnitsPerDose = parseUnitsPerDoseInput(committed.unitsPerDose);
  // v1.40 — a custom row files under the person's own category with the
  // generic treatment class, like the built-in Other row.
  const customCategoryKey = committed.customCategoryKey ?? null;
  const body: CreateMedicationBody = {
    name: committed.name.trim(),
    dose,
    category: (customCategoryKey ??
      mapping.category) as CreateMedicationBody["category"],
    treatmentClass: customCategoryKey ? "GENERIC" : mapping.treatmentClass,
    deliveryForm: committed.deliveryForm,
    ...(Number.isFinite(parsedDosesPerUnit) &&
      parsedDosesPerUnit >= 1 && {
        dosesPerUnit: parsedDosesPerUnit,
      }),
    // v1.16.10 — always sent when valid (an edit back to 1 must reach
    // the server; the create default matches the schema default).
    ...(parsedUnitsPerDose !== null && {
      unitsPerDose: parsedUnitsPerDose,
    }),
    // v1.8.5 — injection-site tracking is only meaningful for an
    // INJECTION delivery form. The list goes with the switch: switching
    // tracking off empties it (Step 3), and an edit has to say so.
    ...(committed.deliveryForm === "INJECTION" && {
      trackInjectionSites: committed.trackInjectionSites,
      allowedInjectionSites: committed.allowedInjectionSites,
    }),
    notificationsEnabled: committed.notificationsEnabled,
    oneShot: isOneShot,
    asNeeded: isAsNeeded,
    // Turning a medication into an as-needed one means doses will be
    // logged, so it tracks intake again.
    trackIntake: isAsNeeded ? true : committed.trackIntake,
    // An as-needed medication has no slot to record.
    autoMarkTaken: isAsNeeded ? false : committed.autoMarkTaken,
    ...extrasBody(committed),
    schedules: draftsToEmit.map((draft) =>
      encodeScheduleDraft(draft, isOneShot),
    ),
  };
  if (committed.startsOn) {
    body.startsOn = dateToIsoString(committed.startsOn);
  }
  if (isOneShot && committed.startsOn) {
    body.endsOn = dateToIsoString(committed.startsOn);
  } else if (committed.endsOn) {
    body.endsOn = dateToIsoString(committed.endsOn);
  }
  return body;
}

/** What an edit can empty: the update takes `null` for these. */
const CLEARABLE = ["endsOn", "dosesPerUnit", "note", "leafletUrl"] as const;

export type EditMedicationBody = ReturnType<
  typeof changedFields<CreateMedicationBody, (typeof CLEARABLE)[number]>
>;

/**
 * The `PUT` body of an edit: what the person changed since the wizard opened
 * with `seed`. A stored value the wizard shows in its own terms (a dose
 * without a unit, a category it has no row for, a medication with no start
 * date) is therefore only written when the person changed it. Fields that
 * mean something only together go together:
 *
 *  - the category and the treatment class are one choice;
 *  - a plan (schedules, one-time, as needed) names `trackIntake`, or the
 *    server keeps the schedule of a medication kept as a record;
 *  - `oneShot` needs its start date.
 */
export function buildEditBody(
  seed: WizardPayload,
  payload: WizardPayload,
): EditMedicationBody {
  const after = buildCreateBody(payload);
  const body = changedFields(buildCreateBody(seed), after, CLEARABLE);
  if (body.category !== undefined || body.treatmentClass !== undefined) {
    body.category = after.category;
    body.treatmentClass = after.treatmentClass;
  }
  if (body.oneShot && after.startsOn) body.startsOn = after.startsOn;
  if (
    body.schedules !== undefined ||
    body.oneShot !== undefined ||
    body.asNeeded !== undefined
  ) {
    body.trackIntake = after.trackIntake;
  }
  return body;
}

// ────────────────────────────────────────────────────────────────────
// summariseCadence — plain-language Step 8 line
// ────────────────────────────────────────────────────────────────────

const EVERY_N_DAYS_RE = /^FREQ=DAILY(;INTERVAL=\d+)?$/;

/** The phrase of a stored rule the wizard's own cadences cannot say. */
function customCadencePhrase(
  rrule: string,
  t: (key: string, params?: Record<string, string | number>) => string,
): string {
  return EVERY_N_DAYS_RE.test(rrule)
    ? t("measurementReminders.cadence.everyNDays", {
        days: rruleInterval(rrule),
      })
    : t("measurementReminders.cadence.custom");
}

function summaryKeyForDraft(
  mode: WizardPayload["mode"],
  cadence: CadenceValue,
  sub: CadenceSubControls,
): string {
  if (mode === "oneShot") return "oneShot";
  if (mode === "asNeeded") return "asNeeded";
  switch (cadence.kind) {
    case "daily":
      return "daily";
    case "weekdays":
      return "weekdays";
    case "everyNWeeks":
      return sub.intervalWeeks === 2 ? "biweekly" : "everyNWeeks";
    case "monthly":
      return "monthly";
    case "everyNMonths":
      return sub.intervalMonths === 3 ? "quarterly" : "everyNMonths";
    case "yearly":
      return "yearly";
    case "rolling":
      return "rolling";
    default:
      return "oneShot";
  }
}

function weekdaysDetail(
  tokens: readonly string[],
  t: (key: string, params?: Record<string, string | number>) => string,
): string {
  if (tokens.length === 0) return "";
  const names = tokens
    .map((tok) =>
      t(`medications.scheduling.cadence.weekdays.long.${tok.toLowerCase()}`),
    )
    .filter(Boolean);
  if (names.length === 0) return "";
  return t("medications.wizard.summary.weekdaysDetail", {
    days: names.join(", "),
  });
}

/**
 * The cadence-bearing slice both {@link WizardPayload} and
 * {@link ScheduleDraft} share. Summary helpers only ever read these three
 * fields, so the cadence-line builder below stays draft/payload-agnostic.
 */
type CadenceShape = Pick<ScheduleDraft, "mode" | "cadence" | "subControls">;

/**
 * The interpolation count the cadence summary keys read. `everyNWeeks`
 * surfaces the week interval, `everyNMonths` the month interval, `rolling`
 * the day interval; everything else leaves it at zero. Extracted so the
 * medication-wide and per-schedule summaries can't drift apart.
 */
function cadenceInterpolationN(shape: CadenceShape): number {
  if (shape.cadence.kind === "everyNWeeks")
    return shape.subControls.intervalWeeks;
  if (shape.cadence.kind === "everyNMonths")
    return shape.subControls.intervalMonths;
  if (shape.cadence.kind === "rolling")
    return shape.cadence.rollingIntervalDays ?? 0;
  return 0;
}

/**
 * The trailing detail clause appended to a cadence phrase (the weekday
 * list or the day-of-month). Empty for one-shot doses and for cadences
 * that carry no extra detail.
 */
function cadenceDetailPhrase(
  shape: CadenceShape,
  t: (key: string, params?: Record<string, string | number>) => string,
): string {
  if (shape.mode === "oneShot") return "";
  switch (shape.cadence.kind) {
    case "weekdays":
      return weekdaysDetail(shape.subControls.weekdays, t);
    case "everyNWeeks":
      return weekdaysDetail(shape.subControls.weekdays, t);
    case "monthly":
      return t("medications.wizard.summary.dayOfMonthDetail", {
        day: shape.subControls.dayOfMonth,
      });
    default:
      return "";
  }
}

/**
 * The full cadence line — phrase (`every N weeks`, `daily`, …) plus its
 * detail clause. Both {@link summariseCadence} and
 * {@link summariseScheduleDraft} build their first segment from this so
 * the two summaries render byte-identical cadence text.
 */
export function cadenceLineFor(
  shape: CadenceShape,
  t: (key: string, params?: Record<string, string | number>) => string,
): string {
  const { cadence } = shape;
  if (shape.mode === null) return t("medications.detail.cadence.noSchedule");
  if (
    cadence.kind === "custom" &&
    shape.mode !== "oneShot" &&
    shape.mode !== "asNeeded"
  ) {
    return customCadencePhrase(cadence.rrule ?? "", t);
  }
  const cadenceKey = summaryKeyForDraft(shape.mode, cadence, shape.subControls);
  const cadencePhrase = t(`medications.wizard.summary.cadence.${cadenceKey}`, {
    n: cadenceInterpolationN(shape),
  });
  return cadencePhrase + cadenceDetailPhrase(shape, t);
}

/** The times a recurring plan is due at; nothing for any other. */
function timesPhraseFor(
  draft: CadenceShape & Pick<ScheduleDraft, "timesOfDay">,
  t: (key: string, params?: Record<string, string | number>) => string,
  wallTime: (hhmm: string) => string,
): string {
  if (draft.mode !== "recurring" || draft.timesOfDay.length === 0) return "";
  return t("medications.wizard.summary.times", {
    times: draftTimes(draft).map(wallTime).join(", "),
  });
}

/**
 * Plain-language summary for Step 8. The `t` callback is passed in so
 * the helper stays pure (no React hook coupling).
 */
export function summariseCadence(
  payload: WizardPayload,
  t: (key: string, params?: Record<string, string | number>) => string,
  // UI callers pass `useFormatters().date` / `.wallTime` (locale, hour cycle);
  // the defaults keep the helper pure for non-React callers.
  formatDate: (d: Date) => string = dateToIsoString,
  wallTime: (hhmm: string) => string = (hhmm) => hhmm,
): string {
  const cadenceLine = cadenceLineFor(payload, t);
  if (payload.mode === null) return cadenceLine;
  const timesPhrase = timesPhraseFor(payload, t, wallTime);
  const startPhrase = payload.startsOn
    ? t("medications.wizard.summary.startsOn", {
        date: formatDate(payload.startsOn),
      })
    : "";
  const endPhrase =
    payload.mode === "oneShot"
      ? ""
      : payload.endsOn
        ? t("medications.wizard.summary.endsOn", {
            date: formatDate(payload.endsOn),
          })
        : t("medications.wizard.summary.noEndDate");
  return [cadenceLine, timesPhrase, startPhrase, endPhrase]
    .filter(Boolean)
    .join(", ");
}

/**
 * Per-schedule summary the Step 8 list cards render. Skips the
 * course-window phrases (those are medication-global and only need to
 * render once on the summary block at the top of Step 8).
 */
export function summariseScheduleDraft(
  draft: ScheduleDraft,
  t: (key: string, params?: Record<string, string | number>) => string,
  wallTime: (hhmm: string) => string = (hhmm) => hhmm,
): string {
  return [cadenceLineFor(draft, t), timesPhraseFor(draft, t, wallTime)]
    .filter(Boolean)
    .join(", ");
}

// ────────────────────────────────────────────────────────────────────
// Hydration — edit-path payload from an existing medication
// ────────────────────────────────────────────────────────────────────

/**
 * Snapshot of a medication's persisted state, as the list page passes
 * it to `<MedicationWizardDialog mode="edit">`. Schedules carry both
 * the v1.5 cadence fields and the legacy `(daysOfWeek, intervalWeeks)`
 * pair so the bridge can hydrate older medications cleanly.
 */
export interface MedicationPayload extends ExtrasInitial {
  id: string;
  name: string;
  dose: string;
  category: string;
  /** v1.40 — the label of a custom category; null for a built-in one. */
  categoryLabel?: string | null;
  treatmentClass?: string;
  /** v1.6.0 — route of administration. Defaults to ORAL when absent. */
  deliveryForm?: string;
  /** v1.6.0 — doses per pen / vial. NULL = inventory tracking off. */
  dosesPerUnit?: number | null;
  /** v1.16.10 — inventory units per dose (default 1). */
  unitsPerDose?: number | null;
  /** v1.8.5 — injection-site tracking opt-in. */
  trackInjectionSites?: boolean;
  /** v1.8.5 — per-medication allowed / preferred injection sites. */
  allowedInjectionSites?: string[];
  notificationsEnabled: boolean;
  startsOn: Date | null;
  endsOn: Date | null;
  oneShot: boolean;
  /** v1.16.11 — as-needed (PRN) flag; hydrates the "Bei Bedarf" mode. */
  asNeeded?: boolean;
  /** v1.39.1 (#1033) — intake tracking; absent = tracked. */
  trackIntake?: boolean;
  /** v1.42.2 — auto-mark-taken; absent = off. */
  autoMarkTaken?: boolean;
  schedules: ScheduleInput[];
}

/** Coerce a persisted `deliveryForm` string onto the closed enum. */
function normaliseDeliveryForm(
  value: string | undefined,
): MedicationDeliveryForm {
  return value === "INJECTION" || value === "OTHER" ? value : "ORAL";
}

const DOSE_EXPR_RE = /^\s*(\d+(?:[.,]\d+)?)\s*(.*)$/;

/** Try to split "5 mg" into ["5", "mg"]; falls back to ["", input]. */
function parseDoseExpression(input: string): { amount: string; unit: string } {
  const match = DOSE_EXPR_RE.exec(input.trim());
  if (!match) return { amount: "", unit: input.trim() };
  const amount = match[1] ?? "";
  const unit = (match[2] ?? "").trim();
  return { amount, unit };
}

/**
 * Hydrate a `WizardPayload` from a medication snapshot. Every schedule
 * on the snapshot lands as its own `ScheduleDraft` so compose-mode
 * surfaces the full list on the edit path. The flat mirror points at
 * the first draft so the step components stay coherent.
 *
 * The legacy bridge (`inferCadenceFromLegacy`) infers a cadence from
 * the `(daysOfWeek, intervalWeeks)` pair when the v1.5 `rrule` /
 * `rollingIntervalDays` fields are absent.
 */
export function hydrateWizardPayload(
  initial: MedicationPayload,
  tz: string = DEFAULT_TIMEZONE,
): WizardPayload {
  const base = emptyWizardPayload(tz);
  const parsedDose = parseDoseExpression(initial.dose ?? "");
  const customCategoryKey = customCategoryKeyOf(
    initial.treatmentClass,
    initial.category,
  );

  // v1.16.11 — an as-needed medication persists ZERO schedules; hydrate
  // one placeholder draft carrying the asNeeded mode so the flat mirror
  // and Step-5 selection round-trip (the encode path emits no schedule).
  const asNeeded = initial.asNeeded === true;
  const drafts: ScheduleDraft[] = asNeeded
    ? [{ ...emptyScheduleDraft(), mode: "asNeeded" }]
    : initial.schedules.length > 0
      ? initial.schedules.map((schedule) =>
          hydrateScheduleDraft(schedule, initial.oneShot),
        )
      : [emptyScheduleDraft()];
  const first = drafts[0];

  return {
    ...base,
    name: initial.name ?? "",
    doseAmount: parsedDose.amount,
    doseUnit: parsedDose.unit,
    treatmentRow: rowFromTreatment(initial.treatmentClass, initial.category),
    customCategoryKey,
    deliveryForm: normaliseDeliveryForm(initial.deliveryForm),
    dosesPerUnit:
      typeof initial.dosesPerUnit === "number" && initial.dosesPerUnit >= 1
        ? String(initial.dosesPerUnit)
        : "",
    unitsPerDose:
      typeof initial.unitsPerDose === "number" && initial.unitsPerDose > 0
        ? String(initial.unitsPerDose)
        : "1",
    trackInjectionSites: initial.trackInjectionSites ?? false,
    allowedInjectionSites: (initial.allowedInjectionSites ??
      []) as InjectionSiteKey[],
    mode: first.mode,
    cadence: first.cadence,
    subControls: first.subControls,
    timesOfDay: first.timesOfDay,
    scheduleDose: first.dose ?? "",
    scheduleUnitsPerDose: first.unitsPerDose ?? "",
    doseWindows: first.doseWindows ?? [],
    // What is not stored stays empty: a default here would be saved as the
    // person's own answer.
    startsOn: initial.startsOn,
    optional: {
      start: initial.startsOn === null,
      plan: !asNeeded && initial.schedules.length === 0,
      amount: parsedDose.amount === "",
    },
    // A one-time dose's stored end is its start date, not a chosen end.
    endsOn: initial.oneShot ? null : initial.endsOn,
    notificationsEnabled: initial.notificationsEnabled ?? true,
    trackIntake: initial.trackIntake !== false,
    autoMarkTaken: initial.autoMarkTaken === true,
    ...hydrateExtras(initial),
    schedules: drafts,
    activeScheduleIndex: 0,
  };
}

/**
 * Decision the dialog uses to pick the landing step on edit-hydrate:
 * Step 1 for a single-schedule medication (a straight top-down walk),
 * Step 8 (the summary list) for a multi-schedule one, where the muscle
 * memory is "see every parallel schedule first".
 */
export function landingStepForEdit(payload: WizardPayload): number {
  return payload.schedules.length > 1 ? 8 : 1;
}

// ────────────────────────────────────────────────────────────────────
// Re-exports — convenience for the dialog and tests
// ────────────────────────────────────────────────────────────────────

export { dateToIsoString, sortTimes };
