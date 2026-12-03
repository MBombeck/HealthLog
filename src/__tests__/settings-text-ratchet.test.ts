import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import baseline from "./baselines/settings-helper-text.json";
import {
  readSourceText,
  stripComments,
  walkSourceFiles,
} from "./helpers/source-files";

/**
 * Helper text on the Settings and Admin surfaces only goes down, and a
 * section links to the docs once.
 *
 * A grey line under every title, switch and field makes each card read as if
 * it stood alone. The rule (UI standards §17): a text stays on the surface
 * only when a person cannot act correctly without it, which means a
 * consequence that is not obvious (deletion, cost, privacy, something that
 * cannot be undone) or a required format. Everything else is removed, sits
 * behind the card's (i) (`info`), or lives on the docs site, which each
 * section links to exactly once from its header (`DocsLink`, targets in
 * `src/components/settings/section-docs.ts`).
 *
 * What is counted, per source file under `components/settings` and
 * `components/admin`:
 *
 *   - a `description=` prop (a card header, a switch row, a sheet);
 *   - a `hint=`, `helper=` or `helperText=` prop on a field;
 *   - an inline `<Hint>`;
 *   - a muted paragraph (`<p … text-muted-foreground …>`), read by a
 *     screen reader only or not at all excepted.
 *
 * The number per file is frozen in `baselines/settings-helper-text.json`. A
 * file may not rise above its number, and a file that is not listed has a
 * budget of 0. When a file gets quieter the lower number has to be written
 * back (`RATCHET_WRITE=1 pnpm vitest run
 * src/__tests__/settings-text-ratchet.test.ts`), so the room that was won
 * cannot be spent again unnoticed. Raising a number is a reviewed change
 * that names the consequence or the format the new line states.
 *
 * The matcher is shaped like grep and says so: it counts spellings, not
 * rendered sentences, and a helper text built some other way (a string map
 * resolved in a child, say) is not seen. `e2e/text-budget.spec.ts` counts
 * what a phone renders and covers that side.
 */
const SRC = join(__dirname, "..");
const BASELINE_PATH = join(__dirname, "baselines/settings-helper-text.json");
const SURFACES = ["components/settings/", "components/admin/"] as const;

