/**
 * The reminders switch of the wizard's last step. An edit never sends it, so
 * the switch only stands where it decides something.
 */
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { I18nProvider } from "@/lib/i18n/context";

import { Step8Summary } from "../steps/step8-summary";
import { emptyWizardPayload } from "../wizard-payload";

function render(mode: "create" | "edit") {
  return renderToStaticMarkup(
    <I18nProvider initialLocale="en">
      <QueryClientProvider client={new QueryClient()}>
        <Step8Summary
          payload={{ ...emptyWizardPayload(), mode: "recurring" }}
          applyPartial={() => {}}
          mode={mode}
          submitError={null}
          onEditSchedule={() => {}}
          onRemoveSchedule={() => {}}
          onAddSchedule={() => {}}
        />
      </QueryClientProvider>
    </I18nProvider>,
  );
}

describe("<Step8Summary> reminders switch", () => {
  it("is offered while creating, and not on an edit that never sends it", () => {
    expect(render("create")).toContain("wizard-reminders-toggle");
    expect(render("edit")).not.toContain("wizard-reminders-toggle");
  });
});
