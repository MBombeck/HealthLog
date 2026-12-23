/**
 * The `identity` group on the clinician view: who the record belongs to, and
 * the emergency sheet.
 *
 * Both leaves were selectable on a share link long before anything rendered
 * them, so a person who ticked "Emergency information" handed over a link that
 * showed none of it. These are the render halves of those two controls.
 *
 * The third leaf of the group, `INSURANCE`, has no renderer and must not get
 * one: `SHARE_LINK_FORBIDDEN_LEAVES` refuses it at share-link creation, so no
 * link can carry it and the aggregator therefore never fills the fields. The
 * structural guard in `src/__tests__/share-view-leaf-render-guard.test.ts`
 * holds that pair together.
 *
 * A pure server component: no client hooks, no session, no markdown — every
 * value renders as escaped React text.
 */
import type { DoctorReportData } from "@/lib/doctor-report-data";
import { emergencySheet } from "@/lib/doctor-report/emergency-sheet";
import type { EmergencyCardField } from "@/lib/emergency-card/field-constants";
import type { Locale } from "@/lib/i18n/config";
import type { ReportLeafId } from "@/lib/report-selection/catalogue";
import {
  LeafSection,
  StatRow,
  type LeafScope,
  type Translate,
} from "./report-sections";
import { EmptyState } from "@/components/ui/empty-state";

/**
 * Only the three stored gender values get a label. A row on a clinical
 * document is a positive claim, so an unrecognised string leaves the line out
 * rather than asserting a value the account never chose — the same rule the
 * PDF cover applies.
 */
const GENDER_LABEL_KEYS: Record<string, string> = {
  MALE: "doctorReport.genderMale",
  FEMALE: "doctorReport.genderFemale",
  OTHER: "doctorReport.genderOther",
};

/**
 * Name, date of birth, gender, height — the cover block of the PDF, as rows.
 *
 * The insurer fields on `report.patient` are NOT read here. They ride the
 * `INSURANCE` leaf, which a share link cannot carry, so they are always null
 * on this surface; naming them would be the beginning of a path by which they
 * one day would not be.
 */
export function PatientIdentitySection({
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
  const patient = report.patient;
  const name = patient.name;
  const genderKey = patient.gender
    ? GENDER_LABEL_KEYS[patient.gender]
    : undefined;
  const rows: Array<{ label: string; value: string }> = [];
  if (name) {
    rows.push({ label: t("clinicianView.identity.name"), value: name });
  }
  if (patient.dateOfBirth) {
    rows.push({
      label: t("doctorReport.dateOfBirth"),
      value: fmtCalendarDate(patient.dateOfBirth),
    });
  }
  if (genderKey) {
    rows.push({ label: t("doctorReport.gender"), value: t(genderKey) });
  }
  if (patient.heightCm) {
    rows.push({
      label: t("doctorReport.height"),
      value: `${patient.heightCm} cm`,
    });
  }

  return (
    <LeafSection
      t={t}
      scope={scope}
      leaves={["PATIENT_IDENTITY"]}
      title={t("reportSelection.groupIdentity")}
      empty={rows.length === 0}
    >
      {rows.map((row) => (
        <StatRow key={row.label} label={row.label} value={row.value} />
      ))}
    </LeafSection>
  );
}

/**
 * The emergency sheet. In the PDF this is page one, alone, under a red banner,
 * because it is what somebody reads in an acute situation; here it is the
 * first card on the page and it is framed rather than plain, for the same
 * reason.
 *
 * The rows are the ones the PDF prints (`emergencySheet`). Three of them come
 * from OTHER leaves: allergies from `ALLERGIES`, the drug list from
 * `MEDICATION_LIST`, chronic conditions from `ILLNESS_EPISODES` and
 * `ANAMNESIS`. The aggregator reads each only when its own leaf is on the
 * link; the scope is asked again here, as every section on this page does. A
 * withheld leaf has no row: "Not recorded" would state an absence in the
 * record where the truth is an absence in the share, and on this card that
 * particular lie is the dangerous one.
 */
const EMERGENCY_FIELD_LEAVES: Partial<
  Record<EmergencyCardField, readonly ReportLeafId[]>
> = {
  ALLERGIES: ["ALLERGIES"],
  MEDICATIONS: ["MEDICATION_LIST"],
  CONDITIONS: ["ILLNESS_EPISODES", "ANAMNESIS"],
};

export function EmergencySection({
  t,
  report,
  scope,
  locale,
}: {
  t: Translate;
  report: DoctorReportData;
  scope: LeafScope;
  locale: Locale;
}) {
  if (!scope.admits("EMERGENCY")) return null;

  const emergency = report.emergency ?? null;
  const unavailable = scope.unavailable("EMERGENCY");
  const sheet = emergency
    ? emergencySheet(
        {
          ...emergency,
          fields: emergency.fields.filter(
            (field) =>
              EMERGENCY_FIELD_LEAVES[field]?.some((leaf) =>
                scope.admits(leaf),
              ) ?? true,
          ),
        },
        t,
        locale,
      )
    : null;

  return (
    <section
      data-leaf="EMERGENCY"
      className="border-destructive/50 bg-destructive/5 rounded-lg border p-4 md:p-6"
    >
      <h2 className="mb-1 text-base font-semibold">
        {t("doctorReport.emergency.title")}
      </h2>
      <p className="text-muted-foreground mb-3 text-xs">
        {t("doctorReport.emergency.subtitle")}
        {sheet ? ` ${sheet.asOf}` : null}
      </p>
      {unavailable ? (
        <p className="text-muted-foreground text-sm">
          {t("clinicianView.sectionUnavailable")}
        </p>
      ) : sheet === null ? (
        <EmptyState variant="plain" title={t("clinicianView.sectionEmpty")} />
      ) : (
        sheet.rows.map((row) => (
          <StatRow
            key={row.label}
            label={row.label}
            value={row.value}
            emphasise={row.emphasise}
          />
        ))
      )}
    </section>
  );
}
