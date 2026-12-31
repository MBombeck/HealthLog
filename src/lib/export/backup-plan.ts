/**
 * The one declaration of what a backup contains, and what it leaves out.
 *
 * The wipe plan next door ({@link ../data-wipe/wipe-plan}) answers the mirror
 * question and got the same treatment for the same reason: a list that was
 * right the day it was written, then quietly stopped being right every time a
 * model was added. On the delete side that meant data survived a wipe. On this
 * side it means data does not survive a restore, which is worse, because a
 * wipe at least tells you it happened.
 *
 * ── Why this list is longer than the wipe list ──────────────────────────────
 *
 * The wipe may lean on the database: deleting a `Medication` cascades to its
 * schedules, dose changes and inventory events, so the wipe plan never has to
 * name them. **A restore has no cascade.** Every child has to be carried
 * and re-inserted explicitly: sixteen models the wipe never names are here.
 *
 * ── The three verdicts ──────────────────────────────────────────────────────
 *
 * `BACKED_UP`   — the account would lose something real if this were missing.
 *
 *                 Split in two below, because "must be carried" and "is
 *                 carried" are different claims and this file used to make
 *                 only the first. {@link TWO_ENDED_MODELS} names the models
 *                 with BOTH a payload reader and a restore branch, checked by
 *                 the guard beside this file. {@link COVERAGE_PENDING} names
 *                 the rest, each with what an account loses meanwhile.
 *
 *                 An earlier draft of this comment claimed the two-ended guard
 *                 in the present tense. It did not exist then. That is the same
 *                 defect this file was written to prevent, so it is recorded
 *                 rather than quietly corrected — and it is why the guard now
 *                 reads the source rather than trusting a list.
 *
 *                 Reading the source is not watching the data move, so the
 *                 claim is settled end to end in `tests/integration/
 *                 backup-round-trip.test.ts`: it seeds, exports, deletes and
 *                 restores a row of every model named here.
 * `DERIVED`     — recomputable from `BACKED_UP` rows. Leaving it out loses
 *                 nothing; the reason names what recomputes it.
 * `NOT_IN_BACKUP` — deliberately excluded. Credentials that must not travel,
 *                 provider handshake state that is meaningless on another
 *                 host, ledgers whose value is that they were written here.
 *
 * Every entry carries its reason in prose. "Obvious" is not a reason.
 */

