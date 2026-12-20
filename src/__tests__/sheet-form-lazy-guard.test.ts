/**
 * The entry forms a page opens in a sheet load with the sheet, not with the
 * page: `src/components/dashboard/quick-entry-forms.lazy.tsx` wraps each one
 * in `next/dynamic`, and every caller imports it from there. A caller that
 * imports a form module directly puts the form, its pickers and its schema
 * back on the first load of its page, which is how the measurement list and
 * the start page drifted to the edge of their bundle budget.
 *
 * Type imports are free and stay allowed. Tests are not walked.
 */
import { describe, expect, it } from "vitest";

import { readSourceFolder } from "./helpers/source-files";

const LAZY = "src/components/dashboard/quick-entry-forms.lazy.tsx";

/** The form modules the lazy module wraps, read from its own imports. */
function wrappedForms(source: string): string[] {
  return [...source.matchAll(/import\("(@\/components\/[^"]+)"\)/g)].map(
    (m) => m[1],
  );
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

  it("imports no wrapped form statically", () => {
    const forms = wrappedForms(lazy ?? "");
    const offenders: string[] = [];
    for (const [file, source] of files) {
      if (file.endsWith(LAZY.slice(4))) continue;
      for (const form of forms) {
        const name = form.split("/").pop() ?? "";
        const pattern = new RegExp(
          String.raw`^import\s+(?!type\b)[^;]*?from\s+"(${form.replace(/[/.-]/g, "\\$&")}|\.{1,2}/(?:[\w-]+/)*${name})";`,
          "gm",
        );
        if (pattern.test(source)) offenders.push(`${file} -> ${form}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});
