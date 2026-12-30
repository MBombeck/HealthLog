/**
 * The public clinician view.
 *
 * A pure server component: it receives an already-resolved, owner-scoped
 * {@link DoctorReportData} plus a server-side translator and renders a
 * read-only clinical summary. NO client hooks, NO session, NO AI or coach, NO
 * markdown — every value renders as escaped React text.
 *
 * Layout follows the catalogue's own group order, which is also the PDF's, so
 * the picker a person ticked, the page their doctor opens and the file that
 * doctor files all describe the record in the same sequence: the emergency
 * sheet first (it is page one of the PDF for the same reason) → personal
 * details → the questions for the visit → the measurement groups → glucose →
 * lab values → medications, GLP-1, the noted side effects and the dose log →
 * conditions, visits, immunizations, allergies → family history, health
 * profile, mood, cycle → a FENCED, muted wellness card
 * carrying the load-bearing "descriptive, not a clinical assessment"
 * disclaimer → the attached documents.
 *
 * Every card is gated by the link's frozen selection through {@link LeafScope}
 * rather than by the presence of its data. The two are not the same question:
 * the aggregator already applies the selection, but a section that reads only
 * "is there data" trusts an upstream gate it cannot see, and it cannot tell a
 * withheld leaf from an empty one. `LeafScope` also carries the OWNER's module
 * state, which is the third case — shared, but the domain is switched off on
 * the account it came from.
 *
 * The section components live in `./report-sections` (measurements, glucose,
 * medications, allergies, health profile, wellness), `./identity-sections`,
 * `./history-sections`, `./therapy-sections` and `./sensitive-sections`; the
 * document list in `./documents-list`, the downloads in `./download-actions`.
 */
import { withFormattedDoses } from "@/lib/medications/format-dose";
import type { DoctorReportData } from "@/lib/doctor-report-data";
import { formatDate } from "@/lib/date-format";
import { formatLabValue, type LabNumberFormat } from "@/lib/labs/format-value";
import {
  makeFormatters,
  type DateFormatPreference,
  type TimeFormatPreference,
} from "@/lib/format-locale";
import type { Locale } from "@/lib/i18n/config";
import { DEFAULT_TIMEZONE, validTimezoneOr } from "@/lib/tz/format";
import type { ShareViewDocument } from "@/lib/clinician-share/share-view-data";
import type { ReportLeafId } from "@/lib/report-selection/catalogue";
import type { ReportSelection } from "@/lib/report-selection/selection";
import { PageHeader } from "@/components/ui/page-header";
import { BpHomeWeekSection } from "./bp-home-week-section";
import { SharedDocuments } from "./documents-list";
import { ShareDownloadActions } from "./download-actions";
import { EmergencySection, PatientIdentitySection } from "./identity-sections";
import {
  IllnessSection,
  SeizuresSection,
  ImagingSection,
  ImmunizationsSection,
  SurgicalHistorySection,
  LabResultsSection,
  VisitsSection,
} from "./history-sections";
import { Glp1Section, MedicationLogSections } from "./therapy-sections";
import {
  MedicationEffectSection,
  WorkoutsSection,
} from "./activity-effect-sections";
import {
  CycleSection,
  FamilyHistorySection,
  MoodSection,
} from "./sensitive-sections";
import {
  AllergiesSection,
  AnamnesisSection,
  BmiSection,
  GlucoseSection,
  MeasurementGroups,
  MedicationsSection,
  WellnessSection,
  makeLeafScope,
} from "./report-sections";
import { VisitQuestionsSection } from "./visit-questions-section";

type Translate = (
  key: string,
  vars?: Record<string, string | number>,
) => string;

