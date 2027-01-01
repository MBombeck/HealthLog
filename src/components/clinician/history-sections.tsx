/**
 * The `labs` and `history` groups on the clinician view: lab results, illness
 * episodes, the symptoms, the seizure diary, visits, the surgical history, the
 * immunization record and the imaging exams.
 *
 * All four were selectable on a share link and none of them reached the page,
 * while the PDF download from the same link printed every one. What each
 * section shows is taken from the PDF's tables — it has already settled what a
 * clinician expects in each and in what order — but a page is not a page of
 * paper, so a six-column table becomes a labelled block and a four-column one
 * becomes a row with its detail composed onto the value side.
 *
 * A pure server component: no client hooks, no session, no markdown — every
 * value renders as escaped React text.
 */
import {
  seriesPeriodCell,
  seriesSessionsCell,
} from "@/lib/treatment-series/report-lines";
import type { Laterality } from "@/generated/prisma/client";
import {
  encounterKindWithStatus,
  lateralityLabelKey,
} from "@/lib/encounters/kind-label";
import type { LabNumberFormat } from "@/lib/labs/format-value";
import { formatReferenceRange } from "@/lib/labs/reference-range";
import type { DoctorReportData } from "@/lib/doctor-report-data";
import {
  LeafSection,
  StatRow,
  type LeafScope,
  type Translate,
} from "./report-sections";
import { formatMetricValue } from "@/lib/custom-metrics/format-value";
import { imagingRegionLabel } from "@/lib/imaging/labels";
import { ecgResultLabel } from "@/lib/insights/ecg-classification";
import { LabReadingValue } from "@/components/labs/lab-reading-value";
import { labReadingDay } from "@/lib/labs/reading-day";
import { roundTo } from "@/lib/stats/central";

/** Join the parts of a composed value, dropping the ones with nothing in. */
function compose(parts: Array<string | null | undefined>): string {
  const kept = parts.filter((part): part is string => Boolean(part));
  return kept.length > 0 ? kept.join(", ") : "—";
}

/**
 * Structured lab results over the window: one row per analyte, carrying the
 * latest reading, the reference window it was judged against, and the date.
 *
 * The PDF's neutral in/out-of-range glyph is deliberately not carried over.
 * On paper it sits in its own column beside the range; inline in a composed
 * value an arrow reads as an assertion about the reading rather than as a
 * column heading, and this page states what was recorded — it does not
 * adjudicate it.
 */
export function LabResultsSection({
  t,
  report,
  scope,
  timeZone,
  fmtDate,
  fmtLab,
}: {
  t: Translate;
  report: DoctorReportData;
  scope: LeafScope;
  timeZone: string;
  fmtDate: (iso: string) => string;
  /** Lab figures keep the precision they were recorded at (`formatLabValue`). */
  fmtLab: LabNumberFormat;
}) {
  const results = report.labResults ?? [];

  return (
    <LeafSection
      t={t}
      scope={scope}
      leaves={["LAB_RESULTS"]}
      title={t("clinicianView.labs")}
      empty={results.length === 0}
    >
      {results.map((lab) => {
        // A qualitative reading ("negative") carries its result text and no
        // numeric range — the same split the PDF table makes.
        const qualitative = lab.value === null;
        const range = (
          low: number | null,
          high: number | null,
          printed?: number | null,
        ) =>
          formatReferenceRange(low, high, (n) => fmtLab(n, printed), {
            emptyText: "",
          });
        // The window the reading was judged against, printed as the source
        // report printed it when that is where it came from, so a clinician
        // comparing against the original reads the same characters.
        const reference = qualitative
          ? null
          : lab.referenceOrigin === "source" && lab.sourceReferenceText
            ? lab.sourceReferenceText
            : range(
                lab.referenceLow,
                lab.referenceHigh,
                lab.referenceOrigin === "source" ? lab.sourceValue : null,
              );
        // When the report's own window and the saved band disagree about the
        // same number, both are named. Showing one of two disagreeing windows
        // is a partial answer, and the PDF's footnote says so; here it fits on
        // the line rather than under a table.
        const catalog =
          !qualitative && lab.referenceDivergesFromCatalog
            ? range(lab.catalogReferenceLow, lab.catalogReferenceHigh)
            : "";
        return (
          <StatRow
            key={`${lab.panel ?? ""}-${lab.analyte}`}
            label={lab.panel ? `${lab.analyte} (${lab.panel})` : lab.analyte}
            value={
              <>
                <LabReadingValue reading={lab} formatNumber={fmtLab} t={t} />
                {", "}
                {compose([
                  reference
                    ? `${t("doctorReport.labsColReference")} ${reference}` +
                      (catalog
                        ? ` (${t("doctorReport.labsCatalogRangeLabel")} ${catalog})`
                        : "")
                    : null,
                  fmtDate(labReadingDay(lab.takenAt, timeZone)),
                ])}
              </>
            }
          />
        );
      })}
    </LeafSection>
  );
}

