/**
 * The one declaration of what "Delete All Data" means.
 *
 * The route this feeds used to carry its delete calls inline. That list was
 * correct on the day it was written and then stopped being correct, silently,
 * every time a model was added to `prisma/schema.prisma` — a new table is
 * user-scoped from birth and outside the wipe by default, and nothing anywhere
 * noticed. Sixty-odd tables accumulated on the wrong side of a confirmation
 * dialog that says "permanently delete all your health data".
 *
 * So the list lives here, next to its own exemption list, and
 * `src/__tests__/data-wipe-completeness.test.ts` enumerates the schema and
 * fails when a model belongs to neither. Adding a model to the schema now
 * forces a decision instead of granting a default.
 *
 * ── The boundary ───────────────────────────────────────────────────────────
 *
 * This action erases everything the account owns EXCEPT what is needed to sign
 * in again. Removing the sign-in credentials too would not be data deletion,
 * it would be account deletion — and that has its own route
 * (`src/app/api/settings/account/route.ts`, which deletes the `User` row and
 * lets the schema's `onDelete: Cascade` do the rest).
 *
 * Everything in {@link WIPE_MODELS} is hard-deleted, including rows that were
 * only soft-deleted before: `deleteMany({ where: { userId } })` carries no
 * `deletedAt` filter, so a tombstone goes with the record.
 *
 * ── Why the list is ordered ────────────────────────────────────────────────
 *
 * Correctness does not depend on the order — every child of a wiped model
 * cascades at the database level. The order exists so the per-model counts in
 * the audit row are truthful: delete a parent first and its children are gone
 * before their own `deleteMany` runs, which would report 0 for rows that did
 * exist. Children therefore come before their parents, and the completeness
 * test asserts that property rather than trusting the author.
 */
import { Prisma } from "@/generated/prisma/client";
import { PRE_WIPE_BACKUP_TYPE_PREFIX } from "@/lib/account-deletion/pre-wipe-type";

/**
 * Every user-scoped model this action deletes, children before parents.
 *
 * Names are Prisma model names; {@link wipeDelegateKey} maps each to its
 * client delegate. Keeping model names (not delegate keys) is what lets the
 * completeness test compare this list against `schema.prisma` literally.
 */
