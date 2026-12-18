/**
 * A derived cell that names its inputs survives a measurement write of
 * other types (`cell-inputs.ts`). That is only safe while the metric's whole
 * computation reads exactly those types, so this guard does not take the
 * list on trust. It finds each metric's arm in `dispatch.ts`, follows every
 * module of the computation layer (`src/lib/insights/`) that arm calls into,
 * transitively, and holds every module on that path that reads the database
 * to the types the list names. A type-generic engine (the type baselines)
 * may name none. A new input anywhere on the path, an imported composite
 * included, fails here until the list says so.
 */
import { existsSync } from "node:fs";
import path from "node:path";

import ts from "typescript";
import { describe, expect, it } from "vitest";

import { MeasurementType } from "@/generated/prisma/client";
import { derivedCellInputs } from "@/lib/insights/derived/cell-inputs";
import {
  DERIVED_METRIC_IDS,
  type DerivedMetricId,
} from "@/lib/insights/derived/registry";

import { readSourceText, stripComments } from "./helpers/source-files";

const SRC = path.resolve(__dirname, "..");
const LAYER = path.join(SRC, "lib", "insights") + path.sep;
const DISPATCH = path.join(SRC, "lib/insights/derived/dispatch.ts");
const TYPES = Object.values(MeasurementType) as string[];
const SENTINEL = "__THE_ASKED_TYPE__";

function parse(file: string): ts.SourceFile {
  return ts.createSourceFile(
    file,
    readSourceText(file),
    ts.ScriptTarget.Latest,
    true,
  );
}

function resolve(from: string, spec: string): string | null {
  let base: string;
  if (spec.startsWith("@/")) base = path.join(SRC, spec.slice(2));
  else if (spec.startsWith(".")) base = path.resolve(path.dirname(from), spec);
  else return null;
  for (const file of [
    `${base}.ts`,
    `${base}.tsx`,
    path.join(base, "index.ts"),
  ]) {
    if (existsSync(file)) return file;
  }
  return null;
}

/** Value imports only: a type import reads nothing at run time. */
function valueImports(file: string): Map<string, string> {
  const byName = new Map<string, string>();
  for (const st of parse(file).statements) {
    if (!ts.isImportDeclaration(st) && !ts.isExportDeclaration(st)) continue;
    if (!st.moduleSpecifier || !ts.isStringLiteral(st.moduleSpecifier))
      continue;
    const target = resolve(file, st.moduleSpecifier.text);
    if (!target) continue;
    if (ts.isExportDeclaration(st)) {
      if (!st.isTypeOnly) byName.set(`*export:${target}`, target);
      continue;
    }
    const clause = st.importClause;
    if (!clause || clause.isTypeOnly) continue;
    if (clause.name) byName.set(clause.name.text, target);
    const bindings = clause.namedBindings;
    if (bindings && ts.isNamespaceImport(bindings)) {
      byName.set(bindings.name.text, target);
    } else if (bindings) {
      for (const el of bindings.elements) {
        if (!el.isTypeOnly) byName.set(el.name.text, target);
      }
    }
  }
  return byName;
}

/** Each metric's arm in the dispatcher, as the modules its calls come from. */
function dispatchArms(): Map<string, Set<string>> {
  const source = parse(DISPATCH);
  const imports = valueImports(DISPATCH);
  const arms = new Map<string, Set<string>>();
  const visit = (node: ts.Node): void => {
    if (
      ts.isSwitchStatement(node) &&
      node.expression.getText(source) === "args.metric"
    ) {
      let labels: string[] = [];
      for (const clause of node.caseBlock.clauses) {
        if (ts.isCaseClause(clause) && ts.isStringLiteral(clause.expression)) {
          labels.push(clause.expression.text);
        }
        if (clause.statements.length === 0) continue;
        const files = new Set<string>();
        const calls = (n: ts.Node): void => {
          if (ts.isCallExpression(n) && ts.isIdentifier(n.expression)) {
            const file = imports.get(n.expression.text);
            if (file) files.add(file);
          }
          ts.forEachChild(n, calls);
        };
        clause.statements.forEach(calls);
        for (const label of labels) arms.set(label, files);
        labels = [];
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return arms;
}

/** Every module of the computation layer the arm reaches. */
function reach(entry: Set<string>): Set<string> {
  const seen = new Set<string>();
  const queue = [...entry].filter((file) => file.startsWith(LAYER));
  while (queue.length > 0) {
    const file = queue.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    for (const next of new Set(valueImports(file).values())) {
      if (next.startsWith(LAYER) && !seen.has(next)) queue.push(next);
    }
  }
  return seen;
}

/** A module that reads the database itself, rather than describing types. */
function readsTheDatabase(text: string): boolean {
  return /from "@\/lib\/(db|rollups\/[^"]+)"|\bprisma\.\w+\.|\$queryRaw/.test(
    text,
  );
}

const ARMS = dispatchArms();

/** The modules on a metric's path that name a type the list does not. */
function undeclaredReads(
  metric: DerivedMetricId,
  declared: readonly string[],
): string[] {
  const allowed = new Set(declared);
  const out: string[] = [];
  for (const file of reach(ARMS.get(metric) ?? new Set())) {
    const text = stripComments(readSourceText(file));
    if (!readsTheDatabase(text)) continue;
    for (const type of TYPES) {
      if (text.includes(`"${type}"`) && !allowed.has(type)) {
        out.push(`${path.relative(SRC, file)}: ${type}`);
      }
    }
  }
  return out;
}

const LISTED = DERIVED_METRIC_IDS.filter(
  (metric) => derivedCellInputs(metric, SENTINEL) !== null,
);

describe("derived cells that name their inputs", () => {
  it("finds an arm and a database-reading path for every listed metric", () => {
    expect(ARMS.size).toBeGreaterThan(10);
    expect(LISTED.length).toBeGreaterThan(5);
    for (const metric of LISTED) {
      const files = [...reach(ARMS.get(metric) ?? new Set())];
      expect(files.length, metric).toBeGreaterThan(0);
      expect(
        files.some((file) => readsTheDatabase(readSourceText(file))),
        metric,
      ).toBe(true);
    }
  });

  for (const metric of LISTED) {
    it(`${metric} reads no type its cell does not name`, () => {
      // A type-generic engine reads the type it is asked about, so on its
      // path no other type may appear.
      const declared = (derivedCellInputs(metric, SENTINEL) ?? []).filter(
        (type) => type !== SENTINEL,
      );
      expect(undeclaredReads(metric, declared)).toEqual([]);
    });
  }

  it("sees a composite behind an import: the recovery cell reads the readiness blend", () => {
    // The recovery ring lays the readiness components under the score
    // (`wellness-scores.ts` → `readiness.ts`). Declared as its own type alone,
    // the cell would survive an HRV sync; the path shows why it may not.
    expect(derivedCellInputs("RECOVERY_SCORE", SENTINEL)).toBeNull();
    expect(undeclaredReads("RECOVERY_SCORE", ["RECOVERY_SCORE"])).toEqual(
      expect.arrayContaining([expect.stringContaining("derived/readiness.ts")]),
    );
  });
});
