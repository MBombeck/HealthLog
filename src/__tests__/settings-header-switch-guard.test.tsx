/**
 * A settings card's header switch stands at the top right beside the title,
 * alone (UI standards §11; `settings/_card-header.tsx`).
 *
 * At 390 px the status slot wrapped under a long title on some cards and
 * stayed beside a short one on others, and the word next to the switch was
 * each card's own: "Off", "Active", "Without values" on four cards, nothing
 * on the rest. The header row no longer wraps, and a switch in the status
 * slot carries no word: its state is its own, its name is its `aria-label`.
 *
 * What is read, with the TypeScript parser: the `status` of every
 * `SettingsCardHeader`. When it holds a `Switch`, it holds nothing else that
 * renders text (no other element, no text, no `t(…)` child).
 */
import { join } from "node:path";

import { renderToStaticMarkup } from "react-dom/server";
import { Bell } from "lucide-react";
import ts from "typescript";
import { describe, expect, it } from "vitest";

import { SettingsCardHeader } from "@/components/settings/_card-header";

import {
  readSourceText,
  requireFloor,
  walkSourceFiles,
} from "./helpers/source-files";

const SRC = join(process.cwd(), "src");

function tagOf(node: ts.Node, sf: ts.SourceFile): string | null {
  if (ts.isJsxSelfClosingElement(node)) return node.tagName.getText(sf);
  if (ts.isJsxElement(node)) return node.openingElement.tagName.getText(sf);
  return null;
}

/** What a status slot renders beside its switch: tags and text, by name. */
function besideSwitch(expr: ts.Node, sf: ts.SourceFile): string[] | null {
  let hasSwitch = false;
  const other: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isJsxAttributes(node)) return; // props are not rendered content
    const tag = tagOf(node, sf);
    if (tag === "Switch") {
      hasSwitch = true;
      return;
    }
    if (tag) other.push(`<${tag}>`);
    if (ts.isJsxText(node) && node.getText(sf).trim()) {
      other.push(`"${node.getText(sf).trim()}"`);
    }
    if (
      ts.isJsxExpression(node) &&
      node.parent &&
      (ts.isJsxElement(node.parent) || ts.isJsxFragment(node.parent)) &&
      node.expression &&
      !ts.isJsxElement(node.expression) &&
      !ts.isJsxSelfClosingElement(node.expression) &&
      !ts.isConditionalExpression(node.expression) &&
      !ts.isBinaryExpression(node.expression)
    ) {
      other.push(`{${node.expression.getText(sf)}}`);
    }
    ts.forEachChild(node, visit);
  };
  visit(expr);
  return hasSwitch ? other : null;
}

function scan(rel: string, text: string): string[] {
  const sf = ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, true);
  const found: string[] = [];
  const visit = (node: ts.Node) => {
    if (tagOf(node, sf) === "SettingsCardHeader") {
      const attrs = ts.isJsxElement(node)
        ? node.openingElement.attributes
        : (node as ts.JsxSelfClosingElement).attributes;
      for (const p of attrs.properties) {
        if (
          ts.isJsxAttribute(p) &&
          p.name.getText(sf) === "status" &&
          p.initializer
        ) {
          const other = besideSwitch(p.initializer, sf);
          if (other && other.length > 0) {
            const line = sf.getLineAndCharacterOfPosition(p.getStart(sf)).line;
            found.push(`${rel}:${line + 1} ${other.join(" ")}`);
          }
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return found;
}

describe("a settings header switch stands alone at the top right", () => {
  it("sees the shapes it guards (the scanner is not blind)", () => {
    const worded = `<SettingsCardHeader status={<label><Switch aria-label="x" /><span>{on ? t("a") : t("b")}</span></label>} />`;
    expect(scan("a.tsx", worded)).toHaveLength(1);
    const bare = `<SettingsCardHeader status={<Switch aria-label={t("x")} checked={on} />} />`;
    expect(scan("b.tsx", bare)).toEqual([]);
    const chip = `<SettingsCardHeader status={<StatusChip tone="active" />} />`;
    expect(scan("c.tsx", chip)).toEqual([]);
  });

  it("holds across every settings and admin card", () => {
    const files = requireFloor(
      "files with a settings card header",
      walkSourceFiles(SRC, { floor: 1000, extensions: [".tsx"] }).filter(
        (rel) =>
          !rel.includes("__tests__/") &&
          !rel.startsWith("generated/") &&
          readSourceText(join(SRC, rel)).includes("<SettingsCardHeader"),
      ),
      40,
    );
    const offenders = files.flatMap((rel) =>
      scan(rel, readSourceText(join(SRC, rel))),
    );
    expect(
      offenders,
      "Pass the Switch alone as the header's status; its aria-label names it, no word beside it.",
    ).toEqual([]);
  });

  it("keeps the status beside the title: the header row does not wrap", () => {
    const html = renderToStaticMarkup(
      <SettingsCardHeader
        icon={Bell}
        title="A long card title that wraps on a phone"
        status={<span data-slot="probe" />}
      />,
    );
    const row = html.match(/<div class="([^"]*)"><div class="[^"]*"><h2/);
    expect(row, "the title row").not.toBeNull();
    expect(row![1]).toContain("justify-between");
    expect(row![1].split(/\s+/)).not.toContain("flex-wrap");
  });
});