export const WIPE_MODELS = [
  // ── Measurements and their derived tiers ────────────────────────────────
  "Measurement",
  // The rollup tier is a per-day, per-metric reconstruction of the same
  // history. A wipe that leaves it behind is not a wipe.
  "MeasurementRollup",
  // The intraday cumulative profile is the hourly shape of a day that the
  // fold kept after deleting the samples it came from. It is that day's
  // record and nothing else holds it, so a wipe that leaves it behind leaves
  // behind an account's activity pattern.
  "IntradayCumulativeProfile",
  // That the fold repair went through this account's means. With the readings
  // gone it describes nothing; without it the repair simply runs once more.
  "MeasurementFoldRepair",
  // The health score as it was shown, one row per local day. Not a cache of
  // the live computation — nothing can rebuild a past day once the readings
  // behind it have moved — so leaving it behind leaves behind a record of how
  // the account was doing, day by day, after a confirmation that said
  // otherwise.
  "HealthScoreRecord",
  // The completion ledger before the reminder it hangs off: it cascades either
  // way, but the child deleted first is what keeps its own count truthful on
  // the audit row (v1.37.20, #223 / iOS #68).
  "MeasurementReminderEvent",
  "MeasurementReminder",

  // ── Medication ──────────────────────────────────────────────────────────
  "MedicationIntakeEvent",
  "MedicationPauseEra",
  "MedicationSideEffect",
  "MedicationInventoryItem",
  "MedicationIntakeImportJob",
  // The account's own category names (v1.40, #1041). No child rows; the
  // medications that name one go with their own entry.
  "MedicationCategoryLabel",
  // The courses (v1.40, #1024), before the medications they cascade from.
  "MedicationCourse",
  // v1.43 — what one unit of a supplement contains. Cascades from the
  // medication; named before it so the count reads true.
  "MedicationIngredient",

  // ── Mood ────────────────────────────────────────────────────────────────
  // The day context, before the entry it hangs off: it cascades either way,
  // but a parent deleted first leaves the child's own count reporting zero for
  // rows that existed, and the confirmation screen quotes those counts.
  "MoodContext",
  // Derived, and wiped anyway. The forecast rows are recomputable from the
  // entries above — which is why they stay out of the backup — but they are
  // still a day-by-day statement about somebody's mood, and leaving them
  // behind after a screen that promised to delete all health data would leave
  // the shape of the record standing where the record used to be.
  "MoodPrediction",
  "MoodEntry",
  "MoodEntryRollup",
  "MoodReminderDispatch",
  "MoodTagHidden",

  // ── Visits ──────────────────────────────────────────────────────────────
  // The three link tables cascade from the encounter AND from the far side
  // they point at — a lab result, a document, a condition episode — so they
  // are deleted before any of those, or their per-model counts read zero on an
  // audit row that claims to say what was removed. The encounter follows its
  // own links; the address book it points at is a parent and goes last.
  // v1.43 adds the remaining relation links (a lab result's document, a
  // visit's medications and doses, a medication's documents and conditions);
  // they cascade from both ends the same way, so they go first for the same
  // reason.
  "EncounterDocumentLink",
  "EncounterLabLink",
  "EncounterConditionLink",
  "EncounterMedicationLink",
  "EncounterVaccinationLink",
  "LabResultDocumentLink",
  "MedicationDocumentLink",
  "MedicationConditionLink",
  "Encounter",
  // The series after the sessions that name it (SetNull), before the
  // practitioners and conditions it names.
  "TreatmentSeries",

  // ── Vaccinations ────────────────────────────────────────────────────────
  // Same ordering argument as the visit links: the document link cascades
  // from the dose AND from the stored document, so it is deleted before
  // either or its count reads zero on the audit row. The dose points at a
  // practitioner and an encounter with SetNull, which is why it goes here,
  // ahead of both.
  "VaccinationDocumentLink",
  "VaccinationRecord",
  // v1.42 (#1005) — the person's own vaccine definitions. After the doses,
  // which point at them with SetNull, so neither count reads short.
  "CustomVaccine",

  // ── Meal entries ────────────────────────────────────────────────────────
  "MealEntry",

  // ── Workout tombstones (deleted workouts' keys) ──────────────────────────
  "WorkoutTombstone",

  // ── Sync exclusions (what an integration keeps out) ─────────────────────
  "SyncExclusion",

  // ── Screen time ─────────────────────────────────────────────────────────
  // The day breakdown beside the SCREEN_TIME measurements, app names sealed.
  "ScreenTimeDay",

  // ── Imaging exams ───────────────────────────────────────────────────────
  // The document link cascades from the exam and from the stored document,
  // so it goes first for a truthful count.
  "ImagingExamDocumentLink",
  "ImagingExam",

  // ── Clinical record ─────────────────────────────────────────────────────
  "MentalHealthAssessment",
  "LabResult",
  // The identities of Health Records readings the person deleted (#1400).
  // Kept, they would make the first import after the wipe skip results for
  // a decision about a record that no longer exists.
  "LabResultImportKey",
  // v1.43 — a marker's other spellings and the merges folded into it. Both
  // cascade from the marker; named before it so their counts read true.
  "BiomarkerAlias",
  "BiomarkerMerge",
  "Biomarker",
  "CustomMetricEntry",
  "MenstrualCycle",
  "CycleDayLog",
  "CycleSymptom",
  "CycleProfile",
  "CyclePrediction",
  "Allergy",
  "FamilyHistoryEntry",
  "IllnessDayLog",
  // Before its definition and before the episode it may point at (SetNull).
  "SymptomEvent",
  // The seizure diary. The doses cascade from their seizure,
  // so they go first for a truthful count; the rule row points at nothing.
  "SeizureRescueDose",
  "SeizureEvent",
  "SeizureClusterAlert",
  "SeizureDiarySettings",
  // v1.42 — the person's life events. Nothing points at them.
  "LifeEvent",
  "EcgRecording",
  "NutrientIntakeDay",

  // ── Activity ────────────────────────────────────────────────────────────
  "WorkoutInsight",
  "WorkoutInsightGenerationClaim",
  "PersonalRecord",
  "StrainTrimpCache",

  // ── Context and engagement ──────────────────────────────────────────────
  "EnvironmentContext",
  "EnvironmentTravelLocation",
  // The home each day counted for, then the saved homes. The days
  // point at a home with SET NULL, so they go first for a truthful count.
  "EnvironmentHomeDay",
  "EnvironmentHome",
  // v1.43 — Dawarich daily movement values. Part of the environment record.
  "DawarichDay",
  "HealthProfileFactRevision",
  "CorrelationPattern",
  "UserHealthProfile",
  "UserAchievement",
  "ArrivalReaction",
  "DismissedPriorityItem",
  "RecommendationFeedback",

  // ── Documents ───────────────────────────────────────────────────────────
  "DocumentContentIndex",
  "DocumentThumbnail",
  "DocumentThumbnailFailure",
  "DocumentConditionLink",
  // The memory of which imported documents the person deleted (#1038). The
  // documents themselves go below; keeping the memory would make a fresh
  // import after the wipe skip files for a decision about a record that no
  // longer exists.
  "DocumentImportKey",
  // Further import keys that resolved to a document by content; a child of
  // the document, removed before it so the counts are truthful.
  "DocumentSourceAlias",
  // The person's own connections to Paperless-ngx / Papra (#1038), with their
  // encrypted API tokens. A wipe that left them would leave a working
  // credential to another system behind an account that erased everything.
  "DocumentSourceConnection",
  // The folders documents are read from (#1617), with a sealed Google service
  // account key: a working credential to another system.
  "DocumentFolderSource",
  "ExtractedFact",
  // v1.40 — background AI runs over a document or a lab scan. A queued scan
  // holds the uploaded report until it is read, and a finished run holds what
  // was read off it; a child of the document, so it goes before it.
  "DocumentAiRun",
  // Why background AI work stopped (#1404). Some rows name a document, so
  // they go with the documents.
  "AiJobFailure",
  "ImportJob",
  // The FHIR Bundle import's ledger of which resources became which rows. A
  // wipe empties the rows it points at, so it goes with them: a later import
  // of the same Bundle writes the records again, as into a fresh account.
  "FhirImportedResource",
  // The folder the Health Connect export is fetched from, with its sealed
  // WebDAV credentials: a working credential to another system.
  "HealthConnectRemoteSource",
  // v1.42 (#1173) — when each HealthKit type last arrived. Diagnostic, but a
  // record of what the account's phone sent and when.
  "HealthKitTypeSync",
  // v1.42 (#959) — handover links, on both sides: the ones minted for this
  // profile, and the ones this account minted for a profile it looks after.
  // The second is the AccountGrant argument: an account that asked for
  // everything of its own to be deleted must not leave a live link behind.
  "ManagedProfileHandover",

  // ── AI ──────────────────────────────────────────────────────────────────
  "CoachConversation",
  "CoachFact",
  "CoachPlan",
  "CoachReminder",
  "CoachUsage",
  "InsightNarrative",
  "InsightStatusCache",
  "ProviderHealth",

  // ── Sharing ─────────────────────────────────────────────────────────────
  // Deleting the row is the revocation: `resolveShareToken` /
  // `resolveShareGateState` both resolve an unknown `tokenHash` to `null`, and
  // null is the same blunt 404 a revoked link gets.
  "ClinicianShareLink",
  // #1350 — the cycle calendar feed, on both sides (see WIPE_OWNER_FIELDS):
  // the feed on this record, and any this account minted on a record it
  // manages. Deleting the row is the revocation, as for the share link.
  "CycleCalendarFeed",
  // The care calendar feed; deleting the row is the revocation.
  "CareCalendarFeed",
  // An Apple Wallet pass of the emergency card (v1.50), before its link (the
  // link's row cascades to it). Its device registrations cascade with it.
  // Deleting the row is the revocation: the web service answers an unknown
  // serial number like a wrong token.
  "WalletPass",
  // The emergency card's QR link; deleting the row is the revocation.
  "EmergencyCardLink",
  // v1.36.0 — account grants, on BOTH sides (see WIPE_OWNER_FIELDS): the ones
  // this account made over its own record, and the ones it holds over someone
  // else's.
  //
  // Deleting rather than revoking, and the difference is worth stating because
  // the domain module refuses to delete these rows anywhere else. Revocation
  // preserves the row precisely because the row is the consent record — but a
  // person who types the confirmation on "Delete All Data" is asking for the
  // record itself to be gone, and the same request already takes their entire
  // audit history and their consent receipts with it. Leaving a grant behind
  // would also leave a delegate holding live access to an account that just
  // erased everything it had.
  "AccountGrant",

  // ── Integrations ────────────────────────────────────────────────────────
  "WithingsConnection",
  "WithingsOAuthState",
  "WhoopConnection",
  "WhoopOAuthState",
  "WhoopConnectTicket",
  "GoogleHealthConnection",
  "GoogleHealthOAuthState",
  "McpOAuthConnection",
  "IntegrationStatus",
  "IntegrationWatch",

  // ── Notification transports ─────────────────────────────────────────────
  "NotificationChannel",
  "PushSubscription",
  "PushAttempt",
  "NotificationEvent",
  // A Guardian egress claim belongs to both the record whose data prompted
  // the notification and the recipient whose channel would receive it. A
  // wipe by either account must remove it; see WIPE_OWNER_FIELDS below.
  "NotificationEgressAuthorization",
  "Device",
  "TelegramScheduledDeletion",
  "TelegramPromptContext",

  // ── API surface and operational trails ──────────────────────────────────
  "StepUpElevation",
  // Cached response envelopes — the bodies are the health payloads the API
  // just returned.
  "IdempotencyKey",
  "DataBackup",
  // The restores run from those copies: which copy, who asked, and how each
  // ended. About this account's record, so they go with it.
  "BackupRestoreJob",
  // What this host last put in the operator's bucket for this account. The
  // objects themselves are deleted by the purge request the wipe writes
  // (`requestOffhostPurge`); this row, saying when they were written, is about
  // this account and goes with it.
  "OffhostBackupState",
  // Where this account stands in the two backup passes. About this account,
  // and meaningless without it.
  "BackupPassAttempt",
  "AuditLog",
  "ConsentReceipt",
  "UserKnownDevice",
  // v1.39 — the setup answers and the step ledger. The USER_RESET block below
  // already puts the wizard of today back to the start; this is the same
  // decision for the needs-based flow, and it belongs on the same side of the
  // line for the same reason: the record the answers were about is gone, so
  // the answers describe nothing.
  "OnboardingRecord",

  // ── Parents, last ───────────────────────────────────────────────────────
  "Medication",
  "MoodTag",
  "MoodTagCategory",
  "CustomMetric",
  "IllnessEpisode",
  "SymptomDefinition",
  // Seizures point here with SetNull; they are already gone above.
  "SeizureTypeProfile",
  "Workout",
  "InboundDocument",
  // Encounters point here with SetNull, so the address book outlives the
  // visits it is attached to and is removed after them.
  "Practitioner",
  "ApiToken",
] as const;

