/**
 * The entry forms a page opens in a sheet load with the sheet, not with the
 * page: `src/components/dashboard/quick-entry-forms.lazy.tsx` wraps each one
 * in `next/dynamic`, and every caller imports it from there. A caller that
 * imports a form module directly puts the form, its pickers and its schema
 * back on the first load of its page, which is how the measurement list and
 * the start page drifted to the edge of their bundle budget.
 *
 * The same holds for the sheets a page loads through its own `next/dynamic`
 * (`ON_DEMAND`). Type imports are free and stay allowed. Tests are not
 * walked.
 */
import { describe, expect, it } from "vitest";

import { readSourceFolder } from "./helpers/source-files";

const LAZY = "src/components/dashboard/quick-entry-forms.lazy.tsx";

/**
 * Sheets and dialogs a page opens on demand through its own `next/dynamic`,
 * with the modules that may still import them statically because they are
 * themselves only reached on demand.
 */
const ON_DEMAND: Record<string, readonly string[]> = {
  "@/components/measurements/list/delete-matching-dialog": [],
  "@/components/care/care-customize-sheet": [],
  "@/components/measurement-reminders/checkups/reminder-form-sheet": [],
  "@/components/documents/document-share-sheet": [],
  "@/components/illness/log-day-sheet": [],
  "@/components/illness/new-episode-sheet": [],
  "@/components/insights/nutrients/meal-sheet": [],
  "@/components/insights/nutrients/nutrient-target-sheet": [],
  "@/components/labs/lab-form": [],
  "@/components/labs/ocr-review-dialog": [],
  "@/components/medications/wizard/medication-wizard-dialog": [],
  "@/components/medications/take-all-due-dialog": [],
  "@/components/medications/medication-categories-sheet": [],
  // The visit form's practitioner field opens it from inside its own sheet.
  "@/components/practitioners/practitioner-sheet": [
    "components/encounters/practitioner-combobox.tsx",
  ],
  "@/components/timeline/life-event-sheet": [],
  "@/components/timeline/range-sheet": [],
  "@/components/timeline/readiness-sheet": [],
  "@/components/vaccinations/vaccination-sheet": [],
  "@/components/vaccinations/booster-mint-prompt": [],
  // The dose form opens it from inside the dose sheet, itself on demand.
  "@/components/vaccinations/custom-vaccine-sheet": [
    "components/vaccinations/vaccination-form.tsx",
  ],
};

/** The form modules the lazy module wraps, read from its own imports. */
function wrappedForms(source: string): string[] {
  return [...source.matchAll(/import\("(@\/components\/[^"]+)"\)/g)].map(
    (m) => m[1],
  );
}

/** A value import (not `import type`) and its specifier. */
const STATIC_IMPORT = /^import\s+(?!type\b)[^;]*?from\s+"([^"]+)";/gm;

/** The specifier as an `@/` path, so relative and alias imports compare. */
function resolveSpecifier(file: string, specifier: string): string {
  if (!specifier.startsWith(".")) return specifier;
  const parts = file.split("/").slice(0, -1);
  for (const segment of specifier.split("/")) {
    if (segment === "..") parts.pop();
    else if (segment !== ".") parts.push(segment);
  }
  return `@/${parts.join("/")}`;
}

describe("sheet forms load on demand", () => {
  const files = readSourceFolder("src", {
    floor: 1000,
    extensions: [".ts", ".tsx"],
    include: (rel) => !/(^|\/)(__tests__|generated)\//.test(rel),
  });
  const lazy = [...files].find(([file]) => file.endsWith(LAZY.slice(4)))?.[1];

  it("reads the forms the lazy module wraps", () => {
    expect(lazy).toBeDefined();
    expect(wrappedForms(lazy ?? "").length).toBeGreaterThanOrEqual(6);
  });

  it("imports no wrapped form or on-demand sheet statically", () => {
    const forms = new Set(wrappedForms(lazy ?? ""));
    const offenders: string[] = [];
    for (const [file, source] of files) {
      if (file.endsWith(LAZY.slice(4))) continue;
      for (const m of source.matchAll(STATIC_IMPORT)) {
        const target = resolveSpecifier(file, m[1]);
        const allowed = ON_DEMAND[target];
        if (forms.has(target) || (allowed && !allowed.includes(file))) {
          offenders.push(`${file} -> ${target}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });
});
