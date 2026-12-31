import type { SeizureIlaeType } from "./ilae";
import type {
  AlertThreshold,
  ClusterEpisode,
  ClusterRule,
  DurationFlags,
  SeizureFreeSummary,
  MonthlyTypeRow,
} from "./derive";

/**
 * The seizure diary (#1368): client-safe vocabularies and wire types. The
 * request schemas live in `./schemas.ts` and the server-only helpers (text
 * crypto, row mappers, the rescue write) in `./server.ts`, so the quick log
 * can import this file without pulling zod or `node:crypto` into the browser
 * bundle.
 */

export const SEIZURE_ONSET_PRECISIONS = [
  "EXACT",
  "APPROX",
  "UNKNOWN_TIME",
] as const;
export const SEIZURE_DURATION_SOURCES = [
  "TIMED",
  "ESTIMATED",
  "UNKNOWN",
] as const;
export const SEIZURE_CERTAINTIES = ["CONFIRMED", "SUSPECTED"] as const;
export const SEIZURE_SLEEP_STATES = [
  "AWAKE",
  "ASLEEP",
  "ON_WAKING",
  "UNKNOWN",
] as const;
export const SEIZURE_OBSERVATIONS = ["YES", "NO", "UNKNOWN"] as const;
export const SEIZURE_FUNCTION_STATES = [
  "PRESERVED",
  "IMPAIRED",
  "UNKNOWN",
] as const;
export const SEIZURE_SEMIOLOGY = [
  "AURA",
  "BEHAVIOUR_ARREST",
  "STARING",
  "AUTOMATISMS",
  "TONIC",
  "CLONIC",
  "MYOCLONIC",
  "ATONIC_DROP",
  "SPASMS",
  "HEAD_EYE_VERSION",
  "VOCALISATION",
  "CYANOSIS",
  "DROOLING",
  "BREATHING_CHANGE",
] as const;
export const SEIZURE_TRIGGERS = [
  "MISSED_DOSE",
  "SLEEP_DEPRIVATION",
  "FEVER",
  "ILLNESS",
  "MENSTRUATION",
  "ALCOHOL",
  "FLASHING_LIGHTS",
  "STRESS",
  "OTHER",
  "NONE_IDENTIFIED",
] as const;
export const SEIZURE_POSTICTAL = [
  "SLEEP",
  "CONFUSION",
  "HEADACHE",
  "WEAKNESS_TODD",
  "SPEECH",
  "AGITATION",
  "OTHER",
] as const;
export const SEIZURE_INJURIES = [
  "NONE",
  "TONGUE_BITE",
  "HEAD",
  "FALL_OTHER",
  "BURN",
  "FRACTURE",
  "OTHER",
] as const;
export const SEIZURE_EMERGENCIES = [
  "NONE",
  "EMS_CALLED",
  "ED_VISIT",
  "ADMITTED",
] as const;
export const SEIZURE_OBSERVER_ROLES = [
  "SELF",
  "PARENT",
  "PARTNER",
  "FAMILY",
  "CARER",
  "TEACHER",
  "CLINICIAN",
  "PARAMEDIC",
  "OTHER",
] as const;
export const SEIZURE_EVENT_SOURCES = ["MANUAL", "DEVICE_ALERT"] as const;
export const SEIZURE_RESCUE_ROUTES = [
  "BUCCAL",
  "INTRANASAL",
  "RECTAL",
  "ORAL",
  "SUBLINGUAL",
  "IM",
  "IV_BY_EMS",
] as const;
export const SEIZURE_RESCUE_EFFECTS = [
  "STOPPED",
  "REDUCED",
  "NO_EFFECT",
  "UNKNOWN",
] as const;

export type SeizureOnsetPrecision = (typeof SEIZURE_ONSET_PRECISIONS)[number];
export type SeizureDurationSource = (typeof SEIZURE_DURATION_SOURCES)[number];
export type SeizureCertainty = (typeof SEIZURE_CERTAINTIES)[number];
export type SeizureSleepState = (typeof SEIZURE_SLEEP_STATES)[number];
export type SeizureObservation = (typeof SEIZURE_OBSERVATIONS)[number];
export type SeizureFunctionState = (typeof SEIZURE_FUNCTION_STATES)[number];
export type SeizureSemiology = (typeof SEIZURE_SEMIOLOGY)[number];
export type SeizureTrigger = (typeof SEIZURE_TRIGGERS)[number];
export type SeizurePostictal = (typeof SEIZURE_POSTICTAL)[number];
export type SeizureInjury = (typeof SEIZURE_INJURIES)[number];
export type SeizureEmergency = (typeof SEIZURE_EMERGENCIES)[number];
export type SeizureObserverRole = (typeof SEIZURE_OBSERVER_ROLES)[number];
export type SeizureEventSource = (typeof SEIZURE_EVENT_SOURCES)[number];
export type SeizureRescueRoute = (typeof SEIZURE_RESCUE_ROUTES)[number];
export type SeizureRescueEffect = (typeof SEIZURE_RESCUE_EFFECTS)[number];

