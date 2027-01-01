/**
 * One payload per structured report leaf and the string that proves it was
 * rendered, shared by the guards over the three formats a report leaves in:
 * the clinician view (`share-view-leaf-render-guard.test.ts`), the PDF and the
 * FHIR bundle (`report-leaf-format-guard.test.ts`).
 */
import { computeGlucoseClinicalMetrics } from "@/lib/analytics/glucose-metrics";
import {
  STRUCTURED_LEAF_IDS,
  type StructuredLeafId,
} from "@/lib/report-selection/catalogue";
import type { DoctorReportData } from "@/lib/doctor-report-data";

/** The payload floor every fixture starts from: a link that carries nothing. */
export function emptyReport(): DoctorReportData {
  return {
    period: {
      days: 30,
      since: "2026-01-01T00:00:00.000Z",
      start: "2026-01-01T00:00:00.000Z",
      end: "2026-01-31T00:00:00.000Z",
    },
    patient: {
      name: null,
      dateOfBirth: null,
      gender: null,
      heightCm: null,
    },
    practiceName: null,
    measurements: {},
    stats: {},
    glucoseStats: {},
    glucoseRanges: {},
    glucoseClinical: computeGlucoseClinicalMetrics([], {
      now: new Date("2026-01-31T00:00:00.000Z"),
    }),
    glucoseUnit: "mg/dL",
    bmi: null,
    compliance: {},
    medications: [],
    mood: null,
    wellnessScores: null,
  } as unknown as DoctorReportData;
}

export type Disposition =
  | {
      kind: "rendered";
      /** Payload that gives this leaf something to show. */
      data: Partial<DoctorReportData>;
      /** A string the page carries only when this leaf rendered. */
      marker: string;
    }
  | {
      kind: "refused";
      /** Why no renderer exists. Asserted by the clinician-view guard. */
      reason: string;
    };

/**
 * Every structured leaf, and what the clinician view does with it.
 *
 * `Record<StructuredLeafId, …>` is exhaustive over the closed union by the
 * compiler, mirroring how `STRUCTURED_LEAF_GROUP` forces a group decision in
 * the same commit as a new leaf. Adding one here is the same shape of work:
 * name the fixture and the marker, or name the refusal.
 */