/**
 * User-scoped models this action deliberately keeps, each with the reason.
 *
 * The rule is narrow and stated in the confirmation copy: what the account
 * needs to sign in again survives. Anything added here that is not a sign-in
 * credential needs a reason that survives being read aloud to the person who
 * typed the confirmation.
 */
export const WIPE_EXEMPT: Readonly<Record<string, string>> = {
  FitbitConnection:
    "the removed Fitbit integration's, emptied by migration 0503 and kept one release for rollback safety; nothing in this release reads or writes it, and the next minor drops it",
  FitbitOAuthState:
    "the removed Fitbit integration's, emptied by migration 0503 and kept one release for rollback safety; nothing in this release reads or writes it, and the next minor drops it",
  Session:
    "the signed-in session performing the wipe; deleting it signs the person out mid-action and the account is preserved",
  RefreshToken:
    "per-device sign-in continuity; deleting it signs every paired device out and is account deletion by another name",
  Passkey: "a sign-in credential — without it the account may be unreachable",
  WebauthnMfaCredential:
    "a second-factor credential; removing it weakens the account rather than clearing data",
  MfaRecoveryCode:
    "the second-factor recovery path; removing it can lock the account out permanently",
  MfaChallenge:
    "an in-flight authentication challenge, seconds-lived and swept by its own expiry",
  AuthChallenge:
    "an in-flight WebAuthn challenge, seconds-lived and swept by its own expiry",
  TrustedDevice:
    "the remember-this-device grant that suppresses a second-factor prompt; a sign-in credential",
  OidcNativeHandoff:
    "an in-flight one-time sign-in code, minutes-lived and swept by its own expiry",
  HealthConnectPairing:
    "an in-flight one-time pairing code for an Android device, minutes-lived and cleared with the next code the account mints",
  InviteRedemption:
    "the instance's registration ledger, not the person's record; even account deletion only detaches it (onDelete: SetNull) rather than removing it",
};

