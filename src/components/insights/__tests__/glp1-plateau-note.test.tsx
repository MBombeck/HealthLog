import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

/**
 * The plateau finding belongs to one medication. On a medication's own page
 * the note shows only when the finding names that medication; the Insights
 * page covers them all and shows it whichever it names.
 */

vi.mock("@tanstack/react-query", () => ({
  useQuery: () => ({
    data: {
      plateau: {
        medicationId: "med-1",
        drug: "Mounjaro",
        doseValue: 7.5,
        doseUnit: "mg",
        doseSince: "2026-04-01",
        daysOnDose: 30,
        weightDeltaKg: -0.2,
        readingsCount: 9,
      },
      windowDays: 21,
    },
  }),
}));
vi.mock("@/lib/i18n/context", () => ({
  useTranslations: () => ({ t: (key: string) => key }),
  useFormatters: () => ({ number: (value: number) => String(value) }),
}));
vi.mock("@/hooks/use-unit-display", () => ({
  useUnitDisplay: () => ({
    toDisplayDelta: (_type: string, value: number) => value,
    unitFor: () => "kg",
  }),
}));
vi.mock("@/hooks/use-record-surface", () => ({
  useRecordViewer: () => ({}),
}));
vi.mock("@/lib/sharing/record-page-surfaces", () => ({
  recordRuleAdmits: () => true,
}));

import { Glp1PlateauNote } from "@/components/insights/glp1-plateau-note";

const SLOT = 'data-slot="glp1-plateau-note"';

describe("Glp1PlateauNote", () => {
  it("shows on the page of the medication the finding names", () => {
    expect(
      renderToStaticMarkup(<Glp1PlateauNote medicationId="med-1" />),
    ).toContain(SLOT);
  });

  it("stays off another medication's page", () => {
    expect(renderToStaticMarkup(<Glp1PlateauNote medicationId="med-2" />)).toBe(
      "",
    );
  });

  it("shows on the page that covers every medication", () => {
    expect(renderToStaticMarkup(<Glp1PlateauNote />)).toContain(SLOT);
  });
});
