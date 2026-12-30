/**
 * The guided home blood pressure weeks as FHIR Observations: one per mean the
 * week carries (overall, morning, evening), coded with LOINC's panel for mean
 * blood pressures. A week without enough readings states its count and no
 * mean. The LOINC terms were checked against release 2.83.
 */
import type { DoctorReportData } from "@/lib/doctor-report-data";
import { bpWeekMedicationLines } from "@/lib/bp-home-week/report-lines";
import type { BpWeekMean } from "@/lib/bp-home-week/rule";
import {
  BP_MEAN_DIA_LOINC,
  BP_MEAN_PANEL_LOINC,
  BP_MEAN_SYS_LOINC,
  BP_UNIT,
  LOINC_SYSTEM,
} from "@/lib/fhir/loinc-map";
import { categoryConcept, patientRef } from "@/lib/fhir/resources/common";
import type { FhirObservation } from "@/lib/fhir/types";
import { ucumQuantity } from "@/lib/fhir/ucum";
import { ownValue } from "@/lib/own-key";

type Week = NonNullable<DoctorReportData["bpHomeWeeks"]>[number];

const WORDS: Record<string, string> = {
  "insights.bpHomeWeek.medicationTaken": "{name}, taken {taken}",
  "insights.bpHomeWeek.medicationTakenOf": "{name}, taken {taken} of {planned}",
};
/** FHIR text is English whatever language the report is in. */
const english = (key: string, params: Record<string, string | number> = {}) =>
  (ownValue(WORDS, key) ?? key).replace(/\{(\w+)\}/g, (_, name) =>
    String(params[name] ?? ""),
  );

const MEANS = [
  ["overall", "Home blood pressure, seven-day protocol, mean"],
  ["morning", "Home blood pressure, seven-day protocol, morning mean"],
  ["evening", "Home blood pressure, seven-day protocol, evening mean"],
] as const;

const component = (code: string, display: string, value: number) => ({
  code: { coding: [{ system: LOINC_SYSTEM, code, display }] },
  valueQuantity: ucumQuantity(value, BP_UNIT),
});

function weekObservations(week: Week, nextId: () => string): FhirObservation[] {
  const base = {
    resourceType: "Observation" as const,
    // A running week's means still move.
    status:
      week.status === "completed"
        ? ("final" as const)
        : ("preliminary" as const),
    category: [categoryConcept("vital-signs")],
    subject: patientRef,
    effectivePeriod: { start: week.startDay, end: week.endDay },
  };
  const medicines = bpWeekMedicationLines(english, week);
  const medicineNote =
    medicines.length > 0
      ? [{ text: `Medication in this period: ${medicines.join("; ")}` }]
      : [];
  const shown = MEANS.flatMap(([part, text]) => {
    const mean: BpWeekMean = week.summary[part];
    return mean.systolic === undefined || mean.diastolic === undefined
      ? []
      : [
          {
            text,
            count: mean.count,
            systolic: mean.systolic,
            diastolic: mean.diastolic,
          },
        ];
  });
  if (shown.length === 0) {
    return [
      {
        ...base,
        id: nextId(),
        code: { text: "Home blood pressure, seven-day protocol, readings" },
        valueInteger: week.progress.countedReadings,
        note: [{ text: "Too few readings for a mean." }, ...medicineNote],
      },
    ];
  }
  return shown.map(({ text, count, systolic, diastolic }, index) => ({
    ...base,
    id: nextId(),
    code: {
      coding: [
        {
          system: LOINC_SYSTEM,
          code: BP_MEAN_PANEL_LOINC,
          display: "Blood pressure panel mean systolic and mean diastolic",
        },
      ],
      text,
    },
    component: [
      component(BP_MEAN_SYS_LOINC, "Systolic blood pressure mean", systolic),
      component(BP_MEAN_DIA_LOINC, "Diastolic blood pressure mean", diastolic),
    ],
    note: [
      { text: `Mean of ${count} readings.` },
      ...(index === 0 ? medicineNote : []),
    ],
  }));
}

export function bpHomeWeekObservations(
  data: DoctorReportData,
  nextId: () => string,
): FhirObservation[] {
  return (data.bpHomeWeeks ?? []).flatMap((week) =>
    weekObservations(week, nextId),
  );
}
