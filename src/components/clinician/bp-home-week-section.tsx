/**
 * The guided blood pressure weeks on the clinician view: one block per week
 * with its means, the readings behind them and the medicines of those days,
 * worded by the same helpers as the PDF table. It renders nothing when no
 * week touches the period; the readings themselves stand in the measurement
 * card either way. A pure server component.
 */
import {
  bpWeekCountCell,
  bpWeekMeanCell,
  bpWeekMedicationLines,
  bpWeekPeriodCell,
  bpWeekReferenceLine,
} from "@/lib/bp-home-week/report-lines";
import type { DoctorReportData } from "@/lib/doctor-report-data";

import {
  Section,
  StatRow,
  type LeafScope,
  type Translate,
} from "./report-sections";

export function BpHomeWeekSection({
  t,
  report,
  scope,
  fmtCalendarDate,
}: {
  t: Translate;
  report: DoctorReportData;
  scope: LeafScope;
  fmtCalendarDate: (iso: string) => string;
}) {
  const weeks = report.bpHomeWeeks ?? [];
  if (
    weeks.length === 0 ||
    !scope.admits("BLOOD_PRESSURE_SYS") ||
    !scope.admits("BLOOD_PRESSURE_DIA")
  ) {
    return null;
  }
  const medicines = scope.admits("MEDICATION_LIST");
  return (
    <Section title={t("insights.bpHomeWeek.title")}>
      <div className="space-y-4" data-slot="clinician-bp-home-weeks">
        {weeks.map((week) => {
          const reference = bpWeekReferenceLine(t, week.summary);
          return (
            <div
              key={week.startDay}
              className="border-border/60 rounded-md border px-3"
            >
              <StatRow
                label={t("treatmentSeries.reportColPeriod")}
                value={bpWeekPeriodCell(t, week, fmtCalendarDate)}
              />
              <StatRow
                label={t("insights.bpTimeOfDay.part.morning")}
                value={bpWeekMeanCell(week.summary.morning)}
              />
              <StatRow
                label={t("insights.bpTimeOfDay.part.evening")}
                value={bpWeekMeanCell(week.summary.evening)}
              />
              <StatRow
                label={t("insights.bpHomeWeek.overall")}
                value={bpWeekMeanCell(week.summary.overall)}
              />
              <StatRow
                label={t("charts.dataTable.columnReadings")}
                value={bpWeekCountCell(t, week)}
              />
              {medicines && week.medications.length > 0 ? (
                <StatRow
                  label={t("nav.medications")}
                  value={bpWeekMedicationLines(t, week).join("\n")}
                />
              ) : null}
              {reference ? (
                <p className="text-muted-foreground py-2 text-xs">
                  {reference}
                </p>
              ) : null}
            </div>
          );
        })}
      </div>
    </Section>
  );
}