/**
 * Models that carry no `userId` and belong to the instance rather than to any
 * account, so no wipe of a single account may touch them.
 *
 * Everything else without a `userId` reaches a wiped or exempt model through a
 * chain of `onDelete: Cascade` relations and needs no entry here; the
 * completeness test proves that reachability rather than assuming it.
 */
export const INSTANCE_SCOPED: Readonly<Record<string, string>> = {
  AppSettings: "instance-wide configuration singleton",
  PushRelayRegistration:
    "this instance's registration at the push relay and its instance key; the operator's switch, not any account's data",
  PushRelayUnbind:
    "relay unbinds owed for device tokens of accounts already erased; tied to no account any more",
  PushEnvelopeKeys:
    "the instance's envelope sender keys and collapse secret; they seal pushes for every account alike",
  EncryptionKeyCanary:
    "one known value per configured encryption key id, checked at boot; belongs to the instance's keys, not to any account",
  RateLimit: "instance-wide rate-limit buckets, keyed by string, self-expiring",
  OAuthCallbackClaim:
    "single-use claims on in-flight OAuth callbacks, keyed on a hash of the state, minutes-lived and swept by expiry; no user id",
  HostMetric: "instance-wide host telemetry, not attributable to an account",
  OffhostBackupKeyUse:
    "per encryption key, when the nightly off-host run last wrote an object needing it; says nothing about any account",
  RestoreDrillOutcome:
    "the monthly restore drill's last verdict for the instance's off-host bucket; says nothing about any account",
  RecoveryReadinessNotice:
    "per backup signal, what the admins were last told; a fact about the instance's backups, not about any account",
  SystemJobAlertNotice:
    "per background queue, what the admins were last told about its failures; a fact about the instance's jobs, not about any account",
  RecoveryKitConfirmation:
    "the instance's recovery kit confirmation (key ids and fingerprints); the confirming admin is a plain id, not a relation",
  DatabaseBackupRun:
    "the instance's ledger of nightly whole-database dumps; describes the server, not any account",
  OffhostPurgeRequest:
    "the deletions an account deletion or wipe asked of the off-host bucket; written by the wipe itself and removed once the bucket holds nothing of the account",
  CycleSymptomCategory:
    "seeded catalogue shared by every account; a user's custom symptoms live on CycleSymptom",
  IllnessSymptom: "seeded symptom catalogue shared by every account",
  InviteToken:
    "the instance's invite ledger; the creator relation cascades on account deletion, and a data wipe keeps the account",
  User: "the account itself — preserved by definition; its columns are handled by USER_RESET / USER_KEPT_FIELDS",
};

