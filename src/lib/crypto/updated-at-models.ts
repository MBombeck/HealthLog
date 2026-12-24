/**
 * The registry models that carry a Prisma `@updatedAt` column. Re-sealing a
 * value under a new key is not an edit, so the rotation carries each row's
 * own `updatedAt` through the write instead of letting Prisma stamp the run
 * time: the Coach panel orders conversations by it and it is the sync cursor
 * for measurements and mood entries. `encrypted-columns.test.ts` derives the
 * set from `schema.prisma` and fails when it drifts.
 */
export const UPDATED_AT_MODELS: ReadonlySet<string> = new Set([
  "Allergy",
  "Biomarker",
  "CoachConversation",
  "CoachFact",
  "CoachPlan",
  "CoachReminder",
  "CycleDayLog",
  "CycleProfile",
  "DawarichDay",
  "DocumentContentIndex",
  "DocumentFolderSource",
  "DocumentSourceConnection",
  "DocumentThumbnail",
  "EcgRecording",
  "Encounter",
  "EncounterQuestion",
  "EnvironmentContext",
  "EnvironmentHome",
  "EnvironmentHomeDay",
  "EnvironmentTravelLocation",
  "ExtractedFact",
  "FamilyHistoryEntry",
  "GoogleHealthConnection",
  "HealthConnectRemoteSource",
  "IllnessDayLog",
  "IllnessEpisode",
  "InboundDocument",
  "InsightNarrative",
  "InsightStatusCache",
  "ImagingExam",
  "IntegrationStatus",
  "MealEntry",
  "LabResult",
  "LifeEvent",
  "Measurement",
  "Medication",
  "MedicationCategoryLabel",
  "MedicationCourse",
  "MedicationInventoryItem",
  "MentalHealthAssessment",
  "MoodContext",
  "MoodEntry",
  "PushEnvelopeKeys",
  "PushRelayRegistration",
  "NotificationChannel",
  "Practitioner",
  "ScreenTimeDay",
  "SeizureEvent",
  "SeizureTypeProfile",
  "SymptomDefinition",
  "SymptomEvent",
  "TreatmentSeries",
  "User",
  "UserHealthProfile",
  "VaccinationRecord",
  "WalletPassRegistration",
  "WhoopConnection",
  "WithingsConnection",
  "Workout",
]);

/**
 * The `where` filter and `data` fields that keep a row's `updatedAt` through
 * a storage-only write: match on the value read (a row edited meanwhile is
 * left for the next run, as Prisma's P2025) and write it back unchanged.
 * Empty for a model without the column.
 */
export function preserveUpdatedAt(
  model: string,
  updatedAt: unknown,
): { updatedAt?: Date } {
  return UPDATED_AT_MODELS.has(model) && updatedAt instanceof Date
    ? { updatedAt }
    : {};
}
