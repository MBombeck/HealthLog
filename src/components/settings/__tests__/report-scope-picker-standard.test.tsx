/**
 * "Apply standard" stores the whole template, whatever the presence answer
 * says today. A section empty now (no lab result yet) fills later, and a
 * saved report or share link built from the template must carry it then;
 * the picker filters only what it shows.
 */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactNode } from "react";

import { I18nProvider } from "@/lib/i18n/context";
import { standardTemplateFor } from "@/lib/report-selection/template";
import type { ReportLeafId } from "@/lib/report-selection/catalogue";

const clicks = new Map<string, () => void>();

vi.mock("@/components/ui/button", () => ({
  Button: ({
    children,
    onClick,
    ...rest
  }: {
    children?: ReactNode;
    onClick?: () => void;
    "data-testid"?: string;
  }) => {
    if (rest["data-testid"] && onClick)
      clicks.set(rest["data-testid"], onClick);
    return <button type="button">{children}</button>;
  },
}));

const noRecords = {
  labs: false,
  imaging: false,
  medications: false,
  allergies: false,
  illness: false,
  seizures: false,
  visits: false,
  visitQuestions: false,
  surgeries: false,
  immunizations: false,
  familyHistory: false,
  cycle: false,
  mood: false,
};

vi.mock("@/lib/queries/use-insights-presence", () => ({
  useInsightsPresence: () => ({
    data: {
      metrics: { WEIGHT: { count: 3 } },
      hasMood: false,
      hasWorkouts: false,
      records: noRecords,
    },
    isPending: false,
    isError: false,
  }),
}));

import { ReportScopePicker } from "../report-selection/report-scope-picker";

describe("ReportScopePicker apply standard", () => {
  it("stores the whole template although most sections are empty today", () => {
    let stored: Set<ReportLeafId> | null = null;
    renderToStaticMarkup(
      <I18nProvider initialLocale="en">
        <ReportScopePicker
          surface="export"
          selected={new Set()}
          onChange={(next) => {
            stored = next;
          }}
        />
      </I18nProvider>,
    );
    clicks.get("report-apply-standard-export")?.();
    expect(stored).not.toBeNull();
    expect([...(stored as unknown as Set<ReportLeafId>)].sort()).toEqual(
      [...standardTemplateFor()].sort(),
    );
  });
});