export const DISPOSITIONS: Record<StructuredLeafId, Disposition> = {
  PATIENT_IDENTITY: {
    kind: "rendered",
    data: {
      patient: {
        name: "A. Patient",
        dateOfBirth: "1979-04-02T00:00:00.000Z",
        gender: "FEMALE",
        heightCm: 171,
      },
    },
    marker: "A. Patient",
  },
  EMERGENCY: {
    kind: "rendered",
    data: {
      emergency: {
        fields: [
          "BLOOD_TYPE",
          "IMPLANTS",
          "CONTACTS",
          "ADVANCE_DIRECTIVE",
          "ORGAN_DONOR",
        ],
        name: null,
        bloodType: "O_NEG",
        allergies: null,
        conditions: null,
        medications: null,
        pregnancy: null,
        implants: "Pacemaker, fitted 2021",
        contacts: "Next of kin, 555 0100",
        advanceDirective: "EXISTS",
        organDonor: "YES",
        note: null,
        dateOfBirth: null,
        asOf: "2026-01-31",
      },
    },
    marker: "Pacemaker, fitted 2021",
  },
  INSURANCE: {
    kind: "refused",
    reason:
      "Refused at share-link creation by SHARE_LINK_FORBIDDEN_LEAVES, so no " +
      "link can carry the leaf and the aggregator never fills the insurer " +
      "fields. A renderer here would be a path to a decision already made.",
  },
  GLUCOSE_PANEL: {
    kind: "rendered",
    data: {
      glucoseStats: {
        FASTING: { avg: 96, min: 88, max: 104, count: 21, latest: 94 },
      },
    },
    marker: "Glucose (fasting)",
  },
  LAB_RESULTS: {
    kind: "rendered",
    data: {
      labResults: [
        {
          panel: null,
          analyte: "Ferritin",
          value: 42,
          valueText: null,
          unit: "ng/mL",
          sourceValue: null,
          referenceLow: 30,
          referenceHigh: 400,
          catalogReferenceLow: 30,
          catalogReferenceHigh: 400,
          sourceReferenceText: null,
          referenceOrigin: "catalog",
          referenceDivergesFromCatalog: false,
          takenAt: "2026-01-20T09:00:00.000Z",
          count: 1,
        },
      ],
    },
    marker: "Ferritin",
  },
  MEDICATION_LIST: {
    kind: "rendered",
    data: {
      medications: [
        { id: "med-ramipril", name: "Ramipril", dose: "5 mg", schedules: [] },
      ],
    },
    marker: "Ramipril",
  },
  MEDICATION_ADMINISTRATIONS: {
    kind: "rendered",
    data: {
      medicationAdministrations: [
        {
          medicationName: "Ramipril",
          effectiveAt: "2026-01-30T07:10:00.000Z",
          status: "completed",
          doseText: "5 mg",
          dose: null,
          injectionSite: null,
          atcCode: null,
          rxNormCode: null,
          deliveryForm: "ORAL",
        },
      ],
    },
    marker: "Logged doses",
  },
  MEDICATION_COMPLIANCE: {
    kind: "rendered",
    data: {
      compliance: {
        "med-metformin": {
          name: "Metformin",
          total: 60,
          taken: 57,
          skipped: 1,
          missed: 2,
        },
      },
    },
    marker: "Metformin",
  },
  MEDICATION_SIDE_EFFECTS: {
    kind: "rendered",
    data: {
      medicationSideEffects: {
        medications: [
          {
            id: "med-noted",
            name: "Side-effect-marker drug",
            entries: [
              {
                occurredAt: "2026-01-20T18:30:00.000Z",
                entry: "OTHER",
                severity: 2,
                note: "Dry mouth",
                noteUnreadable: false,
              },
            ],
          },
        ],
        truncation: null,
      },
    },
    marker: "Side-effect-marker drug",
  },
  GLP1_THERAPY: {
    kind: "rendered",
    data: {
      glp1: {
        medications: [
          {
            name: "Semaglutide",
            currentDose: {
              value: 1,
              unit: "mg",
              since: "2026-01-05T00:00:00.000Z",
            },
            doseHistory: [],
            lastInjection: null,
            compliance: { taken: 4, total: 4 },
          },
        ],
        weightDeltaKg: null,
        weightStartKg: null,
        weightEndKg: null,
        sideEffects: [],
      },
    },
    marker: "Semaglutide",
  },
  MEDICATION_EFFECT: {
    kind: "rendered",
    data: {
      medicationEffects: [
        {
          medicationName: "Effect-marker drug",
          startsOn: "2026-01-02",
          targets: [
            {
              type: "BLOOD_PRESSURE_SYS",
              effect: {
                present: false,
                reason: "insufficient_after",
                level: 0.95,
                window: null,
                days: {
                  before: 40,
                  after: 3,
                  excludedLowAdherence: 0,
                  excludedNotTaking: 0,
                },
                adherence: {
                  status: "tracked",
                  floorPct: 80,
                  lookbackDays: 14,
                },
                levelChange: null,
                slopeChangePerWeek: null,
                preSlopePerWeek: null,
                fit: null,
                confounders: [],
              },
            },
          ],
        },
      ],
    },
    marker: "Effect-marker drug",
  },
  WORKOUTS: {
    kind: "rendered",
    data: {
      workouts: {
        sessions: 3,
        totalDurationSec: 7200,
        sessionsPerWeek: 0.7,
        minutesPerWeek: 28,
        sportCount: 1,
        bySport: [
          {
            sportType: "rowing",
            sessions: 3,
            durationSec: 7200,
            distanceM: 15000,
            distanceSessions: 3,
            energyKcal: null,
            avgHeartRate: null,
          },
        ],
      },
    },
    marker: "15.0 km",
  },
  ALLERGIES: {
    kind: "rendered",
    data: {
      allergies: [
        {
          substance: "Penicillin",
          category: "MEDICATION",
          type: "ALLERGY",
          severity: "SEVERE",
          status: "ACTIVE",
          reaction: null,
          reactionUnreadable: false,
        },
      ],
    },
    marker: "Penicillin",
  },
  ILLNESS_EPISODES: {
    kind: "rendered",
    data: {
      illnessEpisodes: [
        {
          label: "Sinusitis",
          type: "INFECTION",
          lifecycle: "ACUTE",
          onsetAt: "2026-01-08T00:00:00.000Z",
          resolvedAt: "2026-01-19T00:00:00.000Z",
        },
      ],
    },
    marker: "Sinusitis",
  },
  SYMPTOMS: {
    kind: "rendered",
    data: {
      symptoms: [
        {
          label: "Morning headache",
          count: 9,
          days: 7,
          avgIntensity: 4.5,
          maxIntensity: 8,
          lastOccurredAt: "2026-01-27T06:30:00.000Z",
        },
      ],
    },
    marker: "Morning headache",
  },
  SEIZURES: {
    kind: "rendered",
    data: {
      seizureDiary: {
        rule: { count: 2, windowHours: 24 },
        niceRule: { count: 3, windowHours: 24 },
        types: [
          {
            id: "t1",
            label: "Evening cluster type",
            ilaeType: "FOCAL_TO_BILATERAL_TC",
            usualDurationSec: 90,
          },
        ],
        summary: {
          seizures: 4,
          suspected: 0,
          seizureDays: 3,
          seizureFreeDays: 27,
          per28Days: 3.7,
          longestFreeDays: 12,
          diaryFrom: null,
          daysSinceLast: 2,
          convulsive: 4,
          fromSleep: 1,
          clusterEpisodes: 1,
          niceClusterEpisodes: 0,
          rescueDoses: 1,
          emsCalled: 0,
          edVisits: 0,
          admissions: 0,
        },
        months: ["2026-01"],
        monthly: [{ typeId: "t1", counts: [4], days: [3], total: 4 }],
        monthlyTotal: { typeId: null, counts: [4], days: [3], total: 4 },
        markers: [],
        durations: [],
        rescue: [],
        triggers: [],
        overlays: { missedDose: null, cycle: null, sleep: null, illness: null },
        events: [
          {
            id: "seizure-1",
            onsetAt: "2026-01-20T21:00:00.000Z",
            onsetUnknown: false,
            typeId: "t1",
            ilaeType: "FOCAL_TO_BILATERAL_TC",
            count: 1,
            suspected: false,
            durationSec: 90,
            estimated: false,
            sleepState: "AWAKE",
            rescue: false,
            injury: false,
            note: null,
            observableManifestations: null,
            incontinence: null,
            responsiveness: null,
            recall: null,
            postictal: [],
            injuries: [],
            triggers: [],
            emergency: "NONE",
            witnessed: null,
            witnessRole: null,
            loggedByDelegate: false,
            rescueDoses: [],
          },
        ],
        clusters: [],
        trailingYearPerDay: [],
      },
    },
    marker: "Evening cluster type",
  },
  VISITS: {
    kind: "rendered",
    data: {
      visits: [
        {
          occurredAt: "2026-01-14T08:30:00.000Z",
          kind: "SPECIALIST",
          status: "DONE",
          practitionerName: "Cardiology outpatients",
          practitionerSpecialty: null,
          reason: "Palpitations",
          outcome: null,
          conditionLabels: [],
        },
      ],
    },
    marker: "Palpitations",
  },
  VISIT_QUESTIONS: {
    kind: "rendered",
    data: {
      visitQuestions: [
        {
          day: "2026-02-18",
          occurredAt: "2026-02-18T09:30:00.000Z",
          kind: "SPECIALIST",
          practitionerName: "Sample clinic",
          questions: ["Can I travel by plane?"],
        },
      ],
    },
    marker: "Can I travel by plane?",
  },
  SURGICAL_HISTORY: {
    kind: "rendered",
    data: {
      surgicalHistory: [
        {
          occurredAt: "2011-03-14T09:00:00.000Z",
          procedure: "Meniscus repair",
          bodySite: "Knee",
          laterality: "LEFT",
          outcome: null,
          practitionerName: null,
        },
      ],
    },
    marker: "Meniscus repair",
  },
  IMMUNIZATIONS: {
    kind: "rendered",
    data: {
      immunizations: [
        {
          id: "dose-1",
          occurredAt: "2025-11-03T00:00:00.000Z",
          antigenSlug: null,
          vaccineName: "Seasonal influenza",
          lotNumber: "LOT-7781",
          lotExpiresOn: null,
          doseNumber: null,
          seriesDoses: null,
          site: null,
          practitionerName: null,
          series: [],
        },
      ],
    },
    marker: "Seasonal influenza",
  },
  CUSTOM_METRICS: {
    kind: "rendered",
    data: {
      customMetrics: [
        {
          name: "Grip strength",
          unit: "kg",
          decimals: 1,
          count: 6,
          latest: 41.5,
          latestAt: "2026-01-25T07:00:00.000Z",
          avg: 40.25,
          min: 38,
          max: 42,
        },
      ],
    },
    marker: "Grip strength",
  },
  ECG_RECORDINGS: {
    kind: "rendered",
    data: {
      ecg: {
        recordings: [
          {
            recordedAt: "2026-01-20T07:15:00.000Z",
            result: "INCONCLUSIVE",
            averageHeartRate: 71,
          },
        ],
        truncation: null,
      },
    },
    marker: "Inconclusive recording",
  },
  IMAGING_EXAMS: {
    kind: "rendered",
    data: {
      imagingExams: [
        {
          performedAt: "2025-04-11T00:00:00.000Z",
          modality: "MRI",
          side: "LEFT",
          bodyPart: "Knee",
          facility: "Radiology on the hill",
          requestingDoctor: null,
          conclusion: "Small meniscus tear",
        },
      ],
    },
    marker: "Small meniscus tear",
  },
  FAMILY_HISTORY: {
    kind: "rendered",
    data: {
      familyHistory: [
        {
          relationship: "MOTHER",
          condition: "Type 2 diabetes",
          ageAtOnset: 54,
        },
      ],
    },
    marker: "Type 2 diabetes",
  },
  MOOD: {
    kind: "rendered",
    data: {
      mood: {
        avg: 3.4,
        min: 2,
        max: 5,
        count: 22,
        distribution: { 1: 0, 2: 3, 3: 9, 4: 7, 5: 3 },
      },
    },
    marker: "Mood trajectory",
  },
  CYCLE: {
    kind: "rendered",
    data: {
      cycle: {
        lastPeriodStart: "2026-01-09",
        recentCycles: [
          { startDate: "2026-01-09", lengthDays: 29, periodLengthDays: 5 },
        ],
        observedCycleCount: 1,
        averageCycleLengthDays: 29,
        cycleLengthVariabilityDays: null,
        averagePeriodLengthDays: 5,
        currentPhase: "LUTEAL",
        pregnancy: null,
      },
    },
    marker: "Menstrual cycle",
  },
  ANAMNESIS: {
    kind: "rendered",
    data: {
      anamnesis: {
        conditions: "Hypothyroidism",
        conditionsUnreadable: false,
        smokingStatus: null,
        alcoholPattern: null,
        shiftSchedule: null,
        unreadableFacts: [],
      },
    },
    marker: "Hypothyroidism",
  },
};

export const RENDERED = STRUCTURED_LEAF_IDS.filter(
  (leaf) => DISPOSITIONS[leaf].kind === "rendered",
);
export const REFUSED = STRUCTURED_LEAF_IDS.filter(
  (leaf) => DISPOSITIONS[leaf].kind === "refused",
);
