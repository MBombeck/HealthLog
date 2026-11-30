import { describe, it, expect } from "vitest";
import { dashboardSource } from "@/__tests__/helpers/dashboard-source";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * The setup card on a demo instance.
 *
 * The demo is one shared, read-only account none of whose setup rows can be
 * done there. The shell already leaves out the tour under `DEMO_MODE`; the
 * dashboard does not even ask for the setup state. Pinned here: every render
 * path of the page threads the flag, and the client asks only without it.
 */
const PAGE_PATH = join(process.cwd(), "src/app/page.tsx");

describe("dashboard setup card on a demo instance", () => {
  it("threads DEMO_MODE into every render of the dashboard client", () => {
    const src = readFileSync(PAGE_PATH, "utf8");
    expect(src).toContain('process.env.DEMO_MODE === "true"');
    const renders = src.match(/<DashboardPageClient\b[^>]*>/g) ?? [];
    expect(renders.length).toBeGreaterThan(0);
    for (const render of renders) {
      expect(render).toContain("demoMode={demoMode}");
    }
  });

  it("asks the setup state only outside demo mode", () => {
    const src = dashboardSource();
    expect(src).toContain("useSetupState(!demoMode && Boolean(user))");
  });
});
