/**
 * The doctor report's illness episodes and the person's own symptoms. Both
 * are present only when their leaf was chosen, the illness module is on and
 * the window holds something (the aggregator decides); a purely factual
 * table each, no colour and no severity tint. Neither prints a note.
 */
import type { Laterality } from "@/generated/prisma/client";
import { lateralityLabelKey } from "@/lib/encounters/kind-label";
import { roundTo } from "@/lib/stats/central";

import { drawPlainTable } from "./plain-table";
import type { DoctorReportPdfRenderContext } from "./render-context";

export function drawIllnessTable(
  context: DoctorReportPdfRenderContext,
  start: number,
): number {
  const { data, t, fmtDate } = context;
  const episodes = data.illnessEpisodes ?? [];
  // The body site, in its own column only when at least one
  // condition in the window names one, so a report without any keeps the
  // table it always had. Same wording as the surgical history's site cell.
  const withSite = episodes.some((ep) => ep.bodySite);
  const conditionSite = (ep: (typeof episodes)[number]) => {
    if (!ep.bodySite) return "—";
    if (!ep.laterality) return ep.bodySite;
    return t("encounters.bodySiteWithSide", {
      site: ep.bodySite,
      side: t(lateralityLabelKey(ep.laterality as Laterality)),
    });
  };
  return drawPlainTable(
    context,
    start,
    t("doctorReport.illnessTitle"),
    [
      t("doctorReport.illnessColCondition"),
      ...(withSite ? [t("doctorReport.illnessColBodySite")] : []),
      t("doctorReport.illnessColType"),
      t("doctorReport.illnessColLifecycle"),
      t("doctorReport.illnessColOnset"),
      t("doctorReport.illnessColResolved"),
    ],
    episodes.map((ep) => [
      ep.label,
      ...(withSite ? [conditionSite(ep)] : []),
      t(`illness.type.${ep.type}`),
      t(`illness.lifecycle.${ep.lifecycle}`),
      fmtDate(ep.onsetAt),
      ep.resolvedAt ? fmtDate(ep.resolvedAt) : t("doctorReport.illnessOngoing"),
    ]),
  );
}

export function drawSymptomsTable(
  context: DoctorReportPdfRenderContext,
  start: number,
): number {
  const { data, t, num, fmtDate } = context;
  return drawPlainTable(
    context,
    start,
    t("doctorReport.symptomsTitle"),
    [
      t("symptoms.entry.symptom"),
      t("doctorReport.colCount"),
      t("doctorReport.symptomsColDays"),
      t("doctorReport.colAvgPeriod"),
      t("doctorReport.colMax"),
      t("doctorReport.symptomsColLast"),
    ],
    (data.symptoms ?? []).map((symptom) => [
      symptom.label ?? t("symptoms.unreadableLabel"),
      String(symptom.count),
      String(symptom.days),
      num(roundTo(symptom.avgIntensity, 1)),
      String(symptom.maxIntensity),
      fmtDate(symptom.lastOccurredAt),
    ]),
  );
}
