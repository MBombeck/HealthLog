/**
 * Free text grows with what a person writes; no field scrolls inside itself.
 *
 * `<Textarea>` grows by default (`src/components/ui/textarea.tsx`). The class
 * of bug is a call site that brings the inner scroll box back: a height
 * ceiling (`max-h-*`, which capped a visit note at thirteen lines, #2043), a
 * manual `resize-*` that fights the measured height, or a `grow={false}` with
 * no reason beside it. The layout itself is proven in a real browser by
 * `src/components/ui/__tests__/textarea-growth.browser.test.tsx`.
 */
import { describe, expect, it } from "vitest";

import { readSourceFolder } from "./helpers/source-files";

/** Every `<Textarea …>` call site, from the tag to its closing `/>`. */
function callSites() {
  const sites: { file: string; tag: string }[] = [];
  const files = readSourceFolder("src", {
    floor: 500,
    extensions: [".tsx"],
    include: (rel) => !/(^|\/)(__tests__|generated)\//.test(rel),
  });
  for (const [file, source] of files) {
    for (const match of source.matchAll(/<Textarea\b[\s\S]*?\/>/g)) {
      sites.push({ file, tag: match[0] });
    }
  }
  return sites;
}

describe("textarea growth", () => {
  const sites = callSites();

  it("finds the call sites it is guarding", () => {
    expect(sites.length).toBeGreaterThan(20);
  });

  it("puts no height ceiling or manual resize on a textarea", () => {
    const offenders = sites
      .filter(({ tag }) => /\b(max-h-|resize-(y|x|both)\b)/.test(tag))
      .map(({ file }) => file);
    expect(offenders).toEqual([]);
  });

  it("gives every opt-out of growth a reason in a comment beside it", () => {
    const optOuts = sites.filter(({ tag }) => /grow=\{false\}/.test(tag));
    expect(optOuts.length).toBeGreaterThan(0);
    const unexplained = optOuts
      .filter(
        ({ tag }) =>
          !/\/\/[^\n]*\n\s*grow=\{false\}|grow=\{false\}\s*\/\//.test(tag),
      )
      .map(({ file }) => file);
    expect(unexplained).toEqual([]);
  });
});
