import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

const css = readFileSync(join(process.cwd(), "src/app/globals.css"), "utf8");

// `:has()` on the root with a descendant to style can make every DOM change
// restyle the whole page: one such rule doubled the time to draw a page of
// charts on a phone. The two rules of the conversation panel are measured and
// cost next to nothing. A new state belongs on an attribute of the root.
it("adds no page-wide :has() rule to globals.css", () => {
  const rules = css.match(/^\s*(?::root|html|body):has\(.*$/gm) ?? [];
  expect(rules).toHaveLength(2);
  for (const rule of rules) expect(rule).toContain("coach-conversations-panel");
});

it("hides the Coach button while a chart offers its day action", () => {
  expect(css).toMatch(
    /:root\[data-chart-day-open\] \[data-slot="coach-fab"\] \{\s*opacity: 0;/,
  );
});
