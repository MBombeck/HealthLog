/**
 * The amount of a scheduled dose comes from the plan the dose belongs to.
 *
 * `Medication.dose` names the medication: a card's title, a list, a backup. It
 * says nothing about one dose, because a plan may take another amount on
 * another weekday or at another time. A reminder, a form and the stock that
 * read it (or the first plan with the same clock time) were wrong on half the
 * days. The one answer is `src/lib/medications/scheduling/slot-dose.ts` on the
 * server and the `slotDose` it publishes on a client.
 *
 * This holds the files that read the medication's own dose. A new one belongs
 * here only when it names the medication; for a dose that is due, taken or
 * missed read `slotDose` and say it with `slotDoseText`.
 *
 * Asking whether a medication is dosed in applications (`isUnmeasuredDose`) is
 * about the medication, not one dose, and does not count.
 *
 * `Medication.unitsPerDose` has the same limit and a list of its own: what one
 * dose takes from the supply is `SlotDoses.units`.
 *
 * The limit: it knows the usual names of the variable (`medication`, `med`,
 * `m`, `row`), not every one.
 */
import { describe, expect, it } from "vitest";

import {
  readSourceFolder,
  stripComments,
} from "@/__tests__/helpers/source-files";

const OWN_DOSE_RE =
  /(?<![\w."'`-]|isUnmeasuredDose\()(?:medication|med|m|row)\??\.dose\b(?![-.\w])/;
const OWN_UNITS_RE =
  /(?<![\w."'`-])(?:medication|med|m)\??\.unitsPerDose\b(?![-\w])/;

/** Files that name a medication, not a dose of it. */
const NAMES_THE_MEDICATION = [
  "app/api/medications/[id]/inventory/route.ts",
  "app/insights/medications/page.tsx",
  "app/medications/page-client.tsx",
  "components/insights/glp1-substance-curve-summary.tsx",
  "components/links/related-pickers.tsx",
  "components/medications/detail/medication-detail-tabs.tsx",
  "components/medications/detail/settings/settings-tab.tsx",
  "components/medications/detail/snapshot-wizard-payload.ts",
  "components/medications/drug-level-chart.tsx",
  "components/medications/glp1-medication-card.tsx",
  "components/medications/intake-form/intake-form.tsx",
  "components/medications/medication-card.tsx",
  "components/medications/medication-order-editor.tsx",
  "components/medications/medication-table.tsx",
  "components/medications/take-all-due-dialog.tsx",
  "components/medications/use-card-intake.tsx",
  "components/seizures/rescue-doses.tsx",
  "components/seizures/seizure-type-sheet.tsx",
  "components/settings/medications-section.tsx",
  // Handed to the dose history (as in bp-home-week/report, day/records and the
  // report's medications), which asks it whether the last step still holds.
  "lib/ai/coach/glp1-snapshot.ts",
  "lib/day/taken-intakes.ts",
  "lib/bp-home-week/report-lines.ts",
  "lib/bp-home-week/report.ts",
  "lib/day/records.ts",
  "lib/doctor-report-pdf/seizure-section.ts",
  "lib/doctor-report/medications.ts",
  "lib/doctor-report/medication-lines.ts",
  "lib/emergency-card/card-data.ts",
  "lib/emergency-card/rows.ts",
  "lib/export.ts",
  "lib/export/medications-backup.ts",
  "lib/export/medications-restore.ts",
  "lib/fhir/resources/medications.ts",
  "lib/import/medications-csv.ts",
  "lib/insights/blood-pressure-status.ts",
  "lib/insights/comprehensive-overview/medication-compliance.ts",
  "lib/insights/feature-medications.ts",
  "lib/insights/medication-compliance-status.ts",
  "lib/mcp/doctor-visit-summary.ts",
  "lib/mcp/resources.ts",
  "lib/mcp/tools/fetch.ts",
  "lib/mcp/tools/get-medication-schedule.ts",
  "lib/mcp/tools/search.ts",
  "lib/medications/format-dose.ts",
  "lib/medications/inventory/service.ts",
  "lib/medications/leaflet-registries.ts",
  "lib/medications/plan-amount.ts",
  "lib/medications/scheduled-doses.ts",
  "lib/medications/schedule-input.ts",
  "lib/medications/scheduling/schedule-eras.ts",
  "lib/medications/scheduling/slot-dose.ts",
  "lib/medications/update-medication/update-medication.ts",
  "lib/medications/update-medication/write.ts",
  "lib/links/link-service.ts",
  "lib/links/related.ts",
  "lib/search/search-records.ts",
  "lib/telegram-dose-medications.ts",
  "lib/timeline/lanes.ts",
];

/** Files that name the medication's default units, or resolve from them. */
const NAMES_THE_UNITS = [
  "app/api/medications/[id]/inventory/route.ts",
  "app/medications/page-client.tsx",
  "components/medications/detail/medication-detail-tabs.tsx",
  "components/medications/detail/settings/settings-tab.tsx",
  "components/medications/detail/snapshot-wizard-payload.ts",
  "components/medications/use-card-intake.tsx",
  "lib/export/medications-backup.ts",
  "lib/export/medications-restore.ts",
  "lib/jobs/medication-low-stock.ts",
  "lib/medications/inventory/consumption.ts",
  "lib/medications/list-read.ts",
  "lib/medications/plan-amount.ts",
  "lib/medications/read-medication.ts",
  "lib/medications/scheduling/slot-dose.ts",
  "lib/medications/supply-runway.ts",
  "lib/openapi/routes/medications/schemas.ts",
];

const FILES = readSourceFolder("src", {
  floor: 1000,
  include: (rel) =>
    !rel.startsWith("generated/") &&
    !rel.includes("__tests__/") &&
    !/\.test\.tsx?$/.test(rel),
}).map(([rel, text]) => [rel, stripComments(text)] as const);

describe("a dose reads its amount from its own plan", () => {
  it("reads the medication's dose only where it names the medication", () => {
    const readers = FILES.filter(([, text]) => OWN_DOSE_RE.test(text))
      .map(([rel]) => rel)
      .sort();
    expect(readers.length).toBeGreaterThan(20);
    expect(readers).toEqual([...NAMES_THE_MEDICATION].sort());
  });

  it("reads the medication's units only where no dose is booked", () => {
    const readers = FILES.filter(([, text]) => OWN_UNITS_RE.test(text))
      .map(([rel]) => rel)
      .sort();
    expect(readers).toEqual([...NAMES_THE_UNITS].sort());
  });

  it("never falls back from a plan's dose to the medication's", () => {
    const FALLBACK = /\bdose\s*(?:\?\?|\|\|)\s*(?:medication|med|m)\??\.dose\b/;
    expect(FALLBACK.test("schedule.dose ?? med.dose")).toBe(true);
    expect(FILES.filter(([, text]) => FALLBACK.test(text))).toEqual([]);
  });
});
