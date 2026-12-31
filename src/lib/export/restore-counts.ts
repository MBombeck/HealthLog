import type { BackupSummary } from "@/lib/validations/backup-summary";

/** The counts the audit row lists under `restored`, in its order. */
export function restoredCounts(summary: BackupSummary) {
  return {
    measurements: summary.measurements,
    medications: summary.medications,
    intakeEvents: summary.intakeEvents,
    moodEntries: summary.moodEntries,
    cycles: summary.cycles,
    cycleDayLogs: summary.cycleDayLogs,
    labResults: summary.labResults,
    biomarkers: summary.biomarkers,
    nutrientDays: summary.nutrientDays,
    illnessEpisodes: summary.illnessEpisodes,
    illnessDayLogs: summary.illnessDayLogs,
    allergies: summary.allergies,
    familyHistory: summary.familyHistory,
    workouts: summary.workouts,
    workoutTombstones: summary.workoutTombstones,
    documents: summary.documents,
    healthProfile: summary.healthProfile,
    healthProfileFactRevisions: summary.healthProfileFactRevisions,
    customMetrics: summary.customMetrics,
    customMetricEntries: summary.customMetricEntries,
    correlationPatterns: summary.correlationPatterns,
    practitioners: summary.practitioners,
    treatmentSeries: summary.treatmentSeries,
    encounters: summary.encounters,
    encounterLinks: summary.encounterLinks,
    vaccinations: summary.vaccinations,
    vaccinationLinks: summary.vaccinationLinks,
    relationLinks: summary.relationLinks,
    customVaccines: summary.customVaccines,
    measurementReminders: summary.measurementReminders,
    measurementReminderEvents: summary.measurementReminderEvents,
  };
}
