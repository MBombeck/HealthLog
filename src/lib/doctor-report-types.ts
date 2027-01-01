/**
 * Doctor-report data shapes.
 *
 * The interface / constant inventory for the aggregated doctor-report payload
 * (`DoctorReport*` shapes, the wellness-score type list, the canonical-collapse
 * row shape, and the collector option contracts). Split out of
 * `doctor-report-data.ts` as pure code motion; that module re-exports every
 * name here, so existing call sites keep importing from it unchanged. The pure
 * helpers live in `doctor-report-helpers.ts`; the aggregator itself stays in
 * `doctor-report-data.ts`.
 */

import type { BpHomeWeekView } from "@/lib/bp-home-week/rule";
import type { SelfRecordedReport } from "@/lib/doctor-report/self-recorded";
import type { LifeClinicalSummary } from "@/lib/profile/life-derived";
import type { GlucoseUnit } from "@/lib/glucose";
import type { GlucoseClinicalMetrics } from "@/lib/analytics/glucose-metrics";
import type {
  EncounterKind,
  MeasurementSource,
  MedicationSideEffectEntry,
} from "@/generated/prisma/client";
import type { ModuleKey } from "@/lib/modules/gate";
import type { EfficacySegmented } from "@/lib/medications/efficacy/segmented-effect";
import type { Glp1SideEffectTag } from "@/lib/medications/glp1-side-effect-tags";
import type {
  ComplianceSchedule,
  IntakeEvent,
  MedicationPauseEraLike,
} from "@/lib/analytics/compliance";
import type { ScheduleRevisionLike } from "@/lib/medications/scheduling/schedule-eras";
import type {
  AlcoholPatternValue,
  ShiftScheduleValue,
  SmokingStatusValue,
} from "@/lib/validations/health-profile-facts";
import type { EmergencyCardView } from "@/lib/emergency-card/card-data";

export interface DoctorReportStats {
  avg: number;
  min: number;
  max: number;
  /** Readings behind the figures, however the series was drawn. */
  count: number;
  latest: number;
  /**
   * When the newest reading behind `latest` was taken (ISO). Set for a type
   * served from day buckets, whose series points are day means: the series'
   * last point is then not a reading, and this is the only place the newest
   * one survives. Absent on the raw path, where the series' last point is it.
   */
  latestAt?: string;
}

/**
 * One medication's adherence over the report window. The report's
 * `compliance` map is keyed by medication id, because two medications may
 * share a name (an ended course and a new one, two strengths); `name` is the
 * label every renderer prints.
 */
export interface DoctorReportCompliance {
  name: string;
  total: number;
  taken: number;
  skipped: number;
  missed: number;
}

export interface DoctorReportMood {
  avg: number;
  min: number;
  max: number;
  count: number;
  distribution: Record<number, number>;
}

/**
 * How a medication stood on the report's last day when it was not running:
 * paused (`since` null when the record does not say since when), or a
 * one-time dose that was taken. Calendar days in the report zone.
 */
export type ReportMedicationState =
  | { kind: "PAUSED"; since: string | null }
  | { kind: "ONE_TIME_TAKEN"; on: string };

