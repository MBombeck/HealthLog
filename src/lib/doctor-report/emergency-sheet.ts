/**
 * The emergency sheet of the doctor report as label and value, for the two
 * places that print it: page one of the PDF and the first card of the
 * clinician view. The rows and their wording are the emergency card's own
 * (`emergencyCardRows`): an item outside `view.fields` has no row, "Not
 * recorded" stands only where nothing is stored, and a stored text that could
 * not be read says so.
 */
import {
  emergencyCardRows,
  formatCardDay,
  type Translate,
} from "@/lib/emergency-card/rows";
import type { DoctorReportData } from "@/lib/doctor-report-types";

export interface EmergencySheetRow {
  label: string;
  value: string;
  emphasise: boolean;
}

export function emergencySheet(
  view: NonNullable<DoctorReportData["emergency"]>,
  t: Translate,
  locale: string,
): { asOf: string; rows: EmergencySheetRow[] } {
  return {
    // The sheet holds the state of one day, whatever the report's period is.
    asOf: t("emergencyCard.savedOn", {
      date: formatCardDay(locale, view.asOf),
    }),
    rows: emergencyCardRows(view, t, locale).map((row) => ({
      label: row.label,
      // Contacts keep the lines they were written in; a list reads on.
      value: row.lines.join(row.key === "CONTACTS" ? "\n" : "; "),
      emphasise: row.emphasise,
    })),
  };
}