/** Illness / condition episodes overlapping the window. */
function IllnessSection({
  t,
  report,
  scope,
  fmtDate,
}: {
  t: Translate;
  report: DoctorReportData;
  scope: LeafScope;
  fmtDate: (iso: string) => string;
}) {
  const episodes = report.illnessEpisodes ?? [];

  return (
    <LeafSection
      t={t}
      scope={scope}
      leaves={["ILLNESS_EPISODES"]}
      title={t("doctorReport.illnessTitle")}
      empty={episodes.length === 0}
    >
      {episodes.map((episode, index) => (
        <StatRow
          key={`${episode.label}-${episode.onsetAt}-${index}`}
          label={episode.label}
          value={compose([
            episode.bodySite
              ? episode.laterality
                ? t("encounters.bodySiteWithSide", {
                    site: episode.bodySite,
                    side: t(
                      lateralityLabelKey(episode.laterality as Laterality),
                    ),
                  })
                : episode.bodySite
              : null,
            t(`illness.type.${episode.type}`),
            t(`illness.lifecycle.${episode.lifecycle}`),
            `${fmtDate(episode.onsetAt)}–${
              episode.resolvedAt
                ? fmtDate(episode.resolvedAt)
                : t("doctorReport.illnessOngoing")
            }`,
          ])}
        />
      ))}
    </LeafSection>
  );
}

/** The person's own symptoms over the window, the most frequent first. */
function SymptomsSection({
  t,
  report,
  scope,
  fmtDate,
  fmtNum,
}: {
  t: Translate;
  report: DoctorReportData;
  scope: LeafScope;
  fmtDate: (iso: string) => string;
  fmtNum: (n: number) => string;
}) {
  const symptoms = report.symptoms ?? [];
  return (
    <LeafSection
      t={t}
      scope={scope}
      leaves={["SYMPTOMS"]}
      title={t("doctorReport.symptomsTitle")}
      empty={symptoms.length === 0}
    >
      {symptoms.map((symptom, index) => (
        <StatRow
          key={`${symptom.lastOccurredAt}-${index}`}
          label={symptom.label ?? t("symptoms.unreadableLabel")}
          value={compose([
            `${t("doctorReport.colCount")} ${symptom.count}`,
            `${t("doctorReport.symptomsColDays")} ${symptom.days}`,
            `${t("doctorReport.colAvgPeriod")} ${fmtNum(roundTo(symptom.avgIntensity, 1))}`,
            `${t("doctorReport.colMax")} ${symptom.maxIntensity}`,
            `${t("doctorReport.symptomsColLast")} ${fmtDate(symptom.lastOccurredAt)}`,
          ])}
        />
      ))}
    </LeafSection>
  );
}

/** Illness episodes, the symptoms and the seizure diary, in the PDF's order. */
export function ConditionSections(
  props: Parameters<typeof SymptomsSection>[0],
) {
  return (
    <>
      <IllnessSection {...props} />
      <SymptomsSection {...props} />
      <SeizuresSection {...props} />
    </>
  );
}

/**
 * The seizure diary over the window (#1368): the summary lines the PDF opens
 * with, then one row per seizure type with its count per month and in total.
 * The PDF carries the charts, the duration and rescue tables and the overlays;
 * this page states the counts and says what a diary is.
 */
