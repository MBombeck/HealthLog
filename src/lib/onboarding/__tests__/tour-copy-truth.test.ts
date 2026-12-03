import { describe, expect, it } from "vitest";

import en from "../../../../messages/en.json";
import { readSource, readSourceFolder } from "@/__tests__/helpers/source-files";

/**
 * The first tour stop tells a new user how to change their tiles. The copy
 * once promised a long-press that no tile implemented. These checks tie the
 * sentence to the code that has to back it.
 */
const body = en.onboarding.tour.steps.dashboardOverview.body;

function tileSources(): string {
  return readSourceFolder("src/components/dashboard/tiles", {
    floor: 3,
    extensions: [".tsx"],
  })
    .map(([, text]) => text)
    .join("\n");
}

describe("dashboardOverview tour copy", () => {
  it("mentions a long-press only if a dashboard tile handles one", () => {
    const mentionsLongPress = /long[\s-]?press/i.test(body);
    const tilesHandleLongPress =
      /long[\s-]?press|onContextMenu|useLongPress/i.test(tileSources());
    if (mentionsLongPress) expect(tilesHandleLongPress).toBe(true);
  });

  it("mentions the wrench only if the header renders it", () => {
    if (/wrench/i.test(body)) {
      // Throws if either anchor is gone from the header.
      readSource("src/components/dashboard/dashboard-header.tsx", [
        "<Wrench",
        "/settings/layout/dashboard",
      ]);
    }
  });
});