/** Active (not archived) seizure types per record. */
export const MAX_ACTIVE_SEIZURE_TYPES = 12;

/** Upper bound on events in one diary read. */
export const MAX_SEIZURE_EVENTS_PAGE = 2000;

/** The diary's default look-back when no period is asked for. */
export const DEFAULT_DIARY_DAYS = 90;

/** Longest period one diary read covers. */
export const MAX_DIARY_DAYS = 3 * 366;

/** Free-text bounds. */
export const SEIZURE_LABEL_MAX = 40;
export const SEIZURE_PLAN_MAX = 2000;
export const SEIZURE_NOTE_MAX = 1000;

/* ─── Wire types ─────────────────────────────────────────────────────────── */

export interface SeizureTypeDTO {
  id: string;
  /** Decrypted; null only when the stored label cannot be read. */
  label: string | null;
  ilaeType: SeizureIlaeType;
  usualDurationSec: number | null;
  rescuePlan: string | null;
  rescueMedicationId: string | null;
  /** The linked medication's current name, for display. */
  rescueMedicationName: string | null;
  rescueDoseAmount: number | null;
  rescueDoseUnit: string | null;
  rescueRoute: SeizureRescueRoute | null;
  sortOrder: number;
  archived: boolean;
  /** When the quick-log timer shows this type's plan (server-resolved). */
  alert: AlertThreshold;
}

export interface SeizureRescueDoseDTO {
  id: string;
  eventId: string;
  medicationId: string | null;
  medicationName: string;
  doseAmount: number | null;
  doseUnit: string | null;
  route: SeizureRescueRoute | null;
  givenAt: string;
  givenBy: SeizureObserverRole | null;
  effect: SeizureRescueEffect;
  seizureEndedAt: string | null;
  /** The intake written on the medication, while it exists. */
  intakeEventId: string | null;
}

export interface SeizureEventDTO {
  id: string;
  typeProfileId: string | null;
  /** The per-event override, or null for the type's own. */
  ilaeType: SeizureIlaeType | null;
  /** The override, else the type's, else null. */
  effectiveIlaeType: SeizureIlaeType | null;
  onsetAt: string;
  onsetPrecision: SeizureOnsetPrecision;
  durationSec: number | null;
  durationSource: SeizureDurationSource;
  count: number;
  certainty: SeizureCertainty;
  sleepState: SeizureSleepState;
  observableManifestations: SeizureObservation | null;
  responsiveness: SeizureFunctionState | null;
  recall: SeizureFunctionState | null;
  semiology: SeizureSemiology[];
  semiologyNote: string | null;
  aura: string | null;
  triggers: SeizureTrigger[];
  postictalMinutes: number | null;
  postictal: SeizurePostictal[];
  injuries: SeizureInjury[];
  incontinence: boolean | null;
  emergency: SeizureEmergency;
  witnessed: boolean | null;
  witnessRole: SeizureObserverRole | null;
  witnessNote: string | null;
  /**
   * Who logged it, relative to the record: the person themselves, someone
   * acting on the record (a guardian, a carer), or not known.
   */
  loggedBy: "owner" | "delegate" | "unknown";
  /** True when the viewer is the one who logged it. */
  loggedByViewer: boolean;
  /**
   * The name of the person who logged it when that was someone acting on the
   * record (a guardian, a carer); null for the person themselves, an unknown
   * logger or an account that no longer exists.
   */
  loggedByName: string | null;
  source: SeizureEventSource;
  note: string | null;
  rescueDoses: SeizureRescueDoseDTO[];
  flags: DurationFlags;
  createdAt: string;
  updatedAt: string;
}

export interface SeizureSettingsDTO {
  rule: ClusterRule;
  /** NICE NG217's 3-in-24-hours, shown beside the record's own rule. */
  niceRule: ClusterRule;
}

export interface SeizureDiarySummaryDTO {
  from: string;
  to: string;
  days: number;
  /** Seizures in the period (each row weighted by its count), confirmed only. */
  seizures: number;
  /** Suspected seizures, listed apart. */
  suspected: number;
  seizureDays: number;
  seizureFreeDays: number;
  /** Seizures per 28 days over the period. */
  per28Days: number;
  convulsive: number;
  fromSleep: number;
  rescueDoses: number;
  emergencies: { emsCalled: number; edVisits: number; admissions: number };
  streak: SeizureFreeSummary;
  clusters: ClusterEpisode[];
  niceClusterCount: number;
  monthly: { months: string[]; rows: MonthlyTypeRow[]; total: MonthlyTypeRow };
}

export interface SeizureDiaryDTO {
  types: SeizureTypeDTO[];
  settings: SeizureSettingsDTO;
  events: SeizureEventDTO[];
  summary: SeizureDiarySummaryDTO;
  /** True when the period held more events than one read returns. */
  truncated: boolean;
}
