/**
 * The report scope picker offers only what has data: a measurement leaf
 * without a reading, and the workouts and mood sections without an entry,
 * are not rows, so a group left with none is not a row either. A failed
 * presence read hides nothing.
 */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

import { I18nProvider } from "@/lib/i18n/context";

const presence: {
  data: unknown;
  isPending: boolean;
  isError: boolean;
} = { data: undefined, isPending: false, isError: false };

vi.mock("@/lib/queries/use-insights-presence", () => ({
  useInsightsPresence: () => presence,
}));

import { ReportScopePicker } from "../report-selection/report-scope-picker";

function render(): string {
  return renderToStaticMarkup(
    <I18nProvider initialLocale="en">
      <ReportScopePicker
        surface="export"
        selected={new Set()}
        onChange={() => {}}
      />
    </I18nProvider>,
  );
}

describe("ReportScopePicker data floor", () => {
  it("drops measurement groups without a reading", () => {
    presence.isError = false;
    presence.data = {
      metrics: { WEIGHT: { count: 9 }, BLOOD_PRESSURE_SYS: { count: 4 } },
      hasMood: false,
      hasWorkouts: false,
      records: {
        labs: false,
        imaging: false,
        medications: false,
        allergies: false,
        illness: false,
        symptoms: false,
        customMetrics: false,
        seizures: false,
        visits: false,
        visitQuestions: false,
        surgeries: false,
        immunizations: false,
        familyHistory: false,
        cycle: false,
        mood: false,
      },
    };
    const html = render();
    for (const group of [
      "labs",
      "imaging",
      "medications",
      "history",
      "glucose",
    ]) {
      expect(html).not.toContain(
        `data-testid="report-group-row-${group}-export"`,
      );
    }
    expect(html).toContain('data-testid="report-group-row-body-export"');
    expect(html).not.toContain(
      'data-testid="report-group-row-activity-export"',
    );
    expect(html).not.toContain(
      'data-testid="report-group-row-mobility-export"',
    );
    // Structured sections stay offered.
    expect(html).toContain('data-testid="report-group-row-identity-export"');
  });

  it("offers mood for an entry older than the overview's 90 days", () => {
    // `hasMood` looks back 90 days; a report can cover longer, so the leaf
    // reads the record section, which counts an entry of any age.
    presence.isError = false;
    presence.data = {
      metrics: {},
      hasMood: false,
      hasWorkouts: false,
      records: {
        labs: false,
        imaging: false,
        medications: false,
        allergies: false,
        illness: false,
        symptoms: false,
        customMetrics: false,
        seizures: false,
        visits: false,
        visitQuestions: false,
        surgeries: false,
        immunizations: false,
        familyHistory: false,
        cycle: false,
        mood: true,
      },
    };
    expect(render()).toContain('data-testid="report-leaf-MOOD-export"');
  });

  it("hides nothing when the presence read failed", () => {
    presence.isError = true;
    presence.data = undefined;
    expect(render()).toContain(
      'data-testid="report-group-row-activity-export"',
    );
  });
});
