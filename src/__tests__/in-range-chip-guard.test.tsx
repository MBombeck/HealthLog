/**
 * A range chip shows a deviation, never the normal case (decision of
 * 28.11.: "Im Bereich" only when a value is outside).
 *
 * The lab list carried "In range" on every one of its rows and the target
 * card on each metric page "Normal", "Optimal" or "On target", so the one
 * row that did leave its range had to be found among chips that said
 * nothing. Two primitives draw a range verdict: `ReferenceRangeBadge` (labs)
 * and `TargetStatusPill` (targets). Both render nothing for a reading inside
 * its range, and no other file may word a verdict chip itself.
 */
import { join } from "node:path";

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { ReferenceRangeBadge } from "@/components/labs/reference-range-badge";
import { TargetStatusPill } from "@/components/targets/target-status-pill";
import { I18nProvider } from "@/lib/i18n/context";

import {
  readSourceText,
  requireFloor,
  walkSourceFiles,
} from "./helpers/source-files";

function render(node: React.ReactNode) {
  return renderToStaticMarkup(
    <I18nProvider initialLocale="en">{node}</I18nProvider>,
  );
}

describe("a range chip only for a deviation", () => {
  it("the lab badge says nothing inside the range, and the way out", () => {
    expect(render(<ReferenceRangeBadge status="in-range" />)).toBe("");
    expect(render(<ReferenceRangeBadge status="in-range" compact />)).toBe("");
    expect(render(<ReferenceRangeBadge status="above" />)).toContain("Above");
    expect(render(<ReferenceRangeBadge status="below" />)).toContain("Below");
  });

  it("the target pill says nothing inside the band, and the way out", () => {
    const at = (category: string) =>
      render(
        <TargetStatusPill
          classification={{ category, color: "" }}
          range={{ min: 1, max: 2 }}
          unit="kg"
          source="WHO"
        />,
      );
    for (const inBand of ["Normal", "Optimal", "On target", "Good"]) {
      expect(at(inBand), inBand).toBe("");
    }
    expect(at("Overweight")).toContain('data-slot="target-status-pill"');
    expect(at("Hypertension Grade 3")).toContain('data-status="out"');
  });

  it("no other file words an in-range chip", () => {
    const SRC = join(process.cwd(), "src");
    // The filter rail names the state as a filter choice, not as a chip.
    const allowed = new Set([
      "components/labs/reference-range-badge.tsx",
      "components/labs/lab-filter-rail.tsx",
      "components/targets/target-status-pill.tsx",
    ]);
    const files = requireFloor(
      "component files",
      walkSourceFiles(SRC, { floor: 1000, extensions: [".tsx"] }).filter(
        (rel) => !rel.includes("__tests__/") && !rel.startsWith("generated/"),
      ),
      1000,
    );
    const offenders = files.filter((rel) => {
      if (allowed.has(rel)) return false;
      const text = readSourceText(join(SRC, rel));
      return (
        /["'`]labs\.range\.inRange["'`]/.test(text) ||
        /\btranslateStatus\(|\bstatusGroupForCategory\(/.test(text)
      );
    });
    expect(
      offenders,
      "Draw a range verdict through ReferenceRangeBadge or TargetStatusPill; both stay silent inside the range.",
    ).toEqual([]);
  });
});