export interface DoctorReportData extends SelfRecordedReport {
  /**
   * Reporting period bounds. `start` and `end` are ISO timestamps; `days` is
   * the inclusive day-count between the two (rounded up) so existing callers
   * that displayed "last N days" continue to work without a UI rewrite.
   */
  period: { days: number; since: string; start: string; end: string };
  patient: {
    /**
     * The name the cover, the PDF metadata, the FHIR Patient and the share
     * page print, resolved once by `patientName()`: full name, display name,
     * login, never a managed record's generated handle. Null prints no line.
     */
    name: string | null;
    /** The calendar date, `YYYY-MM-DD` (`dateOfBirthKey`). */
    dateOfBirth: string | null;
    gender: string | null;
    heightCm: number | null;
    // `insurerName` is a plaintext column; the KVNR is NOT carried here (it's
    // encrypted at rest and decrypted by the route, then handed to the
    // builders separately). Optional so fixtures that omit it still
    // typecheck; the renderer treats absent and null identically.
    insurerName?: string | null;
    // v1.8.6 — German insurer institution number (IKNR), plaintext. Carried
    // here for the FHIR `Coverage` payor Organization identifier. Optional
    // so pre-v1.8.6 fixtures still typecheck.
    insurerIkNumber?: string | null;
  };
  /**
   * Free-text practice / clinic name printed on the cover. `null` omits the
   * line entirely. Persisted as a user preference (see
   * `User.lastReportPracticeName`).
   */
  practiceName: string | null;
  measurements: Record<string, Array<{ value: number; measuredAt: string }>>;
  stats: Record<string, DoctorReportStats>;
  glucoseStats: Record<string, DoctorReportStats>;
  glucoseRanges: Record<string, { min: number; max: number }>;
  glucoseUnit: GlucoseUnit;
  /**
   * v1.17.0 — server-authoritative glucose clinical panel over the report
   * period (TIR / GMI / estimated A1C / CV% + the advanced J-index + LBGI/HBGI
   * tier), computed by `computeGlucoseClinicalMetrics` so the PDF/FHIR export
   * carries the SAME numbers the insights panel and the coach show. Values are
   * canonical mg/dL; `glucoseUnit` drives display conversion at render. Carried
   * as a spot-reading estimate (`isSpotEstimate: true`), gated by
   * `stillLearning` when the period is too thin to assert clinically.
   */
  glucoseClinical: GlucoseClinicalMetrics;
  /**
   * #1367 — the glucose-ketone index over the period (count, mean, range,
   * latest), derived at read time from each ketone reading and the glucose
   * reading paired with it. Null when there is none or when either reading
   * type is withheld. Optional so older fixtures still typecheck.
   */
  glucoseKetoneIndex?: DoctorReportStats | null;
  bmi: number | null;
  /** False under 18: no ESH class then. Absent (older fixtures) classifies. */
  adultReferences?: boolean;
  /** Keyed by medication id; see `DoctorReportCompliance`. */
  compliance: Record<string, DoctorReportCompliance>;
  medications: Array<{
    /** The medication id, the key into `compliance`. */
    id: string;
    name: string;
    /** At the window's end; null where the record cannot say what it was. */
    dose: string | null;
    // v1.9.0 — optional user/clinician-asserted drug-classification
    // codes. Carried here so the FHIR exporter can emit a coded
    // `medicationCodeableConcept` (ATC primary, RxNorm secondary). NULL
    // when no code was captured — the exporter then emits the pre-v1.9.0
    // text-only concept. Optional in the type so pre-v1.9.0 fixtures
    // still typecheck.
    atcCode?: string | null;
    rxNormCode?: string | null;
    /** How it is taken, as the API names it; the FHIR route reads TOPICAL. */
    deliveryForm?: string;
    schedules: Array<{
      windowStart: string;
      windowEnd: string;
      label: string | null;
    }>;
    /** Taken as needed, so no fixed plan. Optional for older fixtures. */
    asNeeded?: boolean;
    /** How it stood at the window's end; null or absent while it ran. */
    state?: ReportMedicationState | null;
    /**
     * v1.40 (#1024) — the courses that overlap the report window, ascending
     * (`YYYY-MM-DD`, both ends inclusive; `endsOn` null = open), with where
     * the window's last day sits in each. Empty for a medication taken
     * continuously. Optional so older fixtures typecheck.
     */
    courses?: Array<{
      startsOn: string;
      endsOn: string | null;
      status: "UPCOMING" | "CURRENT" | "ENDED";
    }>;
  }>;
  /**
   * v1.9.0 — acted medication-intake events over the report window, fed
   * to the FHIR `MedicationAdministration` builder. One entry per intake
   * row the user actually actioned (taken OR explicitly skipped);
   * pending / missed / soft-deleted rows are excluded upstream so the
   * exporter never asserts an administration that did not happen. The
   * `dose` is the medication's structured dose-in-effect at
   * `effectiveAt` (from `MedicationDoseChange`) when one exists, else
   * NULL. Optional so pre-v1.9.0 fixtures still typecheck.
   */
  medicationAdministrations?: Array<{
    medicationName: string;
    /** ISO timestamp: `takenAt` for a taken dose, `scheduledFor` for a skip. */
    effectiveAt: string;
    status: "completed" | "not-done";
    /** The amount written with the dose; null when none was. */
    doseText: string | null;
    /** Structured dose-in-effect at `effectiveAt`, when a dose-change history exists. */
    dose: { value: number; unit: string } | null;
    /** Injection site, when the row recorded one. */
    injectionSite: string | null;
    /** ATC / RxNorm codes, mirrored from the medication for the self-describing concept. */
    atcCode: string | null;
    rxNormCode: string | null;
    /** Delivery form — ORAL / INJECTION / TOPICAL / OTHER — for the route mapping. */
    deliveryForm: string | null;
  }>;
  /**
   * v1.9.0 — set when the administration cap (see
   * {@link resolveMaxMedicationAdministrations}) trimmed the administration
   * set. `total` is the full acted-intake count over the
   * window; `included` is how many (the most-recent) survived the cap.
   * Null/absent when nothing was trimmed. The FHIR builder discloses
   * this in the document narrative so the export is honest about the
   * omitted (oldest) rows. Optional so pre-v1.9.0 fixtures still typecheck.
   */
  medicationAdministrationsTruncation?: {
    total: number;
    included: number;
  } | null;
  mood: DoctorReportMood | null;
  /**
   * v1.4.25 — GLP-1 therapy section. Populated when the user has at
   * least one GLP-1 medication in the period. Null/absent when the user has no
   * GLP-1 prescription (the vast majority of accounts). When set the
   * PDF gains a "GLP-1 Therapy" section listing dose history, weight
   * change over the therapy window, side-effect counts, and compliance.
   * Optional in the type so legacy callers + test fixtures that omit
   * the field continue to work; the renderer treats absent and null
   * identically.
   */
  glp1?: {
    medications: Array<{
      name: string;
      /** Null as well once the drug was no longer taken at the window's end. */
      currentDose: { value: number; unit: string; since: string } | null;
      /** Set with `courses` only then: why there is no current dose. */
      state?: ReportMedicationState | null;
      courses?: DoctorReportData["medications"][number]["courses"];
      doseHistory: Array<{
        value: number;
        unit: string;
        effectiveFrom: string;
        note: string | null;
      }>;
      lastInjection: { date: string; site: string | null } | null;
      compliance: { taken: number; total: number };
    }>;
    weightDeltaKg: number | null;
    weightStartKg: number | null;
    weightEndKg: number | null;
    /**
     * Side-effect tallies keyed by `Glp1SideEffectTag`, never by the string the
     * mood entry was written with: the report renders in the reader's language
     * and the tag may have been captured in another one. The PDF resolves each
     * key through `GLP1_SIDE_EFFECT_TAG_LABEL_KEYS`.
     */
    sideEffects: Array<{ tag: Glp1SideEffectTag; count: number }>;
  } | null;
  /**
   * v1.10.0 — the server-derived nightly wellness scores
   * (RECOVERY_SCORE / STRESS_SCORE / STRAIN_SCORE), summarised over the
   * report window. These are 0–100 DESCRIPTIVE composites, NOT clinical
   * vitals — they are rendered in a clearly-labelled "Wellness summary"
   * section separate from the clinical vitals table, each with a
   * "descriptive, not a clinical assessment" note. Null/absent when the
   * user has no computed scores in the window (the renderer + FHIR builder
   * then skip the section). Optional so pre-v1.10 fixtures still typecheck.
   */
  /**
   * Per screener score type (`PHQ9_SCORE`, `SCI_SCORE`, …), how many
   * of the window's results were answered in a translation that has not been
   * validated. The renderers note them beside the type's row, so a clinician
   * reads those totals as orientation. Null (or absent) when there are none.
   */
  screenerUnvalidatedTranslations?: Record<string, number> | null;
  wellnessScores?: Array<{
    /** The score MeasurementType (RECOVERY_SCORE / STRESS_SCORE / STRAIN_SCORE). */
    type: string;
    /**
     * RECOVERY_SCORE only (1.50): the one source the row's values come from.
     * `COMPUTED` is HealthLog's readiness, any other is a device's own score
     * under its own name. A window with two sources has two rows.
     */
    source?: string;
    /** RECOVERY_SCORE only: the scale the values are on (Polar 6, else 100). */
    scaleMax?: number;
    latest: number;
    avg: number;
    min: number;
    max: number;
    count: number;
    /** ISO timestamp of the latest score. */
    latestAt: string;
  }> | null;
  /**
   * v1.15.0 — concise menstrual-cycle summary (LMP, recent cycles, avg
   * length + variability, current phase). Populated ONLY when the `cycle`
   * section toggle is explicitly ON (privacy default OFF — a user sharing a
   * BP report with a cardiologist must not auto-leak reproductive data) AND
   * the user has at least one observed cycle. Statistics only — no free-text
   * notes ever reach this surface. Null/absent otherwise; both the PDF and
   * FHIR builders then skip the section. Optional so pre-v1.15 fixtures
   * still typecheck.
   */
  cycle?: import("@/lib/cycle/export-data").CycleExportSummary | null;
  /**
   * v1.17.1 — structured lab results recorded over the report window.
   * Populated when the `labs` section toggle is ON (default) and the user
   * recorded at least one result in the period. Statistics + the single
   * latest reading per analyte; free-text notes never reach this surface.
   * Each entry carries the lab's reference bounds so the PDF can print an
   * in/out-of-range marker and the FHIR exporter can emit `referenceRange`.
   * Null/absent otherwise; both the PDF and FHIR builders skip the section.
   * Optional so pre-v1.17.1 fixtures still typecheck.
   */
  labResults?: Array<{
    /** Optional grouping label (e.g. "Großes Blutbild"); null = standalone. */
    panel: string | null;
    /** Biomarker name as the user recorded it. */
    analyte: string;
    /**
     * Latest numeric value for this analyte over the window; null for a
     * qualitative reading (see `valueText`). v1.18.9.
     */
    value: number | null;
    /**
     * v1.18.9 — qualitative result text ("negativ" / "positiv" / …); null for a
     * numeric reading. Exactly one of `value` / `valueText` is set.
     */
    valueText: string | null;
    unit: string;
    /** The marker has a unit, but this number was stored without one. */
    unitMissing?: boolean;
    /**
     * The figure the source report printed when `value` was converted into
     * the marker's unit; null for a reading stored as stated. It sets the
     * precision the converted value is printed with (`formatLabValue`).
     */
    sourceValue: number | null;
    /**
     * The reference window this reading is judged against: the range printed
     * on its own report when it carries one, the catalog band otherwise.
     * Resolved server-side through `resolveEffectiveReferenceRange` so the PDF
     * marker, the FHIR `referenceRange`, and the API verdict agree.
     */
    referenceLow: number | null;
    referenceHigh: number | null;
    /** The catalog band, kept so the PDF can name a divergence. */
    catalogReferenceLow: number | null;
    catalogReferenceHigh: number | null;
    /** The window the source report printed, verbatim; null when it printed none. */
    sourceReferenceText: string | null;
    /** Which of the two windows `referenceLow` / `referenceHigh` came from. */
    referenceOrigin: "source" | "catalog" | "none";
    /** True when the report's window and the catalog band state different limits. */
    referenceDivergesFromCatalog: boolean;
    /** ISO timestamp of the latest reading. */
    takenAt: string;
    /** Count of readings for this analyte in the window (≥ 1). */
    count: number;
  }> | null;
  /**
   * v1.18.1 — illness / condition episodes overlapping the report window.
   * Populated ONLY when the `illness` module is enabled (default-on, opt-out);
   * the journal is on and shared deliberately, so the privacy stance matches
   * labs (ON when the module is on), not mood / cycle.
   * Statistics + labels only — the free-text note is NEVER read here, so no
   * encrypted plaintext can leak into the report. Each entry feeds a FHIR
   * `Condition` (+ `Encounter`) and a PDF table row. Null/absent when the
   * module is off or no episode overlaps the window; both builders then skip
   * the section. Optional so pre-v1.18.1 fixtures still typecheck.
   */
  /**
   * The open questions of the visit the report names (`encounterId`), while it
   * is PLANNED and its day is today or ahead. Null without the VISIT_QUESTIONS
   * leaf, without a named visit or without an open question; every
   * format then leaves the section out. The one part of the record in here
   * the person wrote for this reader, so it opens the report. No language
   * model reads it (`doctor-visit-summary.ts`).
   */
  visitQuestions?: Array<{
    /** The visit's day in the record's timezone, `YYYY-MM-DD`. */
    day: string;
    occurredAt: string;
    kind: EncounterKind;
    practitionerName: string | null;
    /** The text of each open question, in the person's order. */
    questions: string[];
  }> | null;
  /**
   * Visits inside the window — the contacts with the healthcare system this
   * period held. Null when the leaf was not selected or none fell inside the
   * window; both builders then skip the section. Optional so pre-v1.38
   * fixtures still typecheck.
   *
   * Attended visits and ones still marked as planned (`status` DONE or
   * PLANNED); the renderers name the second as planned. Never one that was
   * called off or missed.
   *
   * `kind` rides as the enum constant: the renderer names it in the REPORT's
   * language, which is the reading clinician's, not whoever generated it.
   * `reason` and `outcome` are the decrypted free text and are null on a
   * key-rotation gap — an absence rather than a fabricated line.
   */
  visits?: Array<{
    occurredAt: string;
    kind: string;
    status: string;
    practitionerName: string | null;
    practitionerSpecialty: string | null;
    reason: string | null;
    outcome: string | null;
    /** Labels of the conditions this visit was filed against. */
    conditionLabels: string[];
  }> | null;
  /**
   * The treatment series the window touched: one a session of fell
   * inside it, or one that was still running in it. Rides the VISITS leaf (a
   * series is visits), so it is null whenever `visits` is withheld. `status`
   * and `kind` cross as enum constants, rendered in the report's language;
   * `title` is decrypted and null on a key-rotation gap.
   */
  treatmentSeries?: Array<{
    title: string | null;
    kind: string;
    status: string;
    done: number;
    plannedSessions: number | null;
    startsOn: string;
    validUntil: string | null;
    endedOn: string | null;
    firstSessionAt: string | null;
    lastSessionAt: string | null;
    prescriberName: string | null;
    performerName: string | null;
    /** Labels of the conditions the series treats, in link order. */
    conditionLabels: string[];
  }> | null;
  /**
   * The guided home blood pressure weeks the period touches, newest first,
   * cancelled ones left out. Rides both blood-pressure leaves; `medications`
   * holds the medicines of exactly those seven days, empty unless
   * MEDICATION_LIST is selected and without doses unless
   * MEDICATION_COMPLIANCE is. A week with too few readings has counts and no
   * means. Null when no week touches the period.
   */
  bpHomeWeeks?: Array<
    Pick<
      BpHomeWeekView,
      "startDay" | "endDay" | "timeZone" | "status" | "progress" | "summary"
    > & {
      medications: Array<{
        name: string;
        /** Null where the record cannot say what the dose was that week. */
        dose: string | null;
        taken?: number;
        /** Absent for a medicine taken as needed: nothing was planned. */
        planned?: number;
      }>;
    }
  > | null;
  /**
   * The surgical history (v1.39.1): every visit of kind PROCEDURE that
   * happened, oldest first. Reference data, not time-windowed, like the
   * immunization record below — an operation fifteen years ago is still the
   * answer to "what surgeries have you had". Null when the SURGICAL_HISTORY
   * leaf was not selected or no procedure exists; both builders then skip the
   * section. Optional so older fixtures still typecheck.
   *
   * `procedure` is the visit's reason, which is where a person writes what was
   * done. `procedure`, `bodySite` and `outcome` are decrypted free text and
   * null on a key-rotation gap. `laterality` rides as the enum constant; the
   * renderer names it in the report's language.
   */
  surgicalHistory?: Array<{
    occurredAt: string;
    procedure: string | null;
    bodySite: string | null;
    laterality: string | null;
    outcome: string | null;
    practitionerName: string | null;
  }> | null;
  /**
   * The immunization history. Reference data, not time-windowed — an Impfpass
   * is a lifetime document and a doctor wants the whole of it, so this mirrors
   * the allergies stance rather than the visit window. Populated when the
   * `IMMUNIZATIONS` leaf is selected AND the `vaccinations` module is on AND at
   * least one live dose exists; null/absent otherwise, and the PDF then skips
   * the section. `series` carries the server-resolved position per component
   * antigen so the renderer composes "N of M" without re-deriving it; the
   * catalogue name resolves from `antigenSlug` at render, with `vaccineName`
   * the free-text fallback.
   */
  immunizations?: Array<{
    /** The row's id; the FHIR export digests it into a stable resource id. */
    id: string;
    occurredAt: string;
    antigenSlug: string | null;
    vaccineName: string | null;
    lotNumber: string | null;
    /** The batch's expiry date, `YYYY-MM-DD`. */
    lotExpiresOn: string | null;
    /** As the person recorded them; `series` is the resolved position. */
    doseNumber: number | null;
    seriesDoses: number | null;
    site: string | null;
    practitionerName: string | null;
    series: Array<{
      antigen: string;
      position: number;
      total: number | null;
      booster: boolean;
    }>;
  }> | null;
  /**
   * The imaging exams (#1672). Reference data, not time-windowed, like the
   * surgical history: an MRI from four years ago is still the one a doctor
   * asks for. Populated when the `IMAGING_EXAMS` leaf is selected AND the
   * `imaging` module is on AND at least one exam exists; null/absent
   * otherwise. Oldest first. The text fields are the person's own words,
   * decrypted; an unreadable one is null. The files are not part of it.
   */
  imagingExams?: Array<{
    performedAt: string;
    modality: string;
    side: string | null;
    bodyPart: string | null;
    facility: string | null;
    requestingDoctor: string | null;
    conclusion: string | null;
  }> | null;
  illnessEpisodes?: Array<{
    /** User-facing condition label (e.g. "Erkältung"). */
    label: string;
    /** Broad condition class (INFECTION / ALLERGY / INJURY / …). */
    type: string;
    /** Lifecycle (ACUTE / CHRONIC_ONGOING / RECURRING / FLARE). */
    lifecycle: string;
    /** ISO onset instant. */
    onsetAt: string;
    /** ISO resolution instant, or null while ongoing. */
    resolvedAt: string | null;
    /**
     * Where on the body, decrypted (v1.39.2). Optional so a report built
     * before the field existed still reads; null or absent means not stated.
     */
    bodySite?: string | null;
    /** The side of `bodySite` (LEFT / RIGHT / BOTH), when stated. */
    laterality?: string | null;
  }> | null;
  /**
   * v1.27.x — structured allergy / intolerance records. Reference data,
   * not time-windowed: populated whenever the `allergies` section toggle
   * is ON (default) and the user recorded at least one live row. The
   * reaction description is decrypted fail-soft per row (a key-rotation
   * gap omits the value, never fails the report); the free-text note is
   * NEVER read here — same stance as the illness journal. Null/absent
   * otherwise; the PDF builder then skips the section. Optional so older
   * fixtures still typecheck.
   */
  allergies?: Array<{
    /** Substance / allergen label as the user recorded it. */
    substance: string;
    /** Category (FOOD / MEDICATION / ENVIRONMENT / BIOLOGIC / OTHER). */
    category: string;
    /** Kind (ALLERGY / INTOLERANCE). */
    type: string;
    /** Worst observed severity (NONE / MILD / MODERATE / SEVERE), or null. */
    severity: string | null;
    /** Status (ACTIVE / INACTIVE / RESOLVED). */
    status: string;
    /** ISO onset, or null when not stated. Optional for older fixtures. */
    onsetAt?: string | null;
    /** Decrypted reaction description, or null (genuinely unset). */
    reaction: string | null;
    /**
     * True when a reaction description WAS stored but could not be decrypted
     * (a key-rotation gap / GCM corruption). Distinct from `reaction: null`
     * (nothing recorded) so the clinician-facing report shows an honest
     * "unreadable" marker rather than a blank that reads as "no reaction".
     */
    reactionUnreadable?: boolean;
  }> | null;
  /**
   * v1.27.x — structured family-history records. Reference data, not
   * time-windowed: populated whenever the `familyHistory` section toggle
   * is ON (default) and the user recorded at least one live row. Labels +
   * onset age only — the free-text note is never read here. Null/absent
   * otherwise; the PDF builder then skips the section. Optional so older
   * fixtures still typecheck.
   */
  familyHistory?: Array<{
    /** Relationship (MOTHER / FATHER / SISTER / …). */
    relationship: string;
    /** Condition label as the user recorded it. */
    condition: string;
    /** The relative's age at onset (years), or null when unknown. */
    ageAtOnset: number | null;
  }> | null;
  /**
   * User-selected anamnesis leaf. Unlike optional data sections, this object is
   * present whenever the leaf was selected even when every value is absent, so
   * the clinician sees an honest "not recorded" label rather than silence.
   */
  anamnesis?: {
    conditions: string | null;
    conditionsUnreadable: boolean;
    smokingStatus: SmokingStatusValue | null;
    alcoholPattern: AlcoholPatternValue | null;
    shiftSchedule: ShiftScheduleValue | null;
    unreadableFacts: Array<
      "SMOKING_STATUS" | "ALCOHOL_PATTERN" | "SHIFT_SCHEDULE"
    >;
    /**
     * v1.43 (#614) — the clinical part of the life circumstances: pack-years,
     * the newest AUDIT-C (a screening result with its cut-off and source),
     * activity and work. Optional so a report built before v1.43 still
     * renders.
     */
    life?: LifeClinicalSummary;
  } | null;
  /**
   * Emergency ("Notfalldaten") facts for the page-one section: the emergency
   * card's own view, read by its loader for the leaves this report carries
   * (`loadReportEmergency`), so the two never describe one record by two
   * rules. Present only when the `EMERGENCY` leaf was admitted AND the
   * emergency profile holds a value; null otherwise, and the PDF then emits
   * no emergency page. An item outside `fields` is not part of this report
   * and gets no row.
   */
  emergency?: EmergencyCardView | null;
  /**
   * Workouts over the window, summed per sport (v1.44). Null when the
   * WORKOUTS leaf was not selected, the `workouts` module is off, or no
   * session fell inside the window. Optional so older fixtures typecheck.
   */
  workouts?: DoctorReportWorkouts | null;
  /**
   * The segmented-regression effect of each listed medication on its target
   * metric(s), around the medication's start (v1.44). Computed without AI from
   * the same day values and dose ledger the efficacy tab reads. A target rides
   * only when its own measurement leaf is admitted too, so the block never
   * carries a figure derived from a series the owner withheld. It names the
   * medications, so it rides only when MEDICATION_LIST is admitted as well.
   * Null when either leaf was not selected or nothing qualified.
   */
  medicationEffects?: DoctorReportMedicationEffect[] | null;
  /**
   * The side effects the person noted inside the window (v1.51), per
   * medication, newest first; a medication stopped since still appears. Free
   * text rides along, so the block has a leaf of its own
   * (`MEDICATION_SIDE_EFFECTS`) and never comes with another one. Not the
   * GLP-1 block's tally, which counts mood tags. `truncation` names the cut
   * when the window holds more than the report carries. Null when the leaf
   * was not selected or nothing was noted.
   */
  medicationSideEffects?: {
    medications: Array<{
      id: string;
      name: string;
      entries: Array<{
        occurredAt: string;
        entry: MedicationSideEffectEntry;
        /** 1 (mild) to 5 (very severe), as the person chose it. */
        severity: number;
        note: string | null;
        /** A note is stored and could not be decrypted. */
        noteUnreadable: boolean;
      }>;
    }>;
    truncation: { total: number; included: number } | null;
  } | null;
}