/**
 * The `User` columns this action clears, and the value each is reset to.
 *
 * The same rot applies here: a column added to `User` is personal data from
 * birth and outside the reset by default. The completeness test compares these
 * keys against the model's scalar columns, so a new column has to be
 * classified.
 *
 * `Prisma.DbNull` rather than `null` for the JSON columns — on a nullable JSON
 * field `null` is the JSON value `null`, not SQL NULL.
 */
export const USER_RESET = {
  // Body and identity-of-the-record
  heightCm: null,
  dateOfBirth: null,
  gender: null,
  hasDiabetes: false,
  fullName: null,
  displayName: null,
  insurerName: null,
  insuranceNumberEncrypted: null,
  insuranceNumberCountry: null,
  insuranceGroupNumber: null,
  insurerIkNumber: null,
  lastReportPracticeName: null,
  avatarBytes: null,
  avatarContentType: null,
  avatarUpdatedAt: null,

  // Where the person lives — an environment-context input, and a location
  homeTimezone: null,
  homeSince: null,
  homeLocationEncrypted: null,
  environmentAirQualityEnabled: true,
  environmentAqHistoryJson: Prisma.DbNull,

  // Derived AI output cached on the row
  insightsPrivacyMode: "aggregated",
  insightsCachedAt: null,
  insightsCachedTextEncrypted: null,
  insightsCachedLocale: null,
  insightsSnapshotHash: null,
  insightsWarmFailedAt: null,
  insightsBriefingRerollDate: null,
  morningDigestRefreshedOn: null,
  insightsExcludeMetrics: [],
  insightsLayoutJson: Prisma.DbNull,

  // AI provider configuration and keys
  aiProvider: null,
  aiModel: null,
  aiLocalBaseUrl: null,
  aiLocalModel: null,
  aiAnthropicKeyEncrypted: null,
  aiLocalKeyEncrypted: null,
  aiOpenaiKeyEncrypted: null,
  aiCompatBaseUrl: null,
  aiCompatKeyEncrypted: null,
  aiCompatModel: null,
  aiProviderChain: Prisma.DbNull,
  aiNamedChains: Prisma.DbNull,
  aiCoachBudgets: Prisma.DbNull,
  aiResponseTimeoutSeconds: null,
  disableCoach: false,
  aiUsageLevel: null,
  coachPrefsJson: Prisma.DbNull,
  coachLastSeenAt: null,
  documentsAutoAiRead: false,
  // #1403 — a wiped managed profile goes back to the operator's key.
  managedAiSource: "INSTANCE",
  managedAiGuardianId: null,
  managedAiChainId: null,
  labsLocalOcrEnabled: false,
  storeWorkoutRoutes: false,
  codexAccessTokenEncrypted: null,
  codexRefreshTokenEncrypted: null,
  codexTokenExpiresAt: null,
  codexConnectedAt: null,
  codexConnectionStatus: "disconnected",
  useCentralCodex: false,

  // Integration credentials and per-integration state
  telegramBotToken: null,
  telegramChatId: null,
  telegramEnabled: false,
  withingsClientIdEncrypted: null,
  withingsClientSecretEncrypted: null,
  whoopClientIdEncrypted: null,
  whoopClientSecretEncrypted: null,
  // The Fitbit removal note says the imported data stays; after a wipe there
  // is none, so the note goes with it.
  fitbitRemovalNoticeAt: null,
  googleHealthClientIdEncrypted: null,
  googleHealthClientSecretEncrypted: null,
  nightscoutUrlEncrypted: null,
  nightscoutTokenEncrypted: null,
  nightscoutAllowPrivateHost: false,
  dawarichUrlEncrypted: null,
  dawarichApiKeyEncrypted: null,
  dawarichPrefsEncrypted: null,
  dawarichAllowPrivateHost: false,
  garminApiKeyEncrypted: null,
  garminRegion: null,
  garminConnectedAt: null,
  garminKeyExpiresAt: null,
  garminBackfillProgress: Prisma.DbNull,
  garminBackfillCompletedAt: null,
  polarAccessTokenEncrypted: null,
  polarUserIdEncrypted: null,
  polarClientIdEncrypted: null,
  polarClientSecretEncrypted: null,
  ouraAccessTokenEncrypted: null,
  ouraRefreshTokenEncrypted: null,
  ouraClientIdEncrypted: null,
  ouraClientSecretEncrypted: null,
  ouraScopeDenied: Prisma.DbNull,
  ouraBackfillProgress: Prisma.DbNull,
  ouraBackfillCompletedAt: null,
  ouraUserId: null,
  clientAppSharedBy: Prisma.DbNull,
  stravaClientIdEncrypted: null,
  stravaClientSecretEncrypted: null,
  stravaAccessTokenEncrypted: null,
  stravaRefreshTokenEncrypted: null,
  stravaAthleteId: null,
  stravaLastActivityAt: null,
  stravaBackfillCompletedAt: null,
  stravaBackfillResumeBefore: null,
  healthKitConfigJson: Prisma.DbNull,
  healthKitLastSyncedAt: null,
  healthKitLastSyncTrigger: null,
  healthKitLastBackgroundSyncAt: null,
  lastSyncedAt: null,
  sourcePriorityJson: Prisma.DbNull,

  // Choices that describe the record rather than the interface
  thresholdsJson: Prisma.DbNull,
  dashboardWidgetsJson: Prisma.DbNull,
  medicationListLayoutJson: Prisma.DbNull,
  moodTagLayoutJson: Prisma.DbNull,
  documentsLayoutJson: Prisma.DbNull,
  moduleListLayoutJson: Prisma.DbNull,
  activityGoalsJson: Prisma.DbNull,
  nutrientTargetsJson: Prisma.DbNull,
  reportSelectionJson: Prisma.DbNull,
  // A wiped record has nothing to report on: the schedule goes with it.
  reportScheduleJson: Prisma.DbNull,
  modulePreferencesJson: Prisma.DbNull,
  healthScoreConfigJson: Prisma.DbNull,
  globalExcludedInjectionSites: [],
  moodReminderEnabled: false,
  notificationPrefs: Prisma.DbNull,

  // Back to the start of the tour — the record it was built around is gone
  onboardingCompletedAt: null,
  onboardingTourCompleted: false,
  onboardingTourProgressJson: Prisma.DbNull,
} satisfies Prisma.UserUpdateInput;

