/**
 * The row of a settings card has one shape (`ui/setting-row.tsx`), and the
 * shapes it replaces only get fewer.
 *
 * Two hand-made forms stand where `SettingRow` and `SwitchRow` belong, and
 * each drifted on its own: a card header with a subtitle that restates the
 * title, and a `flex min-h-11 items-center justify-between` line built by
 * hand for a name and its control (the rows of one page measured 24, 25, 44,
 * 48 and 49 px). They are swept page by page; until the last one is gone
 * this is a ratchet, not a ban. Per file, each count may only go down. A new
 * one fails the run; a file that drops one must lower its number in the
 * baseline (or lose its entry at zero), so the room it freed cannot be spent
 * again.
 *
 * What is counted, per `.tsx` file under `src/` outside tests:
 *
 * - `headerDescriptions`: a `<SettingsCardHeader>` given a `description`.
 *   A header says what the card is; a consequence the card does not show
 *   belongs on the row it concerns or once under the card.
 * - `handBuiltRows`: under `components/settings/` and `components/admin/`,
 *   a class string holding `flex`, `min-h-11`, `items-center` and
 *   `justify-between` together.
 *
 * The third form, a bare `Switch` laid out by its call site, is already
 * counted per file by the lint rule `healthlog/switch-row`
 * (`eslint.config.mjs`), so it is not counted a second time here.
 *
 * Not matched (stated, not hidden): a header rendered through a wrapper
 * under another name, a `description` handed over inside a spread, and a
 * hand-built row that spells its height another way.
 */
import { join } from "node:path";

import ts from "typescript";
import { describe, expect, it } from "vitest";

import baseline from "./setting-row-baseline.json";
import { readSourceText, walkSourceFiles } from "./helpers/source-files";

const SRC = join(process.cwd(), "src");
type Counts = {
  headerDescriptions: number;
  handBuiltRows: number;
};
type Kind = keyof Counts;
const KINDS: Kind[] = ["headerDescriptions", "handBuiltRows"];

function tagOf(node: ts.Node, sf: ts.SourceFile): string | null {
  if (ts.isJsxSelfClosingElement(node)) return node.tagName.getText(sf);
  if (ts.isJsxElement(node)) return node.openingElement.tagName.getText(sf);
  return null;
}

function attributesOf(node: ts.Node): ts.JsxAttributes {
  return ts.isJsxElement(node)
    ? node.openingElement.attributes
    : (node as ts.JsxSelfClosingElement).attributes;
}

const ROW_TOKENS = ["flex", "min-h-11", "items-center", "justify-between"];

function count(rel: string, text: string): Counts {
  const out: Counts = { headerDescriptions: 0, handBuiltRows: 0 };
  const sf = ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, true);
  const inRowScope =
    rel.startsWith("components/settings/") ||
    rel.startsWith("components/admin/");
  const visit = (node: ts.Node) => {
    const tag = tagOf(node, sf);
    if (
      tag === "SettingsCardHeader" &&
      attributesOf(node).properties.some(
        (p) => ts.isJsxAttribute(p) && p.name.getText(sf) === "description",
      )
    ) {
      out.headerDescriptions += 1;
    }
    if (
      inRowScope &&
      (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node))
    ) {
      const classes = new Set(node.text.split(/\s+/));
      if (ROW_TOKENS.every((t) => classes.has(t))) out.handBuiltRows += 1;
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
}

describe("settings rows: the hand-made shapes only get fewer (ratchet)", () => {
  const files = walkSourceFiles(SRC, { floor: 1000, extensions: [".tsx"] })
    .filter(
      (p) =>
        !p.includes("__tests__/") &&
        !p.endsWith(".test.tsx") &&
        !p.startsWith("generated/"),
    )
    .map((path) => ({
      path,
      counts: count(path, readSourceText(join(SRC, path))),
    }));

  it("the counter sees the shapes it claims to", () => {
    const probe = (source: string, path = "components/settings/probe.tsx") =>
      count(path, source);
    expect(
      probe('<SettingsCardHeader icon={Bell} title="x" description={t("d")} />')
        .headerDescriptions,
    ).toBe(1);
    expect(
      probe('<SettingsCardHeader icon={Bell} title="x" />').headerDescriptions,
    ).toBe(0);

    const row =
      '<div className="flex min-h-11 items-center justify-between gap-3" />';
    expect(probe(row).handBuiltRows).toBe(1);
    expect(
      probe('<div className={cn("flex justify-between", "min-h-11")} />')
        .handBuiltRows,
    ).toBe(0);
    expect(
      probe(
        "<div className={cn(`flex items-center justify-between\n min-h-11`)} />",
      ).handBuiltRows,
    ).toBe(1);
    expect(probe(row, "components/labs/probe.tsx").handBuiltRows).toBe(0);
  });

  for (const kind of KINDS) {
    it(`${kind}: no file has more than its baseline, and none has fewer`, () => {
      const allowed = baseline[kind] as Record<string, number>;
      const found = Object.fromEntries(
        files
          .filter(({ counts }) => counts[kind] > 0)
          .map(({ path, counts }) => [path, counts[kind]]),
      );
      const total = Object.values(found).reduce((a, b) => a + b, 0);
      // A sweep that finds nothing is a broken counter, not a clean tree.
      // Drop this floor with the last entry of the baseline.
      if (Object.keys(allowed).length > 0) expect(total).toBeGreaterThan(0);

      const grown = Object.entries(found)
        .filter(([path, n]) => n > (allowed[path] ?? 0))
        .map(([path, n]) => `${path}: ${n}, allowed ${allowed[path] ?? 0}`);
      expect(
        grown,
        `${kind} went up. Use SettingRow / SwitchRow in SettingRows ` +
          `(ui/setting-row.tsx); the baseline is never raised.`,
      ).toEqual([]);

      const shrunk = Object.entries(allowed)
        .filter(([path, n]) => (found[path] ?? 0) < n)
        .map(([path, n]) => `${path}: ${n} -> ${found[path] ?? 0}`);
      expect(
        shrunk,
        `${kind} went down: write the new numbers into ` +
          `src/__tests__/setting-row-baseline.json (remove an entry at 0).`,
      ).toEqual([]);
    });
  }
});
