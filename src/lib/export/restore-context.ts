/**
 * What every step of a restore is handed, and what the steps hand each other.
 *
 * A restore runs as one transaction made of steps, one or a few per domain
 * (`backup-domains.ts` lists them in the order they run). Each step reads its
 * own part of the file and writes its own tables. Where one domain points
 * into another (an intake event at its medication, a lab result at its
 * marker, a personal best at the reading it was found in), the step that
 * writes the target records what it wrote in `links`, and the step that
 * points reads it there. Nothing else passes between steps.
 */
import { Buffer } from "node:buffer";

import type { Prisma } from "@/generated/prisma/client";
import type {
  BackupMeasurement,
  BackupPayload,
} from "@/lib/validations/backup";
import type { SectionModel } from "@/lib/export/backup-section-models";
import type { StreamedBackup } from "@/lib/export/streamed-backup";
import type { RestoreSkipLog } from "@/lib/export/restore-skips";
import type { AccountSettingsRestoreResult } from "@/lib/export/account-settings-restore";

/**
 * The steps after the measurements that report as sections, in order. The
 * restore names each one as it starts it (`reportSection`), so the count the
 * status shows is the count the transaction walks.
 */
export const RESTORE_SECTION_STEPS = [
  "medications",
  "mood",
  "cycles",
  "profile",
  "labs",
  "illness",
  "allergies",
  "familyHistory",
  "documents",
  "reminders",
  "visits",
  "vaccinations",
  "coach",
  "sensitive",
  "awards",
  "ecg",
  "environment",
] as const;

export type RestoreSectionStep = (typeof RESTORE_SECTION_STEPS)[number];

/**
 * How many rows of each kind the restore removed from the account before
 * writing the file's, in the order the report lists them.
 */
export const RESTORE_CLEARED_KEYS = [
  "measurements",
  "medications",
  "intakeEvents",
  "moodEntries",
  "cycles",
  "cycleDayLogs",
  "cycleProfile",
  "labResults",
  "labResultImportKeys",
  "fhirImportedResources",
  "biomarkers",
  "nutrientDays",
  "illnessEpisodes",
  "allergies",
  "familyHistory",
  "workouts",
  "workoutTombstones",
  "documents",
  "documentConditionLinks",
  "extractedFacts",
  "documentImportKeys",
  "healthProfile",
  "healthProfileFactRevisions",
  "customMetrics",
  "correlationPatterns",
  "intradayProfiles",
  "healthScoreRecords",
  "onboardingRecords",
  "practitioners",
  "treatmentSeries",
  "encounters",
  "encounterLinks",
  "vaccinations",
  "vaccinationLinks",
  "relationLinks",
  "customVaccines",
  "measurementReminders",
  "measurementReminderEvents",
  "coachConversations",
  "coachMessages",
  "coachConversationDocuments",
  "coachFacts",
  "coachPlans",
  "coachReminders",
  "mentalHealthAssessments",
  "consentReceipts",
  "personalRecords",
  "userAchievements",
  "environmentContexts",
  "environmentTravelLocations",
  "dawarichDays",
  "environmentHomes",
  "environmentHomeDays",
  "ecgRecordings",
  "symptomDefinitions",
  "lifeEvents",
  "seizureTypes",
  "seizureEvents",
  "imagingExams",
  "mealEntries",
  "mealImportKeys",
  "syncExclusions",
  "screenTimeDays",
  "documentFolderSources",
  "bpHomeWeeks",
] as const;

export type RestoreClearedKey = (typeof RESTORE_CLEARED_KEYS)[number];
export type RestoreCleared = Record<RestoreClearedKey, number>;

/** A drug's efficacy target, held until the markers it names exist. */
export interface PendingEfficacyTarget {
  medicationId: string;
  target: BackupPayload["medications"][number]["efficacyTargets"][number];
}

/** The live slot one restored intake event occupies. */
export interface RestoredIntakeSlot {
  medicationId: string;
  scheduledFor: Date;
}

/**
 * What one domain wrote that a later one points at. Each field is filled by
 * the step named beside it and read only after that step has run.
 */
