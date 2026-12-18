/**
 * A cached cell that names its inputs (`inputsKeyPart`) survives a
 * measurement write of other types. Every such name is a claim about a read
 * path, so this guard checks the claims where they are made, not a list:
 *
 *  - Every caller of `inputsKeyPart(` is frozen. The derived batch route
 *    names what `cell-inputs.ts` returns, which is checked through the
 *    metric's arm in `dispatch.ts`; every other caller passes a literal
 *    list and is checked from its own file.
 *  - From an entry, the guard follows every value import into the
 *    computation layer (`src/lib/insights/`) and into any module that reads
 *    the database, transitively.
 *  - On that path, every module that reads the database may name only the
 *    declared types: as a string literal, as `MeasurementType.X`, or as an
 *    imported constant whose value lists types. A type-generic engine (the
 *    type baselines) may name none.
 *  - A dispatcher arm's own text counts too: the types it names must be
 *    declared by one of its metrics, and a `METRIC: "TYPE"` pair by that
 *    metric.
 *
 * A new input anywhere on a path fails here until the claim says so.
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

import {
  readSourceFolder,
  readSourceText,
  stripComments,
} from "./helpers/source-files";

const SRC = path.resolve(__dirname, "..");
const LAYER = path.join(SRC, "lib", "insights") + path.sep;
const DISPATCH = path.join(SRC, "lib/insights/derived/dispatch.ts");
const BATCH_ROUTE = "app/api/insights/derived/batch/route.ts";
const TYPES = new Set(Object.values(MeasurementType) as string[]);
const SENTINEL = "__THE_ASKED_TYPE__";

const parsed = new Map<string, ts.SourceFile>();
function parse(file: string): ts.SourceFile {
  let source = parsed.get(file);
  if (!source) {
    source = ts.createSourceFile(
      file,
      readSourceText(file),
      ts.ScriptTarget.Latest,
      true,
    );
    parsed.set(file, source);
  }
  return source;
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

/** Value imports only, by local name: a type import reads nothing. */
function valueImports(
  file: string,
): Map<string, { from: string; name: string }> {
  const byName = new Map<string, { from: string; name: string }>();
  for (const st of parse(file).statements) {
    if (!ts.isImportDeclaration(st) && !ts.isExportDeclaration(st)) continue;
    if (!st.moduleSpecifier || !ts.isStringLiteral(st.moduleSpecifier))
      continue;
    const from = resolve(file, st.moduleSpecifier.text);
    if (!from) continue;
    if (ts.isExportDeclaration(st)) {
      if (!st.isTypeOnly) byName.set(`*export:${from}`, { from, name: "*" });
      continue;
    }
    const clause = st.importClause;
    if (!clause || clause.isTypeOnly) continue;
    if (clause.name) byName.set(clause.name.text, { from, name: "default" });
    const bindings = clause.namedBindings;
    if (bindings && ts.isNamespaceImport(bindings)) {
      byName.set(bindings.name.text, { from, name: "*" });
    } else if (bindings) {
      for (const el of bindings.elements) {
        if (el.isTypeOnly) continue;
        byName.set(el.name.text, {
          from,
          name: (el.propertyName ?? el.name).text,
        });
      }
    }
  }
  return byName;
}

/** A module that reads the database itself, rather than describing types. */
function readsTheDatabase(file: string): boolean {
  return /from "@\/lib\/(db|rollups\/[^"]+)"|\bprisma\.\w+\.|\$queryRaw/.test(
    stripComments(readSourceText(file)),
  );
}

/** The measurement types a stretch of code names, literally or by enum. */
function typesIn(text: string): Set<string> {
  const found = new Set<string>();
  for (const m of text.matchAll(
    /"([A-Z][A-Z0-9_]+)"|MeasurementType\.([A-Z][A-Z0-9_]+)/g,
  )) {
    const type = m[1] ?? m[2];
    if (TYPES.has(type)) found.add(type);
  }
  return found;
}

