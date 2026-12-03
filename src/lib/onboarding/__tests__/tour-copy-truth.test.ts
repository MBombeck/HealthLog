import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import en from "../../../../messages/en.json";

/**
 * The first tour stop tells a new user how to change their tiles. The copy
 * once promised a long-press that no tile implemented. These checks tie the
 * sentence to the code that has to back it.
 */
const TILES_DIR = join(process.cwd(), "src/components/dashboard/tiles");
const HEADER = join(
  process.cwd(),
  "src/components/dashboard/dashboard-header.tsx",
);

const body = en.onboarding.tour.steps.dashboardOverview.body;

function tileSources(): string {
  return readdirSync(TILES_DIR)
    .filter((f) => f.endsWith(".tsx"))
    .map((f) => readFileSync(join(TILES_DIR, f), "utf8"))
    .join("\n");
}

describe("dashboardOverview tour copy", () => {
  it("reads the tile sources it checks", () => {
    expect(tileSources().length).toBeGreaterThan(0);
  });

  it("mentions a long-press only if a dashboard tile handles one", () => {
    const mentionsLongPress = /long[\s-]?press/i.test(body);
    const tilesHandleLongPress =
      /long[\s-]?press|onContextMenu|useLongPress/i.test(tileSources());
    if (mentionsLongPress) expect(tilesHandleLongPress).toBe(true);
  });

  it("mentions the wrench only if the header renders it", () => {
    if (/wrench/i.test(body)) {
      const header = readFileSync(HEADER, "utf8");
      expect(header).toContain("<Wrench");
      expect(header).toContain("/settings/layout/dashboard");
    }
  });
});