interface ClinicianViewProps {
  t: Translate;
  /** Owner-set label for the share (e.g. a clinic note). */
  label: string;
  /** ISO expiry instant — surfaced so the clinician knows the link lifetime. */
  expiresAt: string;
  /**
   * The owner-scoped report payload, or `null` for a documents-only share.
   * When `null` NO health metric is rendered — only the header, the
   * disclaimer, and the attached documents.
   */
  report: DoctorReportData | null;
  /** The link's frozen selection, resolved. */
  selection: ReportSelection;
  /**
   * Leaves the link DOES carry whose owning module is switched off on the
   * owner's account. The payload cannot express this — the aggregator ANDs the
   * selection and the module map and returns the same nothing either way — so
   * it arrives beside the payload and the affected cards say so in words
   * rather than rendering as an empty section the recipient would read as "no
   * data recorded".
   */
  unavailableLeaves?: readonly ReportLeafId[];
  /**
   * A documents-only link. Hides the reporting-period line (there is no
   * report) and, together with a `null` report, keeps every health section off
   * the page.
   */
  documentOnly?: boolean;
  /**
   * The frozen document set on this link (metadata only — never bytes). Each
   * entry points at the token-scoped serve route, the one decrypt path.
   */
  documents?: ShareViewDocument[];
  /** The raw share token from the path — used to build serve-route URLs. */
  token?: string;
  /** Viewer locale (byte formatting only). Defaults to English. */
  locale?: Locale;
  /**
   * Issue #490 — the share OWNER's profile timezone. Period start/end and the
   * expiry date render in this zone so the dates agree with the patient-tz
   * aggregation behind the stats (and with the doctor-report PDF).
   */
  timezone?: string;
  /**
   * Issue #922 — the share OWNER's hour cycle and date order. This is the
   * owner's record, so it is spelled the owner's way; the viewing clinician
   * has no profile here. Both travel the same route as `timezone` above
   * (resolved off the owner row in the page), and both are REQUIRED so a
   * future caller cannot quietly drop the preference again.
   */
  timeFormat: TimeFormatPreference;
  dateFormat: DateFormatPreference;
}

/**
 * A date-only value (a date of birth, a dose date) as its calendar date in
 * the owner's date order, the same in every zone. Read as an instant in the
 * owner's zone it fell on the previous day west of UTC.
 */
function calendarDateIn(dateFormat: DateFormatPreference, locale: Locale) {
  return (iso: string) => formatDate(iso.slice(0, 10), dateFormat, locale);
}

/** What this page is, which days it covers, until when, and its downloads. */
function ProvenanceHeader({
  t,
  label,
  expiresAt,
  period,
  token,
  fmtDate,
}: Pick<ClinicianViewProps, "t" | "label" | "expiresAt"> & {
  /** Absent on a link that shares documents alone. */
  period: DoctorReportData["period"] | undefined;
  token: string;
  fmtDate: (iso: string) => string;
}) {
  return (
    <header className="mb-6 space-y-1.5">
      <PageHeader title={t("clinicianView.title")} meta={label} />
      {period ? (
        <p className="text-muted-foreground mt-3 text-sm">
          {t("clinicianView.period", {
            start: fmtDate(period.start),
            end: fmtDate(period.end),
          })}
        </p>
      ) : null}
      <p className="text-muted-foreground mt-1 text-xs">
        {t("clinicianView.expires", { date: fmtDate(expiresAt) })}
      </p>
      {period && token ? <ShareDownloadActions t={t} token={token} /> : null}
      <p className="border-border bg-muted/40 text-muted-foreground mt-3 rounded-md border p-3 text-xs">
        {t("clinicianView.provenance")}
      </p>
    </header>
  );
}