/** The report's workout block: totals plus one row per sport. */
export interface DoctorReportWorkouts {
  sessions: number;
  totalDurationSec: number;
  /** Sessions and minutes divided by the window's weeks (days / 7). */
  sessionsPerWeek: number;
  minutesPerWeek: number;
  /** Distinct sports in the window; `bySport` lists at most twelve. */
  sportCount: number;
  bySport: Array<{
    /** The canonical sport key; the renderer names it in the reader's language. */
    sportType: string;
    sessions: number;
    durationSec: number;
    /** Summed over the sessions that reported a distance (`distanceSessions`). */
    distanceM: number | null;
    distanceSessions: number;
    energyKcal: number | null;
    /** Mean of the per-session average heart rates that were reported. */
    avgHeartRate: number | null;
  }>;
}

/** One medication's effect block in the report. */
export interface DoctorReportMedicationEffect {
  medicationName: string;
  /** YYYY-MM-DD, or null when the medication carries no start date. */
  startsOn: string | null;
  targets: Array<{
    /** The target MeasurementType; the renderer labels it and picks the unit. */
    type: string;
    effect: EfficacySegmented;
  }>;
}

/** The three persisted score types surfaced in the wellness summary. */
export const WELLNESS_SCORE_REPORT_TYPES = [
  "RECOVERY_SCORE",
  "STRESS_SCORE",
  "STRAIN_SCORE",
] as const;

