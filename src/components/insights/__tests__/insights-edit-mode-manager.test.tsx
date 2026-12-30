import React from "react";
import { describe, it, expect, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { I18nProvider } from "@/lib/i18n/context";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { InsightsEditMode } from "../insights-edit-mode";
import {
  DEFAULT_INSIGHTS_LAYOUT,
  type InsightsSectionId,
} from "@/lib/insights-layout";

function render(node: React.ReactNode) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return renderToStaticMarkup(
    <QueryClientProvider client={queryClient}>
      <I18nProvider initialLocale="en">{node}</I18nProvider>
    </QueryClientProvider>,
  );
}

describe("<InsightsEditMode> — the overview arrangement card", () => {
  const noneGated: ReadonlySet<InsightsSectionId> = new Set();

  function renderEditMode(): string {
    return render(
      <InsightsEditMode
        layout={DEFAULT_INSIGHTS_LAYOUT}
        gatedOffSectionIds={noneGated}
      />,
    );
  }

  it("renders no per-detail-page manager and no link to the page it is on", () => {
    // Pill sorting + visibility live in the card beside this one.
    const html = renderEditMode();
    expect(html).not.toContain('data-slot="insights-edit-tiles-disclosure"');
    expect(html).not.toContain('data-slot="insights-edit-tile-row"');
    expect(html).not.toContain('data-slot="insights-edit-manage-link"');
  });

  it("renders the section rows with a switch each, no eye", () => {
    const html = renderEditMode();
    const rows = html.match(/data-slot="insights-edit-section-row"/g) ?? [];
    const switches =
      html.match(/data-slot="insights-edit-section-switch"/g) ?? [];
    expect(rows.length).toBe(DEFAULT_INSIGHTS_LAYOUT.sections.length);
    expect(switches.length).toBe(rows.length);
    expect(html).not.toContain("aria-pressed");
  });

  it("puts one action row last: Reset, and no Save before a change", () => {
    const html = renderEditMode();
    expect(html).toContain('id="insights-overview-arrange-title"');
    const row = html.indexOf('data-slot="settings-card-actions"');
    expect(row).toBeGreaterThan(
      html.lastIndexOf('data-slot="insights-edit-section-row"'),
    );
    expect(html.slice(row)).toContain('data-slot="insights-edit-reset"');
    expect(html).not.toContain('data-slot="insights-edit-done"');
  });
});
