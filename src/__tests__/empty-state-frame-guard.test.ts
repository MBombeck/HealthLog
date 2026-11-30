/**
 * An empty state inside a card is the bare row (`EmptyState variant="plain"`,
 * UI standards §6 and §20).
 *
 * The default variant draws a card of its own. Placed inside a settings card
 * or a tile it became a box in a box: the empty list of shared records, of
 * tokens, of backups, each a framed row with its own border inside the card
 * that already framed it, beside cards whose empty row stood bare. Four
 * forms of "nothing here" on neighbouring pages.
 *
 * What is read, with the TypeScript parser: every `EmptyState` that has a
 * framing element (`Card`, `CardContent`, `SettingsCard`,
 * `InsightSectionCard`, `TrendTile`, `ListGroup`) among its JSX ancestors in
 * the same file. Each must say `variant="plain"`. A component that renders
 * its empty state for a card another file draws is not seen; that stays a
 * review question.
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
const FRAMES = new Set([
  "Card",
  "CardContent",
  "SettingsCard",
  "InsightSectionCard",
  "TrendTile",
  "ListGroup",
]);

function tagOf(node: ts.Node, sf: ts.SourceFile): string | null {
  if (ts.isJsxSelfClosingElement(node)) return node.tagName.getText(sf);
  if (ts.isJsxElement(node)) return node.openingElement.tagName.getText(sf);
  return null;
}

function scan(rel: string, text: string): { framed: string[]; seen: number } {
  const sf = ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, true);
  const framed: string[] = [];
  let seen = 0;
  const visit = (node: ts.Node, inFrame: boolean) => {
    const tag = tagOf(node, sf);
    if (tag === "EmptyState") {
      seen++;
      const attrs = ts.isJsxElement(node)
        ? node.openingElement.attributes
        : (node as ts.JsxSelfClosingElement).attributes;
      const plain = attrs.properties.some(
        (p) =>
          ts.isJsxAttribute(p) &&
          p.name.getText(sf) === "variant" &&
          p.initializer?.getText(sf) === '"plain"',
      );
      if (inFrame && !plain) {
        const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line;
        framed.push(`${rel}:${line + 1}`);
      }
    }
    const next = inFrame || (tag !== null && FRAMES.has(tag));
    ts.forEachChild(node, (child) => visit(child, next));
  };
  visit(sf, false);
  return { framed, seen };
}

describe("an empty state inside a card is the bare row", () => {
  it("sees the shapes it guards (the scanner is not blind)", () => {
    const boxed = `<SettingsCard><div>{x ? null : <EmptyState title="a" />}</div></SettingsCard>`;
    expect(scan("a.tsx", boxed).framed).toHaveLength(1);
    const bare = `<CardContent><EmptyState variant="plain" title="a" /></CardContent>`;
    expect(scan("b.tsx", bare).framed).toEqual([]);
    const page = `<div><EmptyState title="a" /></div>`;
    expect(scan("c.tsx", page).framed).toEqual([]);
  });

  it("holds across every component and page", () => {
    let seen = 0;
    const framed: string[] = [];
    for (const rel of walkSourceFiles(SRC, {
      floor: 1000,
      extensions: [".tsx"],
    })) {
      if (rel.includes("__tests__/") || rel.startsWith("generated/")) continue;
      const text = readSourceText(join(SRC, rel));
      if (!text.includes("<EmptyState")) continue;
      const r = scan(rel, text);
      seen += r.seen;
      framed.push(...r.framed);
    }
    requireFloor("EmptyState call sites", Array.from({ length: seen }), 80);
    expect(
      framed,
      'Inside a card, pass variant="plain": the card is the frame.',
    ).toEqual([]);
  });
});