/** A model whose absence from a restore would lose something the account owns. */
export const BACKED_UP_MODELS = [
  // ── Measurements ──────────────────────────────────────────────────────────
  "Measurement",
  // Not derived, despite looking it. The hourly shape of a cumulative day is
  // folded out of the per-sample rows in the transaction that deletes them, so
  // past the 36-hour grace window nothing is left to rebuild it from; without
  // it a restore resets the same-time baseline to "still learning" for weeks.
  "IntradayCumulativeProfile",

  // ── Medications, and everything hanging off one ───────────────────────────
  // The parent alone restores a drug list with no schedule, history or stock,
  // a shape the app renders without complaint, which is why it was missed.
  "Medication",
  "MedicationSchedule",
  "MedicationScheduleRevision",
  "MedicationDoseChange",
  "MedicationIntakeEvent",
  "MedicationPauseEra",
  // #2247 — nested in the merged medication, disaster-recovery files only.
  "MedicationMerge",
  "MedicationMergeDose",
  "MedicationSideEffect",
  "MedicationEfficacyTarget",
  "MedicationInventoryItem",
  "MedicationInventoryEvent",
  // The clinical category the person filed each medication under. Before
  // v1.40 this was a raw table the app created at runtime and judged under
  // RAW_SQL_TABLES; it rides inside its medication (`category`) in both
  // formats and is written back in the restore transaction. Without it every
  // restored medication reads as Other.
  "MedicationCategoryAssignment",
  // The categories the person named themselves (v1.40, #1041). A medication
  // filed under one carries its key; without the row the key reads as Other.
  "MedicationCategoryLabel",
  // The courses (v1.40, #1024). Once a second one exists the earlier spans
  // live here and nowhere else; the medication row keeps only the latest.
  "MedicationCourse",

  // ── Mood ──────────────────────────────────────────────────────────────────
  "MoodEntry",
  "MoodContext",
  "MoodEntryTagLink",
  "MoodTag",
  "MoodTagCategory",
  "MoodTagHidden",

  // ── Clinical record ───────────────────────────────────────────────────────
  "MentalHealthAssessment",
  "LabResult",
  "LabResultImportKey", // Deleted Health Records readings: `labs-backup.ts`.
  "FhirImportedResource", // FHIR Bundle import ledger: `fhir-import-ledger-backup.ts`.
  "Biomarker",
  "Allergy",
  "FamilyHistoryEntry",
  "IllnessEpisode",
  "IllnessDayLog",
  "IllnessSymptomLink",
  // v1.40 — the person's own symptoms and every occurrence of them. Nothing
  // else holds either; a restore without them loses the history outright.
  "SymptomDefinition",
  "SymptomEvent",
  // The seizure diary (#1368); nothing else holds any of it.
  "SeizureTypeProfile",
  "SeizureEvent",
  "SeizureRescueDose",
  "SeizureDiarySettings",
  // Imaging exams (#1672) and the links filing their documents.
  "ImagingExam",
  "ImagingExamDocumentLink",
  // v1.42 — the person's life events, the timeline's anchors. Written by the
  // person and held nowhere else.
  "LifeEvent",
  "EcgRecording",
  "UserHealthProfile",
  "HealthProfileFactRevision",
  "MeasurementReminder",
  // The Vorsorge completion ledger (v1.37.20, #223 / iOS #68). Looks derived
  // and is the opposite: the reminder engine is single-cursor, so each satisfy
  // overwrites the previous one on the reminder row and this table is the only
  // copy of everything before the latest. Nothing can rebuild it, which is the
  // exact test for BACKED_UP.
  "MeasurementReminderEvent",

  // ── Cycle ─────────────────────────────────────────────────────────────────
  "CycleProfile",
  "MenstrualCycle",
  "CycleDayLog",
  "CycleSymptom",
  "CycleSymptomLink",

  // ── Custom metrics ────────────────────────────────────────────────────────
  "CustomMetric",
  "CustomMetricEntry",
  "CorrelationPattern",
  // Reads like a derived tier and is not one: once a past day's readings are
  // corrected, re-synced or grown, nothing reproduces what that day said. The
  // row is the only copy of the number the account saw, so BACKED_UP.
  "HealthScoreRecord",

  // ── Activity and nutrition ────────────────────────────────────────────────
  "Workout",
  "WorkoutRoute",
  "WorkoutSamples",
  "WorkoutTombstone", // Deleted workouts' keys: `workouts-backup.ts`.
  "NutrientIntakeDay",
  "MealEntry",
  "BpHomeWeek", // When a guided week ran: `bp-home-weeks-backup.ts`.
  "MealImportKey", // Deleted meals' keys: `nutrients-backup.ts`.
  "SyncExclusion", // What an integration keeps out: `sync-exclusions-backup.ts`.
  // The folders documents are read from (#1617), without their keys:
  // `document-folders-backup.ts`.
  "DocumentFolderSource",
  // What a screen-time day's minutes went to. The day figures are
  // measurements; nothing rebuilds the category split once the phone has
  // dropped its usage events (about a week).
  "ScreenTimeDay",
  "PersonalRecord",
  "UserAchievement",

  // ── Environment ───────────────────────────────────────────────────────────
  "EnvironmentContext",
  "EnvironmentTravelLocation",
  "EnvironmentHome",
  "EnvironmentHomeDay",

  // ── Documents ─────────────────────────────────────────────────────────────
  "InboundDocument",
  "DocumentContentIndex", // The only copy of a paid transcription.
  "DocumentConditionLink",
  "ExtractedFact",
  "DocumentImportKey", // Deleted imports' keys: `document-filing-backup.ts`.

  // ── Visits ────────────────────────────────────────────────────────────────
  "Practitioner",
  "TreatmentSeries",
  "TreatmentSeriesConditionLink",
  "Encounter",
  "EncounterQuestion",
  "EncounterDocumentLink",
  "EncounterLabLink",
  "EncounterConditionLink",

  // ── Vaccinations ──────────────────────────────────────────────────────────
  // An immunization history is the one part of a health record that has no
  // other copy: the paper Pass is the original, and once it has been
  // transcribed the transcription is what the person relies on. Nothing
  // re-syncs it from a provider.
  "VaccinationRecord",
  "VaccinationDocumentLink",
  // v1.42 (#1005) — the person's own vaccine definitions. A dose logged
  // against one resolves its antigens and booster rule through it, so a
  // restore without them leaves those doses as bare names.
  "CustomVaccine",

  // ── Coach ─────────────────────────────────────────────────────────────────
  // The transcript — conversation, message, attachment — travels; see
  // `src/lib/export/coach-backup.ts`. What is still owed is the Coach's
  // MEMORY: the facts, plans and reminders it carries between threads. Each of
  // those addresses a conversation by `sourceConversationId`, so they follow
  // the transcript rather than lead it.
  "CoachConversation",
  "CoachMessage",
  "CoachConversationDocument",
  "CoachFact",
  "CoachPlan",
  "CoachReminder",

  // ── Preferences and consent ───────────────────────────────────────────────
  // `NotificationPreference` used to sit here. It moved to the deliberate
  // exclusions: it addresses a notification channel by a hard foreign key, and
  // the channel itself is excluded for carrying secrets, so there is nothing
  // for a restored preference to attach to.
  "ReminderPhaseConfig",
  "ConsentReceipt",
  // The setup answers. Nothing recomputes them: the module map they produced
  // survives on the `User` row, but the map says what is switched on, not that
  // the person said they take medication daily and have a visit next month. A
  // restore without the row opens a blank questionnaire for somebody who has
  // already answered it.
  "OnboardingRecord",

  // ── v1.43 ─────────────────────────────────────────────────────────────────
  // A marker's other spellings and its merge ledger, a supplement's
  // composition, the Dawarich daily values, and the five relation links that
  // close the relation matrix. Each is owned data nothing recomputes; each is
  // on COVERAGE_PENDING until its section carries it (the composition does:
  // TWO_ENDED_MODELS). The relation links travel since the release that
  // introduces them (`src/lib/export/relation-links-backup.ts`).
  "BiomarkerAlias",
  "BiomarkerMerge",
  "BiomarkerUnit", // A marker's unit factors, as `units[]` on the marker.
  "MedicationIngredient",
  "DawarichDay",
  "LabResultDocumentLink",
  "EncounterMedicationLink",
  "EncounterVaccinationLink",
  "MedicationDocumentLink",
  "MedicationConditionLink",
] as const;

