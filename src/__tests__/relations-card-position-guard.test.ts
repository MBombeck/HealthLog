/**
 * The discovered relations stand in the same place on every metric page:
 * directly before the assessment. They had drifted to the foot of one page
 * while the others showed them above it.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { scanSourceMatches } from "./helpers/source-files";

/** Mounts the card on a page that has no assessment to stand before. */
const WITHOUT_ASSESSMENT = [
  "components/custom-metrics/custom-metric-detail.tsx",
];

const pages = scanSourceMatches("src", /<MetricRelationsCard\b/g, {
  fileFloor: 1000,
  matchFloor: 5,
  include: (file) => !file.includes("__tests__"),
  stripComments: true,
}).map((match) => match.file);

describe("the place of the relations card", () => {
  it.each([...new Set(pages)])("is before the assessment in %s", (file) => {
    const source = readFileSync(join(process.cwd(), "src", file), "utf8");
    const after = source
      .slice(source.indexOf("<MetricRelationsCard"))
      .replace(/^<MetricRelationsCard[\s\S]*?\/>/, "")
      .replace(/\{\/\*[\s\S]*?\*\/\}/g, "");
    const next = /<([A-Z]\w*)/.exec(after)?.[1];
    if (WITHOUT_ASSESSMENT.includes(file)) {
      expect(source).not.toMatch(/<(?:Slug)?(?:Insight|Metric)StatusCard/);
    } else {
      expect(next).toMatch(/^(?:MetricStatusCard|SlugInsightStatusCard)$/);
    }
  });
});
