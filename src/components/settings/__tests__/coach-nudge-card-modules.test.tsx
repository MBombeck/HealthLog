/**
 * The Coach's reminder about doses belongs to the Medications module: with
 * the module off the pass never sends one, so its switch is not shown.
 */
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { I18nProvider } from "@/lib/i18n/context";
import { queryKeys } from "@/lib/query-keys";

import { CoachNudgeCard } from "../coach-nudge-card";

function render(medications: boolean): string {
  const client = new QueryClient();
  client.setQueryData(queryKeys.authNotificationPrefs(), { coach: {} });
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <I18nProvider initialLocale="en">
        <CoachNudgeCard isAuthenticated={true} medicationsOn={medications} />
      </I18nProvider>
    </QueryClientProvider>,
  );
}

describe("the Coach's reminder groups", () => {
  it("leave doses out while the Medications module is off", () => {
    expect(render(true)).toContain("coach-nudge-group-nudgeMedication");
    const off = render(false);
    expect(off).not.toContain("coach-nudge-group-nudgeMedication");
    expect(off).toContain("coach-nudge-group-nudgeVitals");
    expect(off).toContain("coach-nudge-group-nudgeRoutine");
  });
});