const PATTERNS: readonly RegExp[] = [
  /\sdescription=[{"]/g,
  /\s(?:hint|helper|helperText)=[{"]/g,
  /<Hint[\s>]/g,
  /<p\b(?=[^>]*\btext-muted-foreground\b)(?![^>]*\bsr-only\b)[^>]*>/g,
];

export function countHelperText(source: string): number {
  const code = stripComments(source, "probe.tsx");
  return PATTERNS.reduce(
    (sum, pattern) => sum + (code.match(pattern)?.length ?? 0),
    0,
  );
}

/** Links to the docs site a component file writes itself. */
export function countDocsLinks(source: string): number {
  const code = stripComments(source, "probe.tsx");
  return (
    code.match(
      /https:\/\/docs\.healthlog\.dev|\$\{DOCS_GUIDES_BASE\}|<DocsLink[\s>]/g,
    )?.length ?? 0
  );
}

/**
 * Files that write more than one docs link, each with the reason. A new
 * entry needs one; the header link is the default for everything else.
 */
const DOCS_LINK_EXCEPTIONS: Record<string, { links: number; reason: string }> =
  {
    "components/settings/integrations/setup-guide-link.tsx": {
      links: 2,
      reason:
        "defines the guides base and builds the one connect-<provider> link each integration sheet shows",
    },
  };

const files = walkSourceFiles(SRC, { floor: 2500 })
  .filter(
    (path) =>
      path.endsWith(".tsx") &&
      !path.includes("__tests__/") &&
      !path.endsWith(".test.tsx"),
  )
  .map((path) => ({ path, source: readSourceText(join(SRC, path)) }));

const surfaceFiles = files.filter(({ path }) =>
  SURFACES.some((surface) => path.startsWith(surface)),
);

describe("settings and admin helper text (ratchet)", () => {
  it("the matcher counts the spellings it claims to", () => {
    expect(countHelperText('<Header title="a" description={t("x")} />')).toBe(
      1,
    );
    expect(countHelperText('<SwitchRow description="x" />')).toBe(1);
    expect(countHelperText('<FieldGroup hint={t("x")} />')).toBe(1);
    expect(countHelperText('<Hint reason="safety">x</Hint>')).toBe(1);
    expect(
      countHelperText('<p className="text-muted-foreground text-xs">x</p>'),
    ).toBe(1);
    expect(
      countHelperText(
        '<p\n  id="a"\n  className="text-muted-foreground text-xs"\n>x</p>',
      ),
    ).toBe(1);
    // Not helper text: the (i), a title, a screen-reader line, a comment.
    expect(countHelperText('<Header title="a" info={t("x")} />')).toBe(0);
    expect(
      countHelperText('<p className="text-muted-foreground sr-only">x</p>'),
    ).toBe(0);
    expect(countHelperText('<p className="text-sm">x</p>')).toBe(0);
    expect(countHelperText('// description={t("x")}\n<Header />')).toBe(0);
  });

  it("no settings or admin file carries more helper text than its baseline", () => {
    // A sweep that finds nothing is a broken matcher, not a quiet tree.
    expect(surfaceFiles.length).toBeGreaterThan(150);
    const counts: Record<string, number> = {};
    for (const { path, source } of surfaceFiles) {
      const count = countHelperText(source);
      if (count > 0) counts[path] = count;
    }
    const total = Object.values(counts).reduce((a, b) => a + b, 0);
    expect(total).toBeGreaterThan(50);

    if (process.env.RATCHET_WRITE === "1") {
      const entries = Object.fromEntries(
        Object.entries(counts).sort(([a], [b]) => a.localeCompare(b)),
      );
      writeFileSync(
        BASELINE_PATH,
        `${JSON.stringify({ $comment: baseline.$comment, total, entries }, null, 2)}\n`,
      );
      return;
    }

    const allowed: Record<string, number> = baseline.entries;
    const grown = Object.entries(counts)
      .filter(([path, count]) => count > (allowed[path] ?? 0))
      .map(
        ([path, count]) => `${path}: ${count}, baseline ${allowed[path] ?? 0}`,
      );
    expect(
      grown,
      "Helper text was added to a settings or admin surface. Keep a line only " +
        "for a consequence that is not obvious or a required format; put an " +
        "explanation behind the card's `info` or leave it to the docs page " +
        "the section links to (UI standards §17).",
    ).toEqual([]);

    const shrunk = Object.entries(allowed)
      .filter(([path, count]) => (counts[path] ?? 0) < count)
      .map(
        ([path, count]) => `${path}: ${counts[path] ?? 0}, baseline ${count}`,
      );
    expect(
      shrunk,
      "A file got quieter than its baseline. Write the lower numbers back: " +
        "RATCHET_WRITE=1 pnpm vitest run src/__tests__/settings-text-ratchet.test.ts",
    ).toEqual([]);
    expect(total).toBe(baseline.total);
  });
});

describe("one docs link per section", () => {
  it("the matcher reads every form a file writes a docs link in", () => {
    expect(
      countDocsLinks('<a href="https://docs.healthlog.dev/guides/x/">'),
    ).toBe(1);
    expect(countDocsLinks("const a = `${DOCS_GUIDES_BASE}/x/`;")).toBe(1);
    expect(countDocsLinks("<DocsLink href={x} />")).toBe(1);
    expect(
      countDocsLinks("// https://docs.healthlog.dev/x\nconst a = 1;"),
    ).toBe(0);
  });

  it("no component writes more than one docs link", () => {
    const linking = files
      .map(({ path, source }) => ({ path, links: countDocsLinks(source) }))
      .filter(({ links }) => links > 0);
    // The shells, the integration guide link and the few cards with a
    // target of their own: an empty sweep means the matcher broke.
    expect(linking.length).toBeGreaterThanOrEqual(5);
    const clusters = linking
      .filter(
        ({ path, links }) => links > (DOCS_LINK_EXCEPTIONS[path]?.links ?? 1),
      )
      .map(({ path, links }) => `${path}: ${links}`);
    expect(
      clusters,
      "A section links to the docs once. Point the section's entry in " +
        "src/components/settings/section-docs.ts at the page instead of adding a second link.",
    ).toEqual([]);
  });

  it("carries no stale exception", () => {
    const byPath = new Map(files.map(({ path, source }) => [path, source]));
    for (const [path, { links }] of Object.entries(DOCS_LINK_EXCEPTIONS)) {
      const source = byPath.get(path);
      expect(source, `${path} no longer exists`).toBeDefined();
      expect(countDocsLinks(source!), path).toBe(links);
    }
  });

  it("only the two shells mount the section link", () => {
    const mounts = files
      .filter(({ source }) => /<DocsLink[\s>]/.test(stripComments(source)))
      .map(({ path }) => path)
      .sort();
    expect(mounts).toEqual([
      "components/admin/admin-shell.tsx",
      "components/settings/settings-shell.tsx",
    ]);
  });
});