/**
 * `User` columns the wipe leaves alone, each with the reason. Same contract as
 * {@link WIPE_EXEMPT}: sign-in, identity, and how the interface is rendered.
 */
export const USER_KEPT_FIELDS: Readonly<Record<string, string>> = {
  fitbitClientIdEncrypted:
    "the removed Fitbit integration's, emptied by migration 0503 and kept one release for rollback safety; nothing in this release reads or writes it, and the next minor drops it",
  fitbitClientSecretEncrypted:
    "the removed Fitbit integration's, emptied by migration 0503 and kept one release for rollback safety; nothing in this release reads or writes it, and the next minor drops it",
  id: "the account's primary key",
  username: "the account's sign-in identity",
  email: "the account's sign-in identity and recovery address",
  passwordHash: "a sign-in credential — the account password",
  role: "the account's authorisation level, set by the operator",
  oidcIssuer: "a sign-in credential — the external identity binding",
  oidcSub: "a sign-in credential — the external identity binding",
  createdAt: "when the account was created; the account is preserved",
  environmentActiveHomeId:
    "a foreign key onto EnvironmentHome with ON DELETE SET NULL: the wipe deletes every saved home, which empties it",
  updatedAt: "row bookkeeping maintained by Prisma",
  dashboardWidgetsRevisedAt:
    "lock-token bookkeeping the database moves itself when the wipe resets the document (migration 0554)",
  insightsLayoutRevisedAt:
    "lock-token bookkeeping the database moves itself when the wipe resets the document (migration 0554)",
  medicationListLayoutRevisedAt:
    "lock-token bookkeeping the database moves itself when the wipe resets the document (migration 0554)",
  moodTagLayoutRevisedAt:
    "lock-token bookkeeping the database moves itself when the wipe resets the document (migration 0554)",
  modulePreferencesRevisedAt:
    "lock-token bookkeeping the database moves itself when the wipe resets the document (migration 0554)",
  notificationPrefsRevisedAt:
    "lock-token bookkeeping the database moves itself when the wipe resets the document (migration 0554)",
  coachPrefsRevisedAt:
    "lock-token bookkeeping the database moves itself when the wipe resets the document (migration 0554)",
  healthScoreConfigRevisedAt:
    "lock-token bookkeeping the database moves itself when the wipe resets the document (migration 0554)",
  managedProfileAt:
    "whether this record is one somebody else runs — account shape, not record content. Clearing it would strip the guardian's reach from a record that has no credentials of its own, leaving an account nobody can open, administer or delete. Emptying a record is not emancipating the person in it.",
  totpSecretEncrypted: "a second-factor credential",
  totpConfirmedAt: "second-factor enrolment state",
  totpLastStep:
    "second-factor replay guard; clearing it re-opens a replay window",
  mfaEnforced: "the operator's per-account second-factor policy",
  passkeyUpgradeNudgeDismissed:
    "an interface nudge the person already dismissed",
  adminNoticesDismissed:
    "one-time admin notices this admin already dismissed; interface state, not record content",
  walletRelayHintDismissed:
    "the Wallet relay prompt the person already dismissed; interface state, not record content",
  walletReadyPushDismissed:
    "the person's no to the Wallet ready push; a notification preference, not record content",
  dismissedHints:
    "one-time hints the person already put away; interface state, not record content",
  timezone: "an interface preference — how dates and times are rendered",
  locale: "an interface preference — which language the interface speaks",
  unitPreference: "an interface preference — metric or imperial rendering",
  timeFormat: "an interface preference — 12- or 24-hour rendering",
  dateFormat: "an interface preference — date-order rendering",
  weekStart: "an interface preference — the first day of the week",
  glucoseUnit: "an interface preference — mg/dL or mmol/L rendering",
  medicineRegistry:
    "an interface preference — which official registry the leaflet search opens, not record content",
  showNavCounts:
    "an interface preference — whether the navigation shows its counts, not record content",
  disclaimerAcknowledgedAt:
    "the account's acknowledgement of the medical disclaimer, which is about the app and not about the record",
  disclaimerAcknowledgedVersion:
    "the version of the medical disclaimer the account acknowledged",
  documentQuotaBytes:
    "a per-account storage quota set by the operator, not by the person",
  syncResetAt:
    "sync bookkeeping, not record content: the wipe sets it to its own time rather than clearing it, so a paired client's delta cursor from before the wipe is refused and the client starts over",
  deletionRequestedAt:
    "the account's deletion lifecycle, not record content; an account pending deletion is locked and cannot ask for a wipe, so this is null whenever one runs",
  deletionPurgeAt:
    "the account's deletion lifecycle, not record content; null whenever a wipe runs, for the same reason",
  deletionRequestedById:
    "the account's deletion lifecycle, not record content; null whenever a wipe runs, for the same reason",
};

