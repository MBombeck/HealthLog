/**
 * What the report says about one medication and one logged dose, for the two
 * places that print them: the PDF and the clinician view. One wording and one
 * cut, so the file a doctor saves names the same drugs, states and doses as
 * the page it came from. Pure: the caller brings translator and formats.
 */
import type { DoctorReportData } from "@/lib/doctor-report-types";
import { withUnit } from "@/lib/format/unit-join";
import type { Locale } from "@/lib/i18n/config";
import { formatDose } from "@/lib/medications/format-dose";
import {
  describeInjectionSite,
  INJECTION_SITE_KEYS,
  type InjectionSiteKey,
} from "@/lib/medications/injection-sites";
import { dateOnlyAtNoonUtc } from "@/lib/tz/date-only";

type Translate = (
  key: string,
  vars?: Record<string, string | number>,
) => string;

type ReportMedicationRow = DoctorReportData["medications"][number];
type LoggedDose = NonNullable<
  DoctorReportData["medicationAdministrations"]
>[number];

/** The stored dose in the reader's words, or null when none is set. */
export function medicationDoseText(
  med: Pick<ReportMedicationRow, "dose">,
  t: Translate,
  locale: Locale,
): string | null {
  return med.dose?.trim() ? formatDose(med.dose, t, locale) : null;
}

/** A calendar day at noon UTC, so no zone shifts it to a neighbour. */
function calendarDay(key: string, fmtDate: (iso: string) => string): string {
  return fmtDate(dateOnlyAtNoonUtc(key).toISOString());
}

/**
 * Why a listed medication was not simply running: paused, a one-time dose, or
 * taken as needed. Null for one that ran on its plan.
 */
export function medicationStateText(
  med: Pick<ReportMedicationRow, "asNeeded" | "state">,
  t: Translate,
  fmtDate: (iso: string) => string,
): string | null {
  if (med.state?.kind === "PAUSED") {
    return med.state.since
      ? `${t("medications.pausedSince")} ${calendarDay(med.state.since, fmtDate)}`
      : t("medications.inactive");
  }
  if (med.state?.kind === "ONE_TIME_TAKEN") {
    return `${t("medications.scheduling.cadence.kind.oneShot")} ${calendarDay(med.state.on, fmtDate)}`;
  }
  return med.asNeeded ? t("medications.asNeededMarker") : null;
}

/**
 * One line per course inside the window, in the caller's wording. None for a
 * one-time dose that was taken: its state line names the same day.
 */
export function medicationCourseLines(
  med: Pick<ReportMedicationRow, "courses" | "state">,
  fmtDate: (iso: string) => string,
  wording: {
    range: (days: { start: string; end: string }) => string;
    since: (days: { start: string }) => string;
  },
): string[] {
  if (med.state?.kind === "ONE_TIME_TAKEN") return [];
  return (med.courses ?? []).map((c) => {
    const start = calendarDay(c.startsOn, fmtDate);
    return c.endsOn
      ? wording.range({ start, end: calendarDay(c.endsOn, fmtDate) })
      : wording.since({ start });
  });
}

/** When a medication was taken: its courses, then how it stood at the end. */
export function medicationPeriodLines(
  med: Pick<ReportMedicationRow, "asNeeded" | "courses" | "state">,
  t: Translate,
  fmtDate: (iso: string) => string,
): string[] {
  const state = medicationStateText(med, t, fmtDate);
  return [
    ...medicationCourseLines(med, fmtDate, {
      range: (days) => t("doctorReport.courseRange", days),
      since: (days) => t("doctorReport.courseSince", days),
    }),
    ...(state ? [state] : []),
  ];
}

/** An injection site in the reader's words; an unknown stored one verbatim. */
export function injectionSiteText(site: string, t: Translate): string {
  return (INJECTION_SITE_KEYS as readonly string[]).includes(site)
    ? t(describeInjectionSite(site as InjectionSiteKey))
    : site;
}

/** One logged dose after its time and name: taken or skipped, amount, site. */
export function loggedDoseText(
  dose: LoggedDose,
  t: Translate,
  locale: Locale,
  fmtRecorded: (n: number) => string,
): string {
  return [
    dose.status === "completed"
      ? t("doctorReport.colTaken")
      : t("doctorReport.colSkipped"),
    dose.dose
      ? withUnit(fmtRecorded(dose.dose.value), dose.dose.unit)
      : dose.doseText
        ? formatDose(dose.doseText, t, locale)
        : null,
    dose.injectionSite ? injectionSiteText(dose.injectionSite, t) : null,
  ]
    .filter(Boolean)
    .join(", ");
}

/**
 * The most recent doses shown in full. The ledger itself is capped in the
 * hundreds or thousands (see `resolveMaxMedicationAdministrations`), which is
 * a reasonable size for a FHIR bundle a system files and an unreasonable one
 * for a page a person reads. Everything the cut hides is counted and named
 * rather than dropped silently.
 */
const DOSE_LOG_LIMIT = 20;

/**
 * The dose log as it is read: newest first, because a clinician asks "when did
 * they last take it", with the honest count of all logged doses. The
 * aggregator's own cap may already have trimmed the set; its `total` is the
 * denominator when it did.
 */
export function recentLoggedDoses(
  report: Pick<
    DoctorReportData,
    "medicationAdministrations" | "medicationAdministrationsTruncation"
  >,
): { shown: LoggedDose[]; total: number } {
  const ordered = [...(report.medicationAdministrations ?? [])].sort((a, b) =>
    b.effectiveAt.localeCompare(a.effectiveAt),
  );
  return {
    shown: ordered.slice(0, DOSE_LOG_LIMIT),
    total: report.medicationAdministrationsTruncation?.total ?? ordered.length,
  };
}