/**
 * The files that carry a backed-up model OUT of the database, and the files
 * that put one back.
 *
 * Declared rather than discovered, because discovery is what keeps going
 * wrong here. A previous review grepped the restore ROUTE, concluded the cycle
 * data was never restored, and had to retract it publicly: the route delegates
 * to `restoreCycleData`, and a grep of the route alone lies. The profile and
 * custom-metric pair added later delegates the same way, on purpose.
 *
 * Keeping both lists here means a new section has to say where its two ends
 * live, and the guard reads those files instead of guessing which ones matter.
 */
export const BACKUP_WRITER_FILES: readonly string[] = [
  "src/lib/export/measurements-backup.ts",
  "src/lib/export/labs-backup.ts",
  "src/lib/export/illness-backup.ts",
  "src/lib/export/allergies-backup.ts",
  "src/lib/export/family-history-backup.ts",
  "src/lib/export/workouts-backup.ts",
  "src/lib/export/nutrients-backup.ts",
  "src/lib/export/bp-home-weeks-backup.ts",
  "src/lib/export/sync-exclusions-backup.ts",
  "src/lib/export/document-folders-backup.ts",
  "src/lib/export/screen-time-backup.ts",
  "src/lib/export/documents-backup.ts",
  "src/lib/export/document-text-backup.ts",
  "src/lib/export/medications-backup.ts",
  "src/lib/export/medication-merges-backup.ts",
  "src/lib/export/mood-backup.ts",
  // Measurements are read through this pager, not directly — the "caller
  // delegates" mistake this list exists to prevent, caught on its first run.
  "src/lib/export/paged-measurements.ts",
  // The illness day-log's symptom include is a shared constant living here,
  // not a literal in the records writer. Same "the caller delegates" shape as
  // the measurement pager above, found the same way: by a check that stopped
  // accepting one model's relation write as proof about another's.
  "src/lib/illness/dto.ts",
  "src/lib/export/profile-backup.ts",
  "src/lib/export/intraday-profile-backup.ts",
  "src/lib/export/health-score-backup.ts",
  // Visits, the address book and the three link tables. Each model reads
  // through its OWN delegate here rather than riding a relation, because
  // `documentLinks` is a field name on two different models and a
  // relation-shaped proof would be attributed to whichever one a matcher found
  // first — the `symptomLinks` confusion, avoided by construction.
  "src/lib/export/visits-backup.ts",
  // The questions of a visit, riding inside it both ways.
  "src/lib/export/visit-questions-backup.ts",
  // Treatment series, the visits section's second half, same arrangement.
  "src/lib/export/treatment-series-backup.ts",
  // The immunization log and its document link, same arrangement for the same
  // reason: `documentLinks` is a field name on three models now, so each of
  // these reads through its OWN delegate here.
  "src/lib/export/vaccinations-backup.ts",
  // The Vorsorge reminders and their completion ledger, both ends beside each
  // other like the visits and vaccinations above.
  "src/lib/export/reminders-backup.ts",
  // The Coach transcript, same arrangement. `attachments` is a relation name
  // this file shares with nothing else, but each model still reads through its
  // own delegate here for the reason the visits comment gives.
  "src/lib/export/coach-backup.ts",
  // The screener history and the consent record, disaster-recovery only. The
  // reasons for that live in the module itself.
  "src/lib/export/sensitive-backup.ts",
  // What a document was filed against and what was read out of it. The
  // documents themselves are read by `documents-backup.ts`; these two read
  // through their OWN delegates here, for the reason the visits comment gives.
  "src/lib/export/document-filing-backup.ts",
  // The bests and the badges, and the environmental history with the location
  // periods that explain it. Two files rather than one because they are two
  // unrelated parts of the record, both with their ends beside each other for
  // the reason the visits comment gives.
  "src/lib/export/awards-backup.ts",
  "src/lib/export/environment-backup.ts",
  "src/lib/export/environment-homes-backup.ts",
  // The needs-based setup answers, both ends beside each other for the reason
  // the visits comment gives.
  "src/lib/export/onboarding-backup.ts",
  // The ECG strips, same arrangement again. The recording reads through its
  // OWN delegate here rather than riding the measurement it references,
  // because that reference is a pointer between two independently carried
  // tables and not a parent-child ride.
  "src/lib/export/ecg-backup.ts",
  // The person's own symptoms, both ends beside each other; the occurrences
  // ride inside their definition (`include: { events }` out, `events: {
  // create }` back), the way a medication's side effects do.
  "src/lib/export/symptoms-backup.ts",
  // The person's life events, both ends beside each other (v1.42).
  "src/lib/export/life-events-backup.ts",
  "src/lib/export/fhir-import-ledger-backup.ts",
  // The seizure diary; the doses ride inside their seizure both ways.
  "src/lib/export/seizures-backup.ts",
  // Imaging exams and their document links, both ends beside each other.
  "src/lib/export/imaging-backup.ts",
  // The five relation links that close the relation matrix (v1.43), both
  // ends beside each other, each through its OWN delegate.
  "src/lib/export/relation-links-backup.ts",
  "src/lib/cycle/backup.ts",
  // The medication category, read and written through its one helper.
  "src/lib/medication-category.ts",
];