/**
 * Wiped models that do NOT carry a `userId`, and the columns that say the row
 * belongs to an account.
 *
 * The convention is one `userId` column and almost every table keeps it. A
 * table that relates two accounts cannot: an account grant names an owner and
 * a delegate, and a wipe by either of them has to take the row.
 *
 * Declared here rather than at the wipe route, so the route keeps asking for
 * exactly one thing — "delete this model's rows for this account" — and the
 * question of what "for this account" means for a given model stays in the
 * file that already answers every other question about the wipe.
 * `resolveWipeDelegate` (wipe-delegates.ts) translates; the route is unaware.
 */
export const WIPE_OWNER_FIELDS: Readonly<Record<string, readonly string[]>> = {
  // The record owner owns the import payload. The actor is durable audit
  // attribution and must not let deleting a manager erase another record's
  // import history.
  MedicationIntakeImportJob: ["recordUserId"],
  NotificationEvent: ["recordUserId"],
  NotificationEgressAuthorization: ["recordUserId", "recipientUserId"],
  ManagedProfileHandover: ["profileId", "createdById"],
  // #1350 — the record the feed serves, and the carrier who minted it.
  CycleCalendarFeed: ["userId", "createdById"],
  // The same for the care calendar feed and the emergency card link a
  // guardian made for a managed profile.
  CareCalendarFeed: ["userId", "createdById"],
  EmergencyCardLink: ["userId", "createdById"],
  // A wallet pass on this record, and one this account made as the guardian
  // of a managed profile.
  WalletPass: ["userId", "createdById"],
  // Both sides. Wiping only the grantor side would leave the account still
  // holding read access to other people's records after it asked for
  // everything of its own to be deleted.
  AccountGrant: ["grantorId", "granteeId"],
};