function SeizuresSection({
  t,
  report,
  scope,
}: {
  t: Translate;
  report: DoctorReportData;
  scope: LeafScope;
}) {
  const section = report.seizureDiary ?? null;
  const s = section?.summary;
  const typeLabel = (id: string | null) => {
    const type = section?.types.find((ty) => ty.id === id);
    if (!type || type.id === null) return t("seizures.report.untyped");
    return type.label ?? t("seizures.type.unreadable");
  };

  return (
    <LeafSection
      t={t}
      scope={scope}
      leaves={["SEIZURES"]}
      title={t("seizures.report.title")}
      empty={!section}
    >
      {section && s ? (
        <>
          <StatRow
            label={t("seizures.report.recorded")}
            value={compose([
              String(s.seizures),
              t("seizures.report.seizureDaysValue", { count: s.seizureDays }),
            ])}
          />
          <StatRow
            label={t("seizures.report.daysSinceLast")}
            value={s.daysSinceLast === null ? "—" : String(s.daysSinceLast)}
          />
          <StatRow
            label={t("seizures.report.clusters", {
              rule: t("seizures.report.ruleText", {
                count: section.rule.count,
                hours: section.rule.windowHours,
              }),
            })}
            value={compose([
              String(s.clusterEpisodes),
              `${t("seizures.report.niceClusters")}: ${s.niceClusterEpisodes}`,
            ])}
          />
          <StatRow
            label={t("seizures.report.rescueDoses")}
            value={String(s.rescueDoses)}
          />
          {section.monthly.map((row) => (
            <StatRow
              key={row.typeId ?? "untyped"}
              label={typeLabel(row.typeId)}
              value={compose([
                String(row.total),
                section.months
                  .map((m, i) =>
                    row.counts[i] > 0 ? `${m}: ${row.counts[i]}` : null,
                  )
                  .filter(Boolean)
                  .join(", "),
              ])}
            />
          ))}
          <p className="text-muted-foreground text-xs">
            {t("seizures.report.footer")}
          </p>
        </>
      ) : null}
    </LeafSection>
  );
}

/**
 * Visits inside the window. Six facts per visit is too many to compose onto
 * one line, so each visit is a bordered block of labelled rows — the shape
 * `AllergiesSection` already uses for the same reason.
 */
export function VisitsSection({
  t,
  report,
  scope,
  fmtDate,
}: {
  t: Translate;
  report: DoctorReportData;
  scope: LeafScope;
  fmtDate: (iso: string) => string;
}) {
  const visits = report.visits ?? [];
  const series = report.treatmentSeries ?? [];

  return (
    <LeafSection
      t={t}
      scope={scope}
      leaves={["VISITS"]}
      title={t("doctorReport.visitsTitle")}
      empty={visits.length === 0 && series.length === 0}
    >
      <div className="space-y-4">
        {/* The treatment series first: the visits below are mostly
            their sessions, and the course is what a reader asks about. */}
        {series.map((row, index) => (
          <div
            key={`series-${row.startsOn}-${index}`}
            className="border-border/60 rounded-md border px-3"
            data-slot="clinician-treatment-series"
          >
            <StatRow
              label={t("treatmentSeries.reportColSeries")}
              value={row.title ?? "—"}
            />
            <StatRow
              label={t("treatmentSeries.reportColSessions")}
              value={seriesSessionsCell(t, row)}
            />
            <StatRow
              label={t("treatmentSeries.reportColPeriod")}
              value={seriesPeriodCell(t, row, fmtDate)}
            />
            <StatRow
              label={t("treatmentSeries.prescriber")}
              value={row.prescriberName ?? "—"}
            />
            <StatRow
              label={t("treatmentSeries.performer")}
              value={row.performerName ?? "—"}
            />
            <StatRow
              label={t("doctorReport.visitsColConditions")}
              value={
                row.conditionLabels.length > 0
                  ? row.conditionLabels.join(", ")
                  : "—"
              }
            />
          </div>
        ))}
        {visits.map((visit, index) => (
          <div
            key={`${visit.occurredAt}-${index}`}
            className="border-border/60 rounded-md border px-3"
          >
            <StatRow
              label={t("doctorReport.visitsColDate")}
              value={fmtDate(visit.occurredAt)}
            />
            <StatRow
              label={t("doctorReport.visitsColPractice")}
              value={compose([
                visit.practitionerName,
                visit.practitionerSpecialty,
              ])}
            />
            <StatRow
              label={t("doctorReport.visitsColKind")}
              value={encounterKindWithStatus(t, visit)}
            />
            <StatRow
              label={t("doctorReport.visitsColReason")}
              value={visit.reason ?? "—"}
            />
            <StatRow
              label={t("doctorReport.visitsColOutcome")}
              value={visit.outcome ?? "—"}
            />
            <StatRow
              label={t("doctorReport.visitsColConditions")}
              value={
                visit.conditionLabels.length > 0
                  ? visit.conditionLabels.join(", ")
                  : "—"
              }
            />
          </div>
        ))}
      </div>
    </LeafSection>
  );
}

