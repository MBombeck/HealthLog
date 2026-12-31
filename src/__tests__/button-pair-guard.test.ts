/**
 * Two buttons side by side are a pair, and a pair comes from `ActionPair`
 * (`ui/action-pair.tsx`, UI standards §20).
 *
 * The medication card drew take and skip by hand (filled left, framed right,
 * each with an icon, unequal widths) while the detail page showed the same
 * two actions through `ActionPair`; the checkup card had three framed
 * buttons; the medication wizard put a text button at the far left. Each
 * hand-laid row is a different look for the same decision.
 *
 * What is read, with the TypeScript parser: every JSX element whose direct
 * children (through a condition or a `&&`) include a filled `Button` beside
 * a framed, ghost, neutral or secondary one, icon buttons not counted. Such
 * an element must be `ActionPair` itself, a footer that lays out through it
 * (`DialogFooter`, `SheetFooter`, `AlertDialogFooter`), or a settings card's
 * action row (`SettingsCardActions`, a toolbar of independent actions, not a
 * decision). A stack (`space-y-*`, `flex-col`) is not a row and not a pair.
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
const LAID_OUT = new Set([
  "ActionPair",
  "DialogFooter",
  "SheetFooter",
  "AlertDialogFooter",
  "SettingsCardActions",
  // An `ActionPair` in the footer of the sheet around a form.
  "SheetActions",
]);
const SECONDARY = /^(outline|ghost|neutral|secondary)$/;

function tagOf(node: ts.Node, sf: ts.SourceFile): string | null {
  if (ts.isJsxSelfClosingElement(node)) return node.tagName.getText(sf);
  if (ts.isJsxElement(node)) return node.openingElement.tagName.getText(sf);
  return null;
}

function attr(
  node: ts.JsxElement | ts.JsxSelfClosingElement,
  name: string,
  sf: ts.SourceFile,
): string | null {
  const attrs = ts.isJsxElement(node)
    ? node.openingElement.attributes
    : node.attributes;
  for (const p of attrs.properties) {
    if (ts.isJsxAttribute(p) && p.name.getText(sf) === name) {
      return p.initializer
        ? p.initializer.getText(sf).replace(/["{}]/g, "")
        : "";
    }
  }
  return null;
}

/** The look of a labelled `Button`, or null for an icon button or no button. */
function buttonLook(node: ts.Node, sf: ts.SourceFile): string | null {
  let x: ts.Node | undefined = node;
  const unwrap = () => {
    while (x && (ts.isParenthesizedExpression(x) || ts.isJsxExpression(x))) {
      x = (x as ts.ParenthesizedExpression | ts.JsxExpression).expression;
    }
  };
  unwrap();
  if (x && ts.isBinaryExpression(x)) x = x.right;
  if (x && ts.isConditionalExpression(x)) x = x.whenTrue;
  unwrap();
  if (!x || tagOf(x, sf) !== "Button") return null;
  const el = x as ts.JsxElement | ts.JsxSelfClosingElement;
  if ((attr(el, "size", sf) ?? "").startsWith("icon")) return null;
  return attr(el, "variant", sf) ?? "default";
}

function scanPairs(rel: string, text: string): string[] {
  const sf = ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, true);
  const found: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isJsxElement(node)) {
      const tag = tagOf(node, sf) ?? "";
      const cls = attr(node, "className", sf) ?? "";
      const stacked = /\bspace-y-|\bflex-col\b/.test(cls);
      if (!LAID_OUT.has(tag) && !stacked) {
        const looks = node.children
          .map((c) => buttonLook(c, sf))
          .filter((l): l is string => l !== null);
        if (looks.includes("default") && looks.some((l) => SECONDARY.test(l))) {
          const line =
            sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
          found.push(`${rel}:${line} <${tag}>`);
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return found;
}

describe("a pair of buttons comes from ActionPair", () => {
  it("sees the shapes it guards (the scanner is not blind)", () => {
    const raw = `<div className="flex gap-2"><Button>Take</Button><Button variant="outline">Skip</Button></div>`;
    expect(scanPairs("a.tsx", raw)).toHaveLength(1);
    const cond = `<div className="flex">{a ? <Button>Go</Button> : null}{b && <Button variant="ghost">Back</Button>}</div>`;
    expect(scanPairs("b.tsx", cond)).toHaveLength(1);
    const pair = `<ActionPair><Button variant="outline">Skip</Button><Button>Take</Button></ActionPair>`;
    expect(scanPairs("c.tsx", pair)).toEqual([]);
    const icons = `<div className="flex"><Button size="icon">x</Button><Button size="icon" variant="outline">y</Button></div>`;
    expect(scanPairs("d.tsx", icons)).toEqual([]);
    const stack = `<div className="space-y-2"><Button>Stop</Button><Button variant="outline">Rescue</Button></div>`;
    expect(scanPairs("e.tsx", stack)).toEqual([]);
  });

  it("holds across every component and page", () => {
    const files = requireFloor(
      "tsx files",
      walkSourceFiles(SRC, { floor: 1200, extensions: [".tsx"] }).filter(
        (rel) => !rel.includes("__tests__/") && !rel.startsWith("generated/"),
      ),
      1000,
    );
    const offenders = files.flatMap((rel) => {
      const text = readSourceText(join(SRC, rel));
      return text.includes("<Button") ? scanPairs(rel, text) : [];
    });
    expect(
      offenders,
      "Lay two buttons out with ActionPair (secondary first, primary last); pass a framed secondary as `outline`, the pair draws it grey.",
    ).toEqual([]);
  });
});
