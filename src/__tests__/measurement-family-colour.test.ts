/**
 * A measurement has one colour, and one place assigns it.
 *
 * `measurement-type-colors.ts` maps every measurement type to its family
 * token. The list reads the class string; `HealthChart` reads the token for
 * the types it is given (`seriesColorsFor`). Before this, each page, the
 * trend row and the dashboard tiles passed a colour of their own, and the
 * same reading was cyan on its page, red in the trend row and green in the
 * list.
 *
 * So nothing may hand a chart a series colour again:
 *
 * - `HealthChartProps` has no `colors` prop, and the chart derives them;
 * - no component passes `colors=` or a `color="var(--…)"` prop on a
 *   metric page;
 * - the trend row's and the dashboard tiles' configurations carry no
 *   `colors` field.
 *
 * Limit, stated: it reads text. A chart that does not go through
 * `HealthChart` and picks a colour for a measurement on its own is not
 * seen here; `chart-colour-token-guard.test.ts` covers what it may read.
 */
import { describe, expect, it } from "vitest";

import {
  readSource,
  readSourceText,
  requireFloor,
  stripComments,
  walkSourceFiles,
} from "./helpers/source-files";

/** A watched file, proven to still be the file the rule is about. */
const code = (file: string, anchor: string) =>
  stripComments(readSource(file, anchor), file);

function sweep(root: string, floor: number, pattern: RegExp): string[] {
  return walkSourceFiles(root, { floor })
    .filter((rel) => !rel.includes("__tests__/") && !/\.test\.tsx?$/.test(rel))
    .map((rel) => `${root}/${rel}`)
    .filter((file) => pattern.test(stripComments(readSourceText(file), file)));
}

describe("measurement family colour has one source", () => {
  it("the matchers find what they look for", () => {
    expect(/\bcolors=\{/.test('<HealthChart colors={["x"]} />')).toBe(true);
    expect(/\bcolor="var\(--/.test('color="var(--chart-2)"')).toBe(true);
    expect(/\bcolors:\s*\[/.test('colors: ["var(--chart-1)"],')).toBe(true);
  });

  it("the chart takes no colours and derives them from its types", () => {
    expect(
      code(
        "src/components/charts/health-chart/types.ts",
        "export interface HealthChartProps",
      ),
    ).not.toMatch(/\bcolors\??:/);
    expect(
      code(
        "src/components/charts/health-chart.tsx",
        "export function HealthChart",
      ),
    ).toMatch(/seriesColorsFor\(/);
  });

  it("no component hands a chart its series colours", () => {
    expect(sweep("src/components", 900, /\bcolors=\{/)).toEqual([]);
    expect(sweep("src/app", 300, /\bcolors=\{/)).toEqual([]);
  });

  it("no metric page passes a colour", () => {
    expect(sweep("src/app/insights", 40, /\bcolor="var\(--/)).toEqual([]);
  });

  it("the trend row and the dashboard tiles configure no colours", () => {
    for (const file of [
      "src/lib/insights/trend-chart-select.ts",
      "src/components/dashboard/tiles/chart-tiles.tsx",
    ]) {
      const text = code(file, "types:");
      expect(text, file).not.toMatch(/\bcolors:\s*\[/);
      // The configurations are still here: a file that lost them would
      // pass the line above for the wrong reason.
      requireFloor(
        `${file} chart configurations`,
        text.match(/\btypes:/g) ?? [],
        5,
      );
    }
  });
});