/** Minimal Measurement shape the canonical-source collapse consults. */
export interface CanonicalCollapseRow {
  type: string;
  value: number;
  measuredAt: Date;
  source: MeasurementSource;
  deviceType?: string | null;
  /** The access token of an `EXTERNAL` row: a summed hour keeps one (#1940). */
  ingestTokenId: string | null;
  externalId: string | null;
  /** The reading's own zone; its local day is read there when present. */
  timeZone?: string | null;
}

export interface DoctorReportRange {
  /** Start of the reporting window (UTC, inclusive). */
  start: Date;
  /** End of the reporting window (UTC, inclusive). */
  end: Date;
  /** Inclusive day-count between `start` and `end` (rounded up). */
  days: number;
}

export interface CollectDoctorReportOptions {
  /** Free-text practice/clinic name to print on the cover. Optional. */
  practiceName?: string | null;
  /**
   * The visit the report is made for: the questions leaf prints that visit's
   * open questions and no other's, and without one it prints none. It admits
   * nothing the selection does not.
   */
  encounterId?: string | null;
  /**
   * v1.18.0 — resolved per-user module enable/disable map. When omitted the
   * aggregator resolves it itself via `resolveModuleMap(userId)`. A disabled
   * module forces its leaves out of the payload regardless of the selection: a
   * user who turned off the Sleep module exports no sleep series, whatever the
   * report asked for. Injectable for tests so the module ↔ leaf mapping can be
   * asserted without a DB.
   *
   * The report SCOPE is not an option — it is the required third parameter of
   * `collectDoctorReportData`, so a new egress path cannot be written without
   * naming where its selection came from.
   */
  moduleMap?: Record<ModuleKey, boolean>;
}

/**
 * v1.17 — the medication row shape the ledger compliance builder needs.
 * Carries the cadence-engine context fields (course window + creation +
 * archived schedule eras) so the same band minter the detail page uses can
 * reconstruct expected slots.
 */
export interface DoctorReportComplianceMedication {
  id: string;
  name: string;
  asNeeded: boolean;
  /** v1.39.1 (#1033) — intake tracking off: listed, never rated. */
  trackIntake: boolean;
  startsOn: Date | null;
  endsOn: Date | null;
  /** #1280 — the instant "End course" ended the latest course. */
  endedAt: Date | null;
  oneShot: boolean;
  createdAt: Date;
  schedules: ComplianceSchedule[];
  scheduleRevisions?: ScheduleRevisionLike[];
  active: boolean;
  pausedAt: Date | null;
  /** v1.25 — pause eras so paused days drop out of the denominator. */
  pauseEras: MedicationPauseEraLike[];
  /** v1.40 (#1024) — the courses, so a gap between two expects nothing. */
  courses?: { startsOn: Date; endsOn: Date | null; endedAt: Date | null }[];
}

/** A window-bounded intake row keyed to its medication. */
export interface DoctorReportComplianceIntake extends IntakeEvent {
  medicationId: string;
}
