/**
 * A glyph beside a page or card title is ink, never an accent colour
 * (UI standards §4: colour carries meaning, the accent is monochrome).
 *
 * The measurement-spread tip on the metric pages drew its light bulb in the
 * warning orange beside the (i) in the muted ink: a colour that meant
 * nothing, on a header that otherwise holds none. Every `InfoPopover`
 * trigger takes the popover's own tone; no call site paints it.
 */
import { join } from "node:path";

import ts from "typescript";
import { describe, expect, it } from "vitest";

import {
  readSourceText,
  requireFloor,
  walkSourceFiles,
} from "./helpers/source-files";

const SRC = join(process.cwd(), "src");
const ACCENT =
  /\btext-(warning|primary|destructive|success|info|orange|amber|yellow|red|green|blue)\b/;

function scan(rel: string, text: string): { hits: string[]; seen: number } {
  const sf = ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, true);
  const hits: string[] = [];
  let seen = 0;
  const visit = (node: ts.Node) => {
    if (
      (ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node)) &&
      node.tagName.getText(sf) === "InfoPopover"
    ) {
      seen++;
      for (const p of node.attributes.properties) {
        if (
          ts.isJsxAttribute(p) &&
          /^(className|iconClassName)$/.test(p.name.getText(sf)) &&
          p.initializer &&
          ACCENT.test(p.initializer.getText(sf))
        ) {
          const line = sf.getLineAndCharacterOfPosition(p.getStart(sf)).line;
          hits.push(`${rel}:${line + 1}`);
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return { hits, seen };
}

describe("an info glyph is never an accent", () => {
  it("sees the shape it guards (the scanner is not blind)", () => {
    const painted = `<InfoPopover content={m} icon={Lightbulb} className="text-warning hover:text-warning/80" />`;
    expect(scan("a.tsx", painted).hits).toHaveLength(1);
    const plain = `<InfoPopover content={m} iconClassName="size-4" />`;
    expect(scan("b.tsx", plain).hits).toEqual([]);
  });

  it("holds across every component and page", () => {
    let seen = 0;
    const hits: string[] = [];
    for (const rel of walkSourceFiles(SRC, {
      floor: 1000,
      extensions: [".tsx"],
    })) {
      if (rel.includes("__tests__/") || rel.startsWith("generated/")) continue;
      const text = readSourceText(join(SRC, rel));
      if (!text.includes("<InfoPopover")) continue;
      const r = scan(rel, text);
      seen += r.seen;
      hits.push(...r.hits);
    }
    requireFloor("InfoPopover call sites", Array.from({ length: seen }), 12);
    expect(hits, "Leave the glyph in the popover's own ink.").toEqual([]);
  });
});