/**
 * The surgical history. Reference data, not window-bounded, like the
 * immunization record below: every procedure that happened, oldest first. What
 * was done is the row's label; the date, the site with its side and the
 * outcome compose onto the value side, the shape the immunization rows use.
 */
export function SurgicalHistorySection({
  t,
  report,
  scope,
  fmtDate,
}: {
  t: Translate;
  report: DoctorReportData;
  scope: LeafScope;
  fmtDate: (iso: string) => string;
}) {
  const procedures = report.surgicalHistory ?? [];

  const site = (row: (typeof procedures)[number]) => {
    if (!row.bodySite) return null;
    if (!row.laterality) return row.bodySite;
    return t("encounters.bodySiteWithSide", {
      site: row.bodySite,
      side: t(lateralityLabelKey(row.laterality as Laterality)),
    });
  };

  return (
    <LeafSection
      t={t}
      scope={scope}
      leaves={["SURGICAL_HISTORY"]}
      title={t("doctorReport.surgicalHistoryTitle")}
      empty={procedures.length === 0}
    >
      {procedures.map((row, index) => (
        <StatRow
          key={`${row.occurredAt}-${index}`}
          label={row.procedure ?? "—"}
          value={compose([fmtDate(row.occurredAt), site(row), row.outcome])}
        />
      ))}
    </LeafSection>
  );
}

/**
 * The immunization record. Reference data, not window-bounded: an Impfpass is
 * a lifetime document and the whole of it rides when the leaf and the module
 * admit it. No due-status and no gap analysis — the page reproduces the
 * record, it does not adjudicate it.
 */
export function ImmunizationsSection({
  t,
  report,
  scope,
  fmtCalendarDate,
}: {
  t: Translate;
  report: DoctorReportData;
  scope: LeafScope;
  /** A dose date is a calendar date at UTC midnight, never an instant. */
  fmtCalendarDate: (iso: string) => string;
}) {
  const doses = report.immunizations ?? [];

  /** "3 of 4" / "Booster" / "Dose 2", from the server-resolved series. */
  const doseDisplay = (series: (typeof doses)[number]["series"]) => {
    const primary = series[0];
    if (!primary) return null;
    if (primary.booster) return t("vaccinations.series.booster");
    if (primary.total !== null) {
      return t("vaccinations.series.ofTotal", {
        position: primary.position,
        total: primary.total,
      });
    }
    return t("vaccinations.series.doseN", { position: primary.position });
  };

  return (
    <LeafSection
      t={t}
      scope={scope}
      leaves={["IMMUNIZATIONS"]}
      title={t("doctorReport.immunizationsTitle")}
      empty={doses.length === 0}
    >
      {doses.map((dose, index) => (
        <StatRow
          key={`${dose.occurredAt}-${index}`}
          label={
            dose.antigenSlug
              ? t(`vaccinations.catalog.${dose.antigenSlug}`)
              : (dose.vaccineName ?? "—")
          }
          value={compose([
            fmtCalendarDate(dose.occurredAt),
            doseDisplay(dose.series),
            dose.lotNumber
              ? `${t("doctorReport.immunizationsColLot")} ${dose.lotNumber}`
              : null,
            dose.lotExpiresOn
              ? t("vaccinations.row.lotExpires", {
                  date: fmtCalendarDate(dose.lotExpiresOn),
                })
              : null,
          ])}
        />
      ))}
    </LeafSection>
  );
}

/**
 * The imaging exams (#1672). Reference data, newest first like the ECG
 * recordings below them. The conclusion is the person's own words; the files are not on
 * the page.
 */