export interface RestoreLinks {
  /**
   * Guardian setup: since when what a guardian set up on the record has
   * ended, or null when the copy may bring back everything it holds.
   */
  guardianSetupEndedAt: Date | null;
  /**
   * Measurement ids a personal best or an ECG strip references, among the
   * ones the measurement step actually wrote. Only those are collected.
   */
  writtenReferencedMeasurementIds: Set<string>;
  /** Medications: every id the step wrote. */
  restoredMedicationIds: Set<string>;
  /**
   * Medications: the id each one had in the source account (its id, or a
   * portable file's `ref`) to the id it got here.
   */
  medicationIdBySourceId: Map<string, string>;
  /**
   * Medications: a custom category key the file carries to the key it got
   * here, only for a key the restore had to re-mint (held by another account
   * on this instance). The account settings step reads it so the list
   * layout's category order follows the restored categories.
   */
  medicationCategoryKeyBySourceKey: Map<string, string>;
  /**
   * Intake events: a portable file's intake `ref` to the slot the restored
   * row occupies. The row gets a fresh id the restore never sees (the rows
   * go in with one `createMany`), and the live slot is unique, so a seizure
   * rescue dose naming the intake finds the row through it.
   */
  intakeSlotBySourceId: Map<string, RestoredIntakeSlot>;
  /** Medications: targets written once the markers exist (labs step). */
  pendingEfficacyTargets: PendingEfficacyTarget[];
  /** Labs: the markers the record had before, each by its id and its name. */
  formerMarkers: Map<string, { unit: string; unitChangedAt: Date | null }>;
  /** Labs: the unit of each marker this restore dated for the first time. */
  newlyDatedMarkerUnits: Map<string, string>;
  /** Labs: marker name to the id it got. */
  biomarkerByName: Map<string, string>;
  /** Labs: every marker id the step wrote. */
  restoredBiomarkerIds: Set<string>;
  /** Labs: every lab result id the step wrote. */
  restoredLabResultIds: Set<string>;
  /** Labs: source id (or `ref`) of each lab result to the id it got. */
  labResultIdBySourceId: Map<string, string>;
  /** Illness: the episode ids the file carries, all of which are written. */
  episodeIds: Set<string>;
  /**
   * Workouts: the key each Apple Health export workout of the file was
   * stored under to the key it got (`collapseExportWorkoutCopies`), so a
   * personal record naming a collapsed copy follows the kept row.
   */
  workoutKeyByLegacyKey: Map<string, string>;
}

/**
 * What the file's first read noted about its readings as a whole, for the
 * measurement step (`createMeasurementRestorePrepass` in
 * `measurements-restore.ts` builds it). Declared here so a module that only
 * names the restore context does not import the restore itself.
 */
export interface MeasurementRestorePrepass {
  /** Called for every reading as the first read checks it. */
  note(row: BackupMeasurement): void;
  /** The live `stats:` ids of the folded types, keyed by source and type. */
  readonly liveFoldStatsIds: ReadonlySet<string>;
  /** A row the migration's rule leaves out under either type. */
  isShadowedLegacyRmssd(row: BackupMeasurement): boolean;
}

/** What the steps report back to the orchestrator once they are done. */
export interface RestoreOutputs {
  /** Measurement tombstones left out (expired or folded). */
  expiredTombstonesSkipped: number;
  /** Whether the fold repair marker was taken away and must be queued. */
  foldRepairReset: boolean;
  accountSettings: AccountSettingsRestoreResult;
  /**
   * The slots where the file held a second take the slot rule merged away
   * (`slot-merge.ts`); their derived supplement days are refreshed after the
   * commit.
   */
  mergedDoseSlots: { medicationId: string; scheduledFor: Date }[];
  /**
   * Documents restored without the text they had: a file from before it
   * travelled, or text this host cannot open. Read again after the commit, on
   * this server only.
   */
  documentsToRead: string[];
}

export interface RestoreContext {
  readonly tx: Prisma.TransactionClient;
  readonly ownerId: string;
  readonly payload: BackupPayload;
  readonly streamed: StreamedBackup;
  /** Declared inside the transaction, so a rollback takes the report with it. */
  readonly skips: RestoreSkipLog;
  readonly restoreInstanceSettings: boolean;
  /**
   * The copy was uploaded into this account from another account's file
   * (`backup-upload-type.ts`); its settings are not the operator's word.
   */
  readonly retargeted: boolean;
  /** What the file says nothing about; `tx` leaves it as it is. */
  readonly spared: ReadonlySet<SectionModel>;
  /** What the file's first read noted about its readings. */
  readonly measurementPrepass: MeasurementRestorePrepass;
  readonly links: RestoreLinks;
  readonly outputs: RestoreOutputs;
  readonly cleared: Partial<RestoreCleared>;
  /** Name the section that starts now, for the status. */
  reportSection(step: RestoreSectionStep): void;
  /** The measurement pass: one more batch of the file's readings handled. */
  reportMeasurements(written: number): void;
}

export function emptyRestoreLinks(): RestoreLinks {
  return {
    guardianSetupEndedAt: null,
    writtenReferencedMeasurementIds: new Set(),
    restoredMedicationIds: new Set(),
    medicationIdBySourceId: new Map(),
    medicationCategoryKeyBySourceKey: new Map(),
    intakeSlotBySourceId: new Map(),
    pendingEfficacyTargets: [],
    formerMarkers: new Map(),
    newlyDatedMarkerUnits: new Map(),
    biomarkerByName: new Map(),
    restoredBiomarkerIds: new Set(),
    restoredLabResultIds: new Set(),
    labResultIdBySourceId: new Map(),
    episodeIds: new Set(),
    workoutKeyByLegacyKey: new Map(),
  };
}

/** The report's cleared counts, in report order, from what the steps set. */
export function orderedCleared(
  cleared: Partial<RestoreCleared>,
): RestoreCleared {
  return Object.fromEntries(
    RESTORE_CLEARED_KEYS.map((key) => [key, cleared[key]]),
  ) as RestoreCleared;
}

/** Base64 of stored ciphertext back to the bytes a `Bytes` column takes. */
export function decodeEncryptedBytes(encoded: string): Uint8Array<ArrayBuffer> {
  const decoded = Buffer.from(encoded, "base64");
  const bytes = new Uint8Array(new ArrayBuffer(decoded.byteLength));
  bytes.set(decoded);
  return bytes;
}