/** The types an exported constant's value lists, by name. */
function exportedConstantTypes(file: string): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  const source = parse(file);
  for (const st of source.statements) {
    if (
      !ts.isVariableStatement(st) ||
      !st.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
    ) {
      continue;
    }
    for (const decl of st.declarationList.declarations) {
      if (ts.isIdentifier(decl.name) && decl.initializer) {
        const types = typesIn(decl.initializer.getText(source));
        if (types.size > 0) out.set(decl.name.text, types);
      }
    }
  }
  return out;
}

/**
 * The types a generic reader outside the computation layer filters its
 * query on: the value of a `type`/`types` property, or the list under its
 * `in`. Such a module names types for other reasons too (which ones sum,
 * which one is the pulse), and those are not reads.
 */
function queriedTypes(file: string): Set<string> {
  const source = parse(file);
  const found = new Set<string>();
  const collect = (node: ts.Node): void => {
    for (const t of typesIn(node.getText(source))) found.add(t);
  };
  const walk = (node: ts.Node): void => {
    if (
      ts.isPropertyAssignment(node) &&
      (ts.isIdentifier(node.name) || ts.isStringLiteral(node.name)) &&
      ["type", "types", "in"].includes(node.name.text)
    ) {
      collect(node.initializer);
    }
    ts.forEachChild(node, walk);
  };
  walk(source);
  return found;
}

/**
 * Every type a reading module names. In the computation layer, any type it
 * names at all, its own or from an imported list; in a generic reader
 * outside it, the types it filters a query on.
 */
function namedTypes(file: string): Set<string> {
  if (!file.startsWith(LAYER)) return queriedTypes(file);
  const types = typesIn(stripComments(readSourceText(file)));
  for (const { from, name } of valueImports(file).values()) {
    for (const t of exportedConstantTypes(from).get(name) ?? []) types.add(t);
  }
  return types;
}

/** Every module on the path: the computation layer and database readers. */
function reach(entries: Iterable<string>): Set<string> {
  const seen = new Set<string>();
  const follow = (file: string) =>
    file.startsWith(LAYER) || readsTheDatabase(file);
  const queue = [...entries];
  while (queue.length > 0) {
    const file = queue.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    for (const { from } of valueImports(file).values()) {
      if (!seen.has(from) && follow(from)) queue.push(from);
    }
  }
  return seen;
}

/** What a path names beyond its claim, as `file: TYPE` lines. */
function undeclared(entries: Iterable<string>, declared: Iterable<string>) {
  const allowed = new Set(declared);
  const out: string[] = [];
  for (const file of reach(entries)) {
    if (!readsTheDatabase(file)) continue;
    for (const type of namedTypes(file)) {
      if (!allowed.has(type)) out.push(`${path.relative(SRC, file)}: ${type}`);
    }
  }
  return out;
}

interface Arm {
  labels: string[];
  text: string;
  /** `METRIC: "TYPE"` pairs in the arm, the metric's own pinned type. */
  pinned: Array<[string, string]>;
  modules: Set<string>;
}

/** Each metric's arm in the dispatcher. */
function dispatchArms(): Map<string, Arm> {
  const source = parse(DISPATCH);
  const imports = valueImports(DISPATCH);
  const arms = new Map<string, Arm>();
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
        const arm: Arm = {
          labels,
          text: stripComments(
            clause.statements.map((s) => s.getText(source)).join("\n"),
          ),
          pinned: [],
          modules: new Set(),
        };
        const walk = (n: ts.Node): void => {
          // Any imported name the arm uses: called, passed or spread.
          if (ts.isIdentifier(n)) {
            const imported = imports.get(n.text);
            if (imported) arm.modules.add(imported.from);
          }
          if (
            ts.isPropertyAssignment(n) &&
            ts.isIdentifier(n.name) &&
            ts.isStringLiteral(n.initializer) &&
            TYPES.has(n.initializer.text)
          ) {
            arm.pinned.push([n.name.text, n.initializer.text]);
          }
          ts.forEachChild(n, walk);
        };
        clause.statements.forEach(walk);
        for (const label of labels) arms.set(label, arm);
        labels = [];
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return arms;
}

