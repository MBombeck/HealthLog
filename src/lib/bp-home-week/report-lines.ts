/**
 * The doctor report's blood pressure week, worded once for the PDF table and
 * the clinician view, in the report's language.
 */
import type { DoctorReportData } from "@/lib/doctor-report-types";
import { NBSP } from "@/lib/format/unit-join";
import { CITATIONS } from "@/lib/medical-citations";

import type { BpWeekMean } from "./rule";

type Row = NonNullable<DoctorReportData["bpHomeWeeks"]>[number];
type T = (key: string, params?: Record<string, string | number>) => string;

/** A `YYYY-MM-DD` key as the instant a date formatter takes. */
const dayInstant = (key: string) => `${key}T12:00:00.000Z`;

export function bpWeekPeriodCell(
  t: T,
  row: Row,
  fmtDate: (iso: string) => string,
): string {
  return t("treatmentSeries.period", {
    from: fmtDate(dayInstant(row.startDay)),
    to: fmtDate(dayInstant(row.endDay)),
  });
}

/** "128/82 mmHg", or a dash while there are too few readings for a mean. */
export function bpWeekMeanCell(mean: BpWeekMean): string {
  return mean.systolic === undefined || mean.diastolic === undefined
    ? "—"
    : `${mean.systolic}/${mean.diastolic}${NBSP}mmHg`;
}

/** "12 of 24". */
export function bpWeekCountCell(t: T, row: Row): string {
  return t("treatmentSeries.progress", {
    done: row.progress.countedReadings,
    planned: row.progress.plannedReadings,
  });
}

/** "Ramipril 5 mg, 12 of 14 taken", one line per medicine. */
export function bpWeekMedicationLines(t: T, row: Row): string[] {
  return row.medications.map((m) => {
    const name = m.dose ? `${m.name} ${m.dose}` : m.name;
    if (m.taken === undefined) return name;
    return m.planned === undefined
      ? t("insights.bpHomeWeek.medicationTaken", { name, taken: m.taken })
      : t("insights.bpHomeWeek.medicationTakenOf", {
          name,
          taken: m.taken,
          planned: m.planned,
        });
  });
}

/**
 * What the paper says its home threshold equals at the doctor's (Box 16: "at
 * least 135/85 mmHg (systolic/diastolic), which corresponds to OBP threshold
 * at least 140/90 mmHg"). The page's target card grades on that office scale,
 * so the line names both values.
 */
const OFFICE_EQUIVALENT = "140/90";

/** The paper's home threshold and its office value; null when it is absent. */
export function bpWeekReferenceLine(
  t: T,
  summary: Row["summary"],
): string | null {
  const { reference } = summary;
  return reference
    ? t("insights.bpHomeWeek.reference", {
        home: `${reference.systolic}/${reference.diastolic}${NBSP}mmHg`,
        office: `${OFFICE_EQUIVALENT}${NBSP}mmHg`,
        source: CITATIONS.ESH_2021_HBPM.name,
      })
    : null;
}
