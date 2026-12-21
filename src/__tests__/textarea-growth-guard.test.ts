/**
 * Free text grows with what a person writes; no field scrolls inside itself.
 *
 * `<Textarea>` grows by default (`src/components/ui/textarea.tsx`). The class
 * of bug is a call site that brings the inner scroll box back: a height
 * ceiling (`max-h-*`, which capped a visit note at thirteen lines, #2043), a
 * manual `resize-*` that fights the measured height, or a `grow={false}` with
 * no reason beside it. The layout itself is proven in a real browser by
 * `src/components/ui/__tests__/textarea-growth.browser.test.tsx`.
 *
 * A field that grows pushes whatever follows it down, so a sheet that holds
 * one keeps Save in its sticky footer (`footer` or `footerSlot`), never at the
 * end of the body. The matcher sees a `<Textarea>` written directly inside the
 * sheet; a form component passed as children carries its own `footerSlot`.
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

  it("writes no raw <textarea> outside the primitive", () => {
    // The coach composer measures its own capped height: a composer stays a
    // few lines tall above the conversation.
    const allowed = [
      "components/ui/textarea.tsx",
      "components/insights/coach-panel/coach-input.tsx",
    ];
    const files = readSourceFolder("src", {
      floor: 500,
      extensions: [".tsx"],
      include: (rel) => !/(^|\/)(__tests__|generated)\//.test(rel),
    });
    const raw = [...files]
      .filter(([, source]) => /<textarea\b/.test(source))
      .map(([file]) => file);
    expect(raw.sort()).toEqual(allowed.sort());
  });

  it("keeps Save in the footer of every sheet that holds a textarea", () => {
    const files = readSourceFolder("src", {
      floor: 100,
      extensions: [".tsx"],
      include: (rel) => !/(^|\/)(__tests__|generated)\//.test(rel),
    });
    const sheets: { file: string; props: string; body: string }[] = [];
    for (const [file, source] of files) {
      for (const match of source.matchAll(/^( *)<ResponsiveSheet\b.*$/gm)) {
        const indent = match[1];
        const rest = source.slice(match.index);
        const close = rest.indexOf(`\n${indent}</ResponsiveSheet>`);
        const propsEnd = /[^/]>\s*$/.test(match[0])
          ? match[0].length
          : rest.search(new RegExp(`\\n${indent}>\\n`));
        expect(propsEnd, file).toBeGreaterThan(0);
        expect(close, file).toBeGreaterThan(propsEnd);
        sheets.push({
          file,
          props: rest.slice(0, propsEnd),
          body: rest.slice(propsEnd, close),
        });
      }
    }
    const withTextarea = sheets.filter(({ body }) => /<Textarea\b/.test(body));
    expect(withTextarea.length).toBeGreaterThan(5);
    const offenders = withTextarea
      .filter(({ props }) => !/\b(footer|footerSlot)=/.test(props))
      .map(({ file }) => file);
    expect(offenders).toEqual([]);
  });
});