/**
 * Models the ADMIN wipe keeps although the per-account wipe deletes them.
 *
 * `DELETE /api/admin/data` is the same action pointed at every account at
 * once: the operator clearing a box before handing it on. It therefore reads
 * {@link WIPE_MODELS} rather than a list of its own — that list was written
 * inline once and had drifted to nine tables against a schema of a hundred and
 * twenty-two by the time anybody counted.
 *
 * The two actions differ in exactly one place, and it is written here rather
 * than folded into the route so the difference has to be argued for.
 */
export const ADMIN_WIPE_EXEMPT: Readonly<Record<string, string>> = {
  AccountGrant:
    "a grant is the only way into a managed profile — that record has no credentials of its own, so deleting every grant at once would leave a set of accounts nobody can open, administer or delete. This action preserves accounts by definition, and an access edge without the record behind it is not personal data: everything those profiles hold is wiped with everyone else's.",
};

/**
 * Every model the admin wipe deletes, for all accounts, children first.
 *
 * Derived, so a model added to {@link WIPE_MODELS} is in both wipes at once
 * and a model excused from this one has to say why above.
 */
export const ADMIN_WIPE_MODELS: readonly string[] = WIPE_MODELS.filter(
  (model) => !(model in ADMIN_WIPE_EXEMPT),
);

/**
 * Budget for a wipe transaction.
 *
 * Prisma's default interactive-transaction timeout is 5 s, which was already
 * optimistic for thirteen `deleteMany` statements and is not survivable for
 * the full model set on an account with a large import behind it — let alone
 * for the admin wipe, which runs the same set across every account. The whole
 * action is one transaction on purpose: a half-applied wipe is worse than
 * none, because the person is told it succeeded either way.
 */
export const WIPE_TRANSACTION_TIMEOUT_MS = 120_000;
export const WIPE_TRANSACTION_MAX_WAIT_MS = 15_000;

/** Prisma client delegate key for a model name (`MoodEntry` → `moodEntry`). */
export function wipeDelegateKey(model: string): string {
  return model.charAt(0).toLowerCase() + model.slice(1);
}

/**
 * The `where` that selects one account's rows of `model`.
 *
 * `{ userId }` for the convention, an `OR` over the declared owner columns for
 * the models that relate two accounts.
 */
export function wipeWhere(model: string, userId: string): object {
  const fields = WIPE_OWNER_FIELDS[model];
  const owned = fields
    ? { OR: fields.map((field) => ({ [field]: userId })) }
    : { userId };
  const kept = WIPE_KEPT_ROWS[model];
  return kept ? { AND: [owned, kept.keep] } : owned;
}

/**
 * Rows of a wiped model the per-account wipe leaves in place, each with the
 * reason. Unlike {@link WIPE_EXEMPT}, which spares a whole model, this spares
 * named rows of a model whose every other row goes.
 *
 * The admin wipe of every account ignores it: the operator clearing the host
 * asked for nothing to stay.
 */
export const WIPE_KEPT_ROWS: Readonly<
  Record<string, { keep: object; reason: string }>
> = {
  DataBackup: {
    keep: { NOT: { type: { startsWith: PRE_WIPE_BACKUP_TYPE_PREFIX } } },
    reason:
      "the account copies taken before a wipe (`PRE_WIPE_<ms>`), the current one included: it is written immediately before this transaction so the wipe can be undone during the deletion grace window, and the account-deletion purge job deletes each one when its window ends",
  },
};