const WRITER_FILES_WITHOUT_RESTORE = new Set([
  "src/lib/export/measurements-backup.ts",
  "src/lib/export/medications-backup.ts",
  "src/lib/export/mood-backup.ts",
  "src/lib/export/paged-measurements.ts",
  "src/lib/illness/dto.ts",
]);

export const BACKUP_RESTORE_FILES: readonly string[] = [
  "src/lib/export/measurements-restore.ts",
  "src/lib/export/medications-restore.ts",
  "src/lib/export/mood-restore.ts",
  // The visits' three link tables, written after the encounters.
  "src/lib/export/visit-links-restore.ts",
  ...BACKUP_WRITER_FILES.filter(
    (file) => !WRITER_FILES_WITHOUT_RESTORE.has(file),
  ),
];

/**
 * Backed-up models that genuinely travel BOTH ways.
 *
 * The guard checks each of these against the files above: a read in a writer
 * file and a write in a restore file, counting a relation carried inside its
 * parent (`include: { schedules: true }` out, `schedules: { create: … }` back)
 * as covered, because that is how the child rows actually ride.
 *
 * A model moves onto this list when its two ends land, never before. That is
 * the whole point of the split — a verdict of `BACKED_UP` is an intention, and
 * an intention is what the nutrient day totals had while a restore was throwing
 * them away and reporting success.
 *
 * Frozen as a literal tuple so {@link TwoEndedModel} can key the round-trip
 * test's seed registry. Adding a name here without seeding a row for it is then
 * a compile error rather than a silently unproven claim.
 */
