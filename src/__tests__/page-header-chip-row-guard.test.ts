/**
 * A page header carries the title, the wrench and the primary action, and
 * nothing hangs under it before the content: no row of link chips, no lone
 * link, no meta line.
 *
 * Documents, Vaccinations, the profile and Labs each grew such a row (the
 * report schedule, the care calendar, the emergency card, the report
 * documents), and every one pushed the page's own content down for a way
 * out of the page. The rule since 01.12.: a setting or a feed is a row in
 * the page's wrench sheet, a secondary destination or a meta line sits at
 * the foot of the page (`PageFoot`), content stays where it is.
 *
 * Wherever `<PageHeader` is rendered, the first element after it is not a
 * link or a button, whether it is rendered plainly or behind a `cond ? (` /
 * `cond && (`. The `ContextLinks` chip row component itself is gone; Check-ups,
 * its last mount, reads its links into the wrench page (`useContextLinks`).
 */
import { describe, expect, it } from "vitest";

import { readSourceFolder } from "./helpers/source-files";

const SOURCES = [
  ...readSourceFolder("src/app", {
    floor: 120,
    include: (rel) => !rel.includes("__tests__"),
    extensions: [".tsx"],
  }).map(([rel, text]) => [`src/app/${rel}`, text] as const),
  ...readSourceFolder("src/components", {
    floor: 500,
    include: (rel) => !rel.includes("__tests__"),
    extensions: [".tsx"],
  }).map(([rel, text]) => [`src/components/${rel}`, text] as const),
];

/** What may not stand right under a page header. */
const FORBIDDEN_AFTER_HEADER = new Set(["Link", "a", "Button"]);

/** The index just past the `<PageHeader …/>` (or `</PageHeader>`) at `start`. */
function endOfElement(text: string, start: number): number {
  let depth = 0;
  let quote: string | null = null;
  for (let i = start + 1; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) {
      if (ch === quote) quote = null;
      continue;
    }
    if (depth === 0 && (ch === '"' || ch === "'")) {
      quote = ch;
      continue;
    }
    if (ch === "{") depth += 1;
    else if (ch === "}") depth -= 1;
    else if (depth === 0 && ch === "/" && text[i + 1] === ">") return i + 2;
    else if (depth === 0 && ch === ">") {
      const close = text.indexOf("</PageHeader>", i);
      return close === -1 ? -1 : close + "</PageHeader>".length;
    }
  }
  return -1;
}

/**
 * The tag of the first element after a header: comments and the opener of
 * a conditional (`{cond ? (`, `{cond && (`) skipped. Null when the next
 * thing is not an element (the parent closes, a bare expression).
 */
function firstTagAfter(text: string, from: number): string | null {
  let rest = text.slice(from);
  for (;;) {
    const before = rest;
    rest = rest.replace(/^\s+/, "");
    rest = rest.replace(/^\{\/\*[\s\S]*?\*\/\}/, "");
    rest = rest.replace(/^\{[^{}<]*?(?:\?|&&)\s*\(/, "");
    if (rest === before) break;
  }
  const match = /^<([A-Za-z][\w.]*)/.exec(rest);
  return match ? match[1] : null;
}

const HEADERS = SOURCES.flatMap(([file, text]) => {
  const found: Array<{ file: string; line: number; next: string | null }> = [];
  let index = text.indexOf("<PageHeader");
  while (index !== -1) {
    // `<PageHeaderFoo` is another component.
    if (!/[\w]/.test(text[index + "<PageHeader".length] ?? "")) {
      const end = endOfElement(text, index);
      found.push({
        file,
        line: text.slice(0, index).split("\n").length,
        next: end === -1 ? "<unparsed>" : firstTagAfter(text, end),
      });
    }
    index = text.indexOf("<PageHeader", index + 1);
  }
  return found;
});

describe("page headers carry no chip row", () => {
  it("finds the page headers it guards", () => {
    // An empty match set would pass every check below.
    expect(HEADERS.length).toBeGreaterThanOrEqual(30);
    expect(HEADERS.filter((h) => h.next === "<unparsed>")).toEqual([]);
  });

  it("puts no link, button or chip row right under a page header", () => {
    const offenders = HEADERS.filter(
      (h) => h.next !== null && FORBIDDEN_AFTER_HEADER.has(h.next),
    ).map((h) => `${h.file}:${h.line} → <${h.next}>`);
    expect(
      offenders,
      "A setting or feed goes into the wrench sheet, a secondary link or meta line into <PageFoot> at the bottom",
    ).toEqual([]);
  });

  it("draws the head's wrench from one block and keeps view switches out", () => {
    // The Insights strip carries a wrench of its own among its pills.
    const OWN_WRENCH = new Set([
      "components/ui/page-customize.tsx",
      "components/insights/insights-tab-strip.tsx",
      "components/admin/measurement-maintenance-card.tsx",
    ]);
    const wrenches = SOURCES.filter(([, text]) => /<Wrench\b/.test(text)).map(
      ([file]) => file.replace(/^src\//, ""),
    );
    expect(wrenches.length).toBeGreaterThan(0);
    expect(wrenches.filter((file) => !OWN_WRENCH.has(file))).toEqual([]);

    // A view switch is a row of the wrench sheet or of the page's settings.
    const switches = SOURCES.flatMap(([file, text]) =>
      [...text.matchAll(/<PageHeader\b/g)]
        .filter((m) =>
          /<(Segmented|ModuleViewToggle)\b|ViewToggle\b/.test(
            text.slice(m.index, endOfElement(text, m.index)),
          ),
        )
        .map(() => file),
    );
    expect(switches).toEqual([]);
  });
});
