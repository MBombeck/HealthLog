/**
 * v1.42 — adding from an Insights page is the header plus, one component.
 *
 * The mood page carried two text links under its heading ("Log a mood entry",
 * "Take a mental-wellbeing check-in") where every other Insights page offers
 * a plus in the header, and the workouts page drew its plus by hand. The mood
 * page goes through `SubPageAddButton`; the workouts page is a domain page now
 * and adds through `PageAddButton`. This sweep keeps it that way: no page under
 * `src/app/insights` draws its own plus glyph, and the mood page carries no
 * text link into a capture surface.
 *
 * The matchers assert a non-zero population, so a move that leaves the sweep
 * reading nothing fails instead of passing quietly.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { readSource } from "@/__tests__/helpers/source-files";
import { CAPTURE_KIND_FOR_PATH } from "@/components/layout/capture-kinds";

const ROOT = process.cwd();
const INSIGHTS = join(ROOT, "src/app/insights");

function pages(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (name === "__tests__") return [];
    if (statSync(full).isDirectory()) return pages(full);
    return /^page(-client)?\.tsx$/.test(name) ? [full] : [];
  });
}

describe("Insights add actions", () => {
  const files = pages(INSIGHTS);

  it("sweeps the Insights pages", () => {
    expect(files.length).toBeGreaterThan(40);
  });

  it("no page draws its own plus; the header plus is the shared component", () => {
    const own = files.filter((file) =>
      /import\s*\{[^}]*\bPlus\b[^}]*\}\s*from\s*"lucide-react"/.test(
        readFileSync(file, "utf8"),
      ),
    );
    expect(own.map((file) => relative(ROOT, file))).toEqual([]);
  });

  it("the mood page adds through SubPageAddButton", () => {
    const source = readFileSync(join(INSIGHTS, "mood/page-client.tsx"), "utf8");
    expect(source).toContain("<SubPageAddButton");
    expect(source).toContain("headerAction=");
  });

  it("the workouts page, a domain page, adds through PageAddButton", () => {
    // Domain page template: the filled add on a wide screen, the tab bar's
    // plus on a phone (`captureKindForPath`), beside the one wrench.
    const source = readFileSync(
      join(INSIGHTS, "workouts/page-client.tsx"),
      "utf8",
    );
    expect(source).toContain("<PageAddButton");
    expect(source).toContain("<PageCustomizeButton");
    expect(source).not.toContain("<SubPageAddButton");
  });

  it("the mood page has no text links into logging or the check-in", () => {
    const source = readSource(
      "src/app/insights/mood/page-client.tsx",
      "<SubPageAddButton",
    );
    expect(source).not.toMatch(/<Link\s+href="\/mood"\s+data-slot/);
    expect(source).not.toContain('href="/mental-wellbeing"');
    expect(source).not.toContain("insights.mood.mentalWellbeingLink");
  });
});

/**
 * One add per phone screen. The header button is hidden on a phone where the
 * tab bar's plus opens the page's own form (`CAPTURE_KIND_FOR_PATH`) or offers
 * the same entry in its chooser, and nowhere else, so no page loses its only
 * way in. A new `PageAddButton` has to be sorted into one of the lists.
 */
describe("the header add on a phone", () => {
  const DIRECT: Record<string, string> = {
    "/insights/workouts": "src/app/insights/workouts/page-client.tsx",
    "/measurements": "src/app/measurements/page.tsx",
    "/mood": "src/app/mood/page-client.tsx",
  };
  const IN_CHOOSER = [
    "src/components/dashboard/dashboard-header.tsx",
    // Not a page of one domain; the chooser offers its life event.
    "src/components/timeline/timeline-view.tsx",
  ];
  const KEPT: Record<string, string> = {
    "src/app/medications/page-client.tsx": "a choice: intake or medication",
    "src/app/labs/page.tsx": "a choice: scan or by hand",
    "src/components/cycle/cycle-view.tsx": "no capture form",
    "src/components/illness/illness-view.tsx": "no capture form for an episode",
    "src/components/imaging/imaging-view.tsx": "no capture form",
    "src/components/labs/lab-biomarker-detail.tsx": "adds to one marker",
    "src/components/custom-metrics/custom-metric-detail.tsx":
      "adds to one metric",
    "src/components/practitioners/practitioner-list.tsx": "no capture form",
    "src/components/settings/api-new-token-button.tsx": "settings",
    "src/components/settings/integrations/integrations-add-button.tsx":
      "settings",
  };

  function usersOf(dir: string, use: RegExp): string[] {
    return readdirSync(dir).flatMap((name) => {
      const full = join(dir, name);
      if (name === "__tests__" || name === "generated") return [];
      if (statSync(full).isDirectory()) return usersOf(full, use);
      return name.endsWith(".tsx") && use.test(readFileSync(full, "utf8"))
        ? [relative(ROOT, full)]
        : [];
    });
  }

  const hidden = [...Object.values(DIRECT), ...IN_CHOOSER];

  it("knows the file of every page the plus serves directly", () => {
    expect(Object.keys(DIRECT).sort()).toEqual(
      Object.keys(CAPTURE_KIND_FOR_PATH).sort(),
    );
  });

  it("hides the header button on exactly those pages", () => {
    expect(
      usersOf(join(ROOT, "src"), /onPhone="hide"|addButton\("hide"\)/).sort(),
    ).toEqual([...hidden].sort());
  });

  it("every other header button stays, for a written reason", () => {
    const users = usersOf(join(ROOT, "src"), /<PageAddButton[\s>]/);
    expect(users.sort()).toEqual([...hidden, ...Object.keys(KEPT)].sort());
  });
});