export const TWO_ENDED_MODELS = [
  "Measurement",
  "IntradayCumulativeProfile",
  "Medication",
  "MedicationSchedule",
  "MedicationIntakeEvent",
  "MedicationSideEffect",
  "MedicationPauseEra",
  // #2247 — nested in the merged medication, disaster-recovery files only.
  "MedicationMerge",
  "MedicationMergeDose",
  "MedicationDoseChange",
  "MedicationCategoryAssignment",
  "MedicationCategoryLabel",
  "MedicationCourse",
  // v1.43 — a supplement's composition, nested in its medication both ways.
  "MedicationIngredient",
  "MoodEntry",
  "MoodContext",
  "MoodEntryTagLink",
  "MoodTag",
  "LabResult",
  "LabResultImportKey",
  "FhirImportedResource",
  "Biomarker",
  "Allergy",
  "FamilyHistoryEntry",
  "IllnessEpisode",
  "IllnessDayLog",
  "IllnessSymptomLink",
  "SymptomDefinition",
  "SymptomEvent",
  "SeizureTypeProfile",
  "SeizureEvent",
  "SeizureRescueDose",
  "SeizureDiarySettings",
  "ImagingExam",
  "ImagingExamDocumentLink",
  "LifeEvent",
  "UserHealthProfile",
  "HealthProfileFactRevision",
  "CycleProfile",
  "MenstrualCycle",
  "CycleDayLog",
  "CycleSymptom",
  "CycleSymptomLink",
  "CustomMetric",
  "CustomMetricEntry",
  "CorrelationPattern",
  "HealthScoreRecord",
  "Workout",
  "WorkoutTombstone",
  "NutrientIntakeDay",
  "MealEntry",
  "BpHomeWeek",
  "MealImportKey",
  "SyncExclusion",
  "DocumentFolderSource",
  "ScreenTimeDay",
  "InboundDocument",
  // Visits travel both ways from the release that introduces them. A
  // COVERAGE_PENDING neighbour already says what the alternative costs — the
  // filing between documents and conditions is lost. Leaving the visit links
  // pending would return visits and documents with nothing between them — the
  // same loss, one layer deeper — so the links land carried rather than owed.
  "Practitioner",
  "TreatmentSeries",
  "TreatmentSeriesConditionLink",
  "Encounter",
  "EncounterQuestion",
  "EncounterDocumentLink",
  "EncounterLabLink",
  "EncounterConditionLink",
  // Doses travel both ways from the release that introduces them, and the
  // link with them. `DocumentConditionLink` was the register entry that said
  // what the alternative costs — documents and conditions both restore, the
  // filing between them does not — and it has since landed carried itself, at
  // the bottom of this list. Repeating that debt here would have returned a
  // restored Impfpass scan and a restored dose with nothing between them,
  // which is the same regret against a record a person cannot reconstruct
  // from anywhere else.
  "VaccinationRecord",
  "VaccinationDocumentLink",
  "CustomVaccine",
  // The Vorsorge reminders, off the debt register at last (v1.37.20, #223 /
  // iOS #68), and the completion ledger carried with them from the release
  // that introduces it. The pairing is deliberate: the ledger arriving is
  // what turned "a restore leaves the account silent" from an inconvenience
  // into a history loss, because the single-cursor engine keeps no other copy
  // of past satisfies and skips. Restoring the reminder without its ledger
  // would hand back a cadence with no evidence it was ever followed; the two
  // land together. The encounter and vaccination `reminderId` references stop
  // dropping to NULL in the same release — the rows they name come back now.
  "MeasurementReminder",
  "MeasurementReminderEvent",
  // The Coach's transcript. The register entry for the messages called them
  // "the largest volume of free text an account owns after its documents",
  // and until now a restored account got a Coach that had never spoken to it.
  // The three travel together because two of them are meaningless alone: a
  // turn without its thread has nowhere to hang, and an attachment names a
  // pairing rather than a thing.
  //
  // `documentScoped` is the field that makes this more than history. It is a
  // permanent fence — no code path lowers it — so a restore that let it
  // default to false would hand the tool loop back to precisely the
  // conversations the fence exists to keep away from it, invisibly. It is
  // carried and asserted, not defaulted.
  "CoachConversation",
  "CoachMessage",
  "CoachConversationDocument",
  // And what the Coach keeps between threads. The transcript alone restores an
  // account with every word of every conversation and a Coach that has to be
  // told its own history again.
  //
  // Both of the references here — `sourceConversationId` on all three,
  // `relatedPlanId` on the reminder — are bare id columns with no foreign key,
  // so a value pointing at nothing costs no error and just stops meaning
  // anything. The restore resolves them against what it wrote and reports what
  // it could not, rather than writing a pointer it knows is dead.
  "CoachFact",
  "CoachPlan",
  "CoachReminder",
  // The packs on the shelf and the ledger behind their counts. The two travel
  // together because the register itself paired them: without the events the
  // count "cannot be rebuilt even in principle", and without the packs the
  // events are a list of deltas against nothing.
  //
  // `unitsRemaining` is restored verbatim rather than recomputed from the
  // ledger. It is the value the server had resolved and the person was shown,
  // and every low-stock reminder already sent was computed from it — a restore
  // that recalculated would disagree with the account's own history.
  "MedicationInventoryItem",
  "MedicationInventoryEvent",
  // The mood taxonomy the account shaped for itself. The category is not a
  // nicety: `MoodTag.categoryId` is a real foreign key, so a category the
  // person created and the file did not carry made the restore violate a
  // constraint and roll the WHOLE account back. The register described this as
  // custom tags landing in a grouping that no longer exists; measured, it was
  // a 500 and an empty account.
  //
  // The hidden set travels by KEY rather than id, because what people hide is
  // almost always a seeded tag whose id differs on every instance.
  "MoodTagCategory",
  "MoodTagHidden",
  // Per-drug reminder phase timings: one row per medication, nested inside it,
  // needing nothing the drug does not already bring. The register filed it
  // next to the notification preferences as "the same shape of loss". It is
  // not the same shape at all — this one hangs off something that travels,
  // which is exactly why it could be cleared in an afternoon and the other
  // could not be cleared at all.
  "ReminderPhaseConfig",
  // Two models that ride in a disaster-recovery file and deliberately not in a
  // portable one. Everywhere else that split is about ENCODING; here it is
  // about whether the row should leave the instance at all, and the two
  // reasons are different from each other. Both are written out in
  // `src/lib/export/sensitive-backup.ts`, and the portable file discloses the
  // omission in its own manifest rather than reporting an account that has
  // neither.
  "MentalHealthAssessment",
  "ConsentReceipt",
  // What the vault was sorted into, and what was read out of it. The register
  // called the first "a restored vault is unsorted" and the second
  // "re-derivable only by re-running the extraction against a provider, at the
  // operator's cost". The second understated it: what a re-run cannot produce
  // is the REVIEW DECISION on each fact, and every column holding one defaults
  // to "nobody has looked at this yet". The confirm endpoint acts on a PENDING
  // fact by committing it into the structured store, so a restore that
  // defaulted them would offer an already-committed reading for approval a
  // second time and write a second lab result behind it.
  //
  // Both references are real foreign keys, unlike the Coach's, so the failure
  // they guard against is not a dead pointer but an aborted transaction: the
  // builder carries a filing or a fact only when both of its ends are carried,
  // and the restore drops and names what a hand-edited file still cannot
  // place. `committedRecordId` is the one bare id column here, and it is
  // nulled together with its type when it resolves to nothing.
  "DocumentConditionLink",
  "ExtractedFact",
  "DocumentContentIndex", // Inside its document: `document-text-backup.ts`.
  "DocumentImportKey",
  // What the account earned. The register called the bests "recomputable in
  // principle", which is true and does not help: nothing recomputes them, and
  // a recomputation over a restored history would not find the same rows:
  // sample series and GPS routes never travel, a portable file omits deleted
  // readings, and a best found in a reading that has since been corrected is
  // not findable twice. The badge's unlock date is worse than that. The
  // evaluator prefers a persisted date over a derived one, and several of the
  // dates it can derive come from counters this backup deliberately excludes,
  // so a dropped row does not relock the badge, it re-earns it today.
  //
  // `PersonalRecord.sourceMeasurementId` is the reference that needs care, and
  // it is the dangerous kind: the schema declares no relation, but migration
  // 0054 created the column as a real foreign key against `measurements`. The
  // restore therefore runs after the measurements and nulls what it cannot
  // resolve, because the alternative is not a dangling pointer, it is Postgres
  // refusing the file and handing back an empty account.
  "PersonalRecord",
  "UserAchievement",
  // The per-day readings and the location periods, which travel as a pair
  // because the register's own two lines say why: the readings are "joined to
  // the record", and the periods are "what makes the environmental readings
  // mean anything". Measured, the pairing is stronger than context. Carrying
  // the readings alone would let the nightly seven-day refresh re-resolve every
  // trip day to the home location and UPSERT over it, so an account would come
  // back with a fortnight abroad and then quietly have it rewritten as a
  // fortnight at home, days after a restore that reported success.
  "EnvironmentContext",
  "EnvironmentTravelLocation",
  // The saved homes and the home each day counted for, in the same
  // section: a day whose home is missing resolves to no home at all, and the
  // next refresh would leave it, or a later activation would claim it.
  "EnvironmentHome",
  "EnvironmentHomeDay",
  // v1.43 — the Dawarich movement days ride the same environment section
  // (`src/lib/export/environment-backup.ts`): owned values a pruned instance
  // can no longer hand back.
  "DawarichDay",
  // How a schedule got to where it is. The register said a restored
  // medication keeps today's schedule and loses the record of when the dose or
  // the timing moved. Measured, it costs more than a record: the era minter
  // reads past days against the schedule that was live THEN, so an account
  // that came back without its eras has its own compliance history rewritten
  // against a plan it was not on.
  //
  // `supersededByRevisionId` is the reference that made this its own problem.
  // It is a bare id column with no `@relation`, so a dangling value costs no
  // error and simply stops meaning anything — and every era consumer skips a
  // row that carries it, which means losing the pointer puts a corrected era
  // back on the timeline beside its own correction. It travels as a POSITION
  // in the drug's own ordered era list, because a portable restore mints fresh
  // ids and the list is the only address space both ends share.
  "MedicationScheduleRevision",
  // What each drug was supposed to move. The register said the drug comes
  // back with no statement of what it was for, and that is exactly the row:
  // one exists ONLY where the person overrode the derived ATC / name
  // resolution, so it is a decision and never a computation.
  //
  // It travels by biomarker NAME rather than by id, the way a lab result's
  // cross-reference does, because a portable restore mints a fresh catalogue
  // id and `(userId, name)` is what the catalogue is unique on. The reference
  // is a real foreign key, so a name the restore cannot resolve is dropped and
  // reported rather than written — a dangling id here would fail the
  // constraint and cost the whole account.
  "MedicationEfficacyTarget",
  // The ECG strips. The register said the originating device may still hold
  // them, which is true for about as long as the phone beside it does — and
  // is not true at all once a Withings connection is revoked, because the
  // signal id stops resolving with it.
  //
  // `measurementId` is the reference that made this more than a copy job. It
  // is a REAL foreign key against the EVENT measurement the strip was filed
  // with, so a value the restore cannot resolve does not dangle quietly the
  // way the Coach's `sourceConversationId` does: it violates the constraint
  // and takes the whole account down with it. A portable export omits
  // soft-deleted measurements, so that case is reachable rather than
  // theoretical. The reference is resolved against what the restore wrote,
  // nulled when it cannot be, and reported either way.
  "EcgRecording",
  // The setup answers, carried from the release that introduces them. There is
  // no debt entry to write instead: the row is one small object with no
  // reference to resolve, so "carried" and "owed" would have cost the same
  // afternoon and only one of them returns a record that can say "set up
  // again" and mean it.
  //
  // `modulesDerivedAt` is the field that makes this more than history. It is
  // the once-only latch on the module derivation, so a restore that let it
  // default to null would hand the next confirm permission to re-apply the
  // questionnaire over every module decision taken in Settings since. It is
  // carried and asserted, not defaulted.
  "OnboardingRecord",
  // A marker's other spellings and unit factors ride on it (`aliases[]`,
  // `units[]`); without them the next scan asks again. The merge ledger is its
  // own list, its target found by id or name; without it a merged marker's link
  // is a plain 404.
  "BiomarkerAlias",
  "BiomarkerMerge",
  "BiomarkerUnit",
  // v1.43 — the five relation links that close the relation matrix, carried
  // from the release that introduces them. Each is two ids and the instant it
  // was filed, so carrying them cost no more than owing them would have.
  "LabResultDocumentLink",
  "EncounterMedicationLink",
  "EncounterVaccinationLink",
  "MedicationDocumentLink",
  "MedicationConditionLink",
] as const;

/** One model claimed to travel both ways. */
export type TwoEndedModel = (typeof TWO_ENDED_MODELS)[number];

export {
  NOT_IN_BACKUP_MODELS,
  STRUCTURALLY_UNATTRIBUTABLE,
} from "./backup-plan-exclusions";

export {
  AUTH_MODELS_OUT_OF_SCOPE,
  COVERAGE_PENDING,
  RAW_SQL_TABLES,
} from "./backup-auth-models";