const ARMS = dispatchArms();
const LISTED = DERIVED_METRIC_IDS.filter(
  (metric) => derivedCellInputs(metric, SENTINEL) !== null,
);
const declaredFor = (metric: string) =>
  (derivedCellInputs(metric as DerivedMetricId, SENTINEL) ?? []).filter(
    (type) => type !== SENTINEL,
  );

/** Every caller of `inputsKeyPart(`, with the literal types it names. */
const CLAIMS = readSourceFolder("src", {
  floor: 3000,
  include: (rel) =>
    !rel.startsWith("generated/") &&
    !rel.includes("__tests__") &&
    !/\.test\.tsx?$/.test(rel) &&
    rel !== "lib/cache/closed-block.ts",
})
  .filter(([, text]) => /\binputsKeyPart\(/.test(stripComments(text)))
  .map(([rel, text]) => {
    const literal = /\binputsKeyPart\(\s*\[([^\]]*)\]\s*\)/.exec(
      stripComments(text),
    );
    return {
      rel,
      types: literal ? [...typesIn(literal[1])] : null,
    };
  });

describe("cells that name their inputs", () => {
  it("knows every place that names a cell's inputs", () => {
    // The batch route names what `cell-inputs.ts` returns (the arms below);
    // every other place names a literal list and is checked from its file.
    expect(CLAIMS.map((c) => c.rel).sort()).toEqual(
      [BATCH_ROUTE, "lib/daily/last-night.ts"].sort(),
    );
    for (const claim of CLAIMS) {
      if (claim.rel === BATCH_ROUTE) continue;
      expect(claim.types, claim.rel).not.toBeNull();
      expect(claim.types!.length, claim.rel).toBeGreaterThan(0);
    }
  });

  for (const claim of CLAIMS.filter((c) => c.rel !== BATCH_ROUTE)) {
    it(`${claim.rel} reads no type its cell does not name`, () => {
      expect(undeclared([path.join(SRC, claim.rel)], claim.types!)).toEqual([]);
    });
  }

  it("finds an arm and a database-reading path for every listed metric", () => {
    expect(ARMS.size).toBeGreaterThan(10);
    expect(LISTED.length).toBeGreaterThan(5);
    for (const metric of LISTED) {
      const arm = ARMS.get(metric);
      expect(arm, metric).toBeDefined();
      expect([...reach(arm!.modules)].some(readsTheDatabase), metric).toBe(
        true,
      );
    }
  });

  for (const metric of LISTED) {
    it(`${metric} reads no type its cell does not name`, () => {
      const arm = ARMS.get(metric)!;
      const declared = declaredFor(metric);
      // The arm's own text: what any of its metrics declares, and a pinned
      // pair only what that metric declares. A type-generic arm names the
      // type an unasked read falls back to; such a cell names no inputs.
      const generic = (derivedCellInputs(metric, SENTINEL) ?? []).includes(
        SENTINEL,
      );
      if (generic) {
        expect(derivedCellInputs(metric, null), metric).toBeNull();
      } else {
        const armAllowed = new Set(arm.labels.flatMap(declaredFor));
        expect(
          [...typesIn(arm.text)].filter((t) => !armAllowed.has(t)),
          `${metric}: dispatch.ts arm`,
        ).toEqual([]);
      }
      expect(
        arm.pinned.filter(
          ([key, type]) => key === metric && !declared.includes(type),
        ),
        `${metric}: dispatch.ts pinned type`,
      ).toEqual([]);
      // The path: a type-generic engine names none but the asked type.
      expect(undeclared(arm.modules, declared)).toEqual([]);
    });
  }

  it("sees a composite behind an import: the recovery cell reads the readiness blend", () => {
    expect(derivedCellInputs("RECOVERY_SCORE", SENTINEL)).toBeNull();
    expect(
      undeclared(ARMS.get("RECOVERY_SCORE")!.modules, ["RECOVERY_SCORE"]),
    ).toEqual(
      expect.arrayContaining([expect.stringContaining("derived/readiness.ts")]),
    );
  });
});