export function ClinicianView({
  t,
  label,
  expiresAt,
  report: recorded,
  selection,
  unavailableLeaves = [],
  documents = [],
  documentOnly = false,
  token = "",
  locale = "en",
  timezone,
  timeFormat,
  dateFormat,
}: ClinicianViewProps) {
  const report = recorded && withFormattedDoses(recorded, t, locale);
  // The owner's zone (#490), Europe/Berlin when unreadable, and date order (#922).
  const timeZone = validTimezoneOr(timezone, DEFAULT_TIMEZONE);
  const fmt = makeFormatters(locale, timeZone, timeFormat, dateFormat);
  const fmtDateTime = (iso: string) => fmt.dateTime(new Date(iso));
  // Two decimals at most, in the owner's notation: "80,5" for a German reader.
  const fmtNum = (n: number) => fmt.number(Math.round(n * 100) / 100);
  /** A share in percent points (0 to 100), in the viewer's own notation. */
  const fmtPct = (n: number, digits = 0) => fmt.percent(n / 100, digits);
  // A lab figure or a dose is what was recorded, not a statistic: it keeps
  // every digit it holds, so a PSA of 0.034 does not read as 0.03.
  const fmtRecorded: LabNumberFormat = (n, printed) =>
    formatLabValue(n, fmt.number, printed);
  const scope = makeLeafScope(selection, unavailableLeaves);

  return (
    <main
      id="main-content"
      className="mx-auto min-h-dvh w-full max-w-3xl px-4 py-8"
    >
      <ProvenanceHeader
        t={t}
        label={label}
        expiresAt={expiresAt}
        period={documentOnly ? undefined : report?.period}
        token={token}
        fmtDate={fmt.date}
      />

      <div className="space-y-4">
        {report ? (
          <>
            {/* ── identity ─────────────────────────────────────────── */}
            <EmergencySection
              t={t}
              report={report}
              scope={scope}
              locale={locale}
            />
            <PatientIdentitySection
              t={t}
              report={report}
              scope={scope}
              fmtCalendarDate={calendarDateIn(dateFormat, locale)}
            />

            <VisitQuestionsSection
              t={t}
              report={report}
              scope={scope}
              fmtDate={fmt.date}
            />

            {/* ── measurements ─────────────────────────────────────── */}
            <MeasurementGroups
              t={t}
              report={report}
              scope={scope}
              fmtDigits={fmt.number}
            />
            <BpHomeWeekSection
              t={t}
              report={report}
              scope={scope}
              fmtCalendarDate={calendarDateIn(dateFormat, locale)}
            />
            <BmiSection t={t} report={report} scope={scope} fmtNum={fmtNum} />

            <WorkoutsSection
              t={t}
              report={report}
              scope={scope}
              fmtDigits={fmt.number}
            />

            {/* ── glucose and labs ─────────────────────────────────── */}
            <GlucoseSection
              t={t}
              report={report}
              scope={scope}
              fmtDigits={fmt.number}
            />
            <LabResultsSection
              t={t}
              report={report}
              scope={scope}
              timeZone={timeZone}
              fmtDate={fmt.date}
              fmtLab={fmtRecorded}
            />

            <ImagingSection
              t={t}
              report={report}
              scope={scope}
              fmtCalendarDate={calendarDateIn(dateFormat, locale)}
            />
            {/* ── medications ──────────────────────────────────────── */}
            <MedicationsSection
              t={t}
              report={report}
              scope={scope}
              locale={locale}
              fmtDate={fmt.date}
              fmtPct={fmtPct}
            />
            <MedicationEffectSection
              t={t}
              report={report}
              scope={scope}
              fmtDigits={fmt.number}
              fmtDay={(day) => fmt.dateShortSmartCalendar(day)}
            />
            <Glp1Section
              t={t}
              report={report}
              scope={scope}
              timeZone={timeZone}
              fmtDate={fmt.date}
              fmtNum={fmtNum}
              fmtRecorded={fmtRecorded}
            />
            <MedicationLogSections
              t={t}
              report={report}
              scope={scope}
              locale={locale}
              fmtDateTime={fmtDateTime}
              fmtRecorded={fmtRecorded}
            />

            {/* ── history ──────────────────────────────────────────── */}
            <IllnessSection
              t={t}
              report={report}
              scope={scope}
              fmtDate={fmt.date}
            />
            <SeizuresSection t={t} report={report} scope={scope} />
            <VisitsSection
              t={t}
              report={report}
              scope={scope}
              fmtDate={fmt.date}
            />
            <SurgicalHistorySection
              t={t}
              report={report}
              scope={scope}
              fmtDate={fmt.date}
            />
            <ImmunizationsSection
              t={t}
              report={report}
              scope={scope}
              fmtCalendarDate={calendarDateIn(dateFormat, locale)}
            />
            <AllergiesSection t={t} report={report} scope={scope} />

            {/* ── the fenced tier, as the owner chose it ───────────── */}
            <FamilyHistorySection t={t} report={report} scope={scope} />
            <AnamnesisSection
              t={t}
              report={report}
              scope={scope}
              fmtNum={fmtNum}
              fmtDate={fmt.date}
            />
            <MoodSection
              t={t}
              report={report}
              scope={scope}
              fmtNum={fmtNum}
              fmtPct={fmtPct}
            />
            <CycleSection
              t={t}
              report={report}
              scope={scope}
              fmtDate={fmt.date}
              fmtNum={fmtNum}
            />

            <WellnessSection
              t={t}
              report={report}
              scope={scope}
              fmtNum={fmtNum}
            />
          </>
        ) : null}

        {/* ── Shared documents ────────────────────────────────────── */}
        <SharedDocuments
          t={t}
          documents={documents}
          token={token}
          locale={locale}
        />
      </div>

      <footer className="border-border text-muted-foreground mt-8 border-t pt-4 text-center text-xs">
        {t("clinicianView.footer")}
      </footer>
    </main>
  );
}