function ImagingSection({
  t,
  report,
  scope,
  fmtCalendarDate,
}: {
  t: Translate;
  report: DoctorReportData;
  scope: LeafScope;
  /** An exam day is a calendar date at UTC midnight, never an instant. */
  fmtCalendarDate: (iso: string) => string;
}) {
  const exams = report.imagingExams ?? [];
  return (
    <LeafSection
      t={t}
      scope={scope}
      leaves={["IMAGING_EXAMS"]}
      title={t("doctorReport.imagingTitle")}
      empty={exams.length === 0}
    >
      {exams.map((exam, index) => (
        <StatRow
          key={`${exam.performedAt}-${index}`}
          label={compose([
            t(`imaging.modality.${exam.modality}`),
            imagingRegionLabel(t, exam.bodyPart, exam.side),
          ])}
          value={compose([
            fmtCalendarDate(exam.performedAt),
            exam.facility,
            exam.conclusion,
          ])}
        />
      ))}
    </LeafSection>
  );
}

/** The ECG recordings, newest first, each with the device's own result. */
function EcgSection({
  t,
  report,
  scope,
  fmtDateTime,
}: {
  t: Translate;
  report: DoctorReportData;
  scope: LeafScope;
  fmtDateTime: (iso: string) => string;
}) {
  const ecg = report.ecg ?? null;
  return (
    <LeafSection
      t={t}
      scope={scope}
      leaves={["ECG_RECORDINGS"]}
      title={t("insights.ecg.crossLink.title")}
      empty={ecg === null}
    >
      {ecg?.truncation ? (
        <p className="text-muted-foreground mb-3 text-xs">
          {t("doctorReport.sideEffectsShowing", {
            shown: ecg.truncation.included,
            total: ecg.truncation.total,
          })}
        </p>
      ) : null}
      {ecg?.recordings.map((row, index) => (
        <StatRow
          key={`${row.recordedAt}-${index}`}
          label={fmtDateTime(row.recordedAt)}
          value={compose([
            `${t("insights.ecg.meta.deviceResult")}: ${ecgResultLabel(row.result, t) ?? t("insights.ecg.result.none")}`,
            row.averageHeartRate === null
              ? null
              : t("insights.ecg.meta.bpmValue", { bpm: row.averageHeartRate }),
          ])}
        />
      ))}
    </LeafSection>
  );
}

/** The person's own metrics over the period, by name. */
function CustomMetricsSection({
  t,
  report,
  scope,
  fmtDate,
  fmtDigits,
}: {
  t: Translate;
  report: DoctorReportData;
  scope: LeafScope;
  fmtDate: (iso: string) => string;
  fmtDigits: (n: number, digits?: number) => string;
}) {
  const metrics = report.customMetrics ?? [];
  const left = report.customMetricsOtherUnit ?? [];
  return (
    <LeafSection
      t={t}
      scope={scope}
      leaves={["CUSTOM_METRICS"]}
      title={t("customMetrics.sectionTitle")}
      empty={metrics.length + left.length === 0}
    >
      {metrics.map((metric) => {
        const { name, unit, decimals } = metric;
        const value = (n: number) => formatMetricValue(n, decimals, fmtDigits);
        return (
          <StatRow
            key={name}
            label={`${name} (${unit})`}
            value={compose([
              `${t("doctorReport.colCurrent")} ${value(metric.latest)}`,
              `${t("doctorReport.colAvgPeriod")} ${value(metric.avg)}`,
              `${t("doctorReport.colMin")} ${value(metric.min)}`,
              `${t("doctorReport.colMax")} ${value(metric.max)}`,
              `${t("doctorReport.colN")} ${metric.count}`,
              `${t("doctorReport.symptomsColLast")} ${fmtDate(metric.latestAt)}`,
            ])}
          />
        );
      })}
      {left.map(({ name, count }) => (
        <StatRow
          key={`${name}:left`}
          label={name}
          value={t("doctorReport.otherUnitEntries", { count })}
        />
      ))}
    </LeafSection>
  );
}

/** Imaging exams, ECG recordings and own metrics, in the PDF's order. */
export function ExamSections(
  props: Parameters<typeof ImagingSection>[0] &
    Parameters<typeof EcgSection>[0] &
    Parameters<typeof CustomMetricsSection>[0],
) {
  return (
    <>
      <ImagingSection {...props} />
      <EcgSection {...props} />
      <CustomMetricsSection {...props} />
    </>
  );
}
