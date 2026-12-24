/**
 * Route modules read verb by verb, for the guards that hold the contract to
 * what a handler does.
 *
 * A route file exports one handler per HTTP verb and often shares local
 * helpers between them (`const notFound = () => apiError(…, 404)`, an
 * `async function handle(request)` behind two verbs). A guard that reads the
 * whole file cannot tell which verb sends what, and one that reads only the
 * export misses everything delegated to a helper. So each verb is read as its
 * export plus the closure of the same-file functions it reaches.
 *
 * `nodes` stops at the module's edge. {@link reachedFunctions} goes on through
 * the imports, for a guard that has to see what a helper in `src/lib` does on
 * the route's behalf.
 *
 * Limits, stated: a method called on an object, a dynamic `import()` and a
 * name bound by `import * as` are not followed, and a verb exported through a
 * re-export (`export { x as GET }`) is not seen. The route-coverage guard
 * reads exports with the same shapes, so such a verb would already fail there.
 */
import { existsSync } from "node:fs";
import { dirname, join, relative } from "node:path";

import ts from "typescript";

import { readSourceText, walkSourceFiles } from "./source-files";

export const ROUTE_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;
export type RouteMethod = (typeof ROUTE_METHODS)[number];

export interface RouteVerb {
  /** The contract path: `src/app/api/foo/[id]/route.ts` → `/api/foo/{id}`. */
  path: string;
  method: RouteMethod;
  /** Repository-relative route file. */
  file: string;
  sourceFile: ts.SourceFile;
  /** The handler function whose body runs for this verb, when one is found. */
  handler: ts.FunctionLikeDeclaration | null;
  /** The export plus every same-file function it reaches. */
  nodes: ts.Node[];
  /** Same-file functions by name, for callers that walk statements. */
  locals: ReadonlyMap<string, ts.Node>;
}

function toApiPath(file: string): string {
  return (
    "/" +
    relative("src/app", file)
      .replace(/\/route\.ts$/, "")
      .replace(/\[\.\.\.([A-Za-z0-9_$]+)\]/g, "{$1}")
      .replace(/\[([A-Za-z0-9_$]+)\]/g, "{$1}")
  );
}

function isExported(node: ts.Node): boolean {
  return (
    ts.canHaveModifiers(node) &&
    (ts.getModifiers(node) ?? []).some(
      (m) => m.kind === ts.SyntaxKind.ExportKeyword,
    )
  );
}

function localFunctions(sf: ts.SourceFile): Map<string, ts.Node> {
  const locals = new Map<string, ts.Node>();
  for (const statement of sf.statements) {
    if (ts.isFunctionDeclaration(statement) && statement.name) {
      locals.set(statement.name.text, statement);
    }
    if (ts.isVariableStatement(statement)) {
      for (const decl of statement.declarationList.declarations) {
        if (ts.isIdentifier(decl.name) && decl.initializer) {
          locals.set(decl.name.text, decl);
        }
      }
    }
  }
  return locals;
}

/** Every same-file function `start` reaches, `start` first. */
function closure(start: ts.Node, locals: Map<string, ts.Node>): ts.Node[] {
  const seen = new Set<ts.Node>([start]);
  const queue = [start];
  while (queue.length > 0) {
    const node = queue.shift()!;
    const visit = (child: ts.Node): void => {
      if (ts.isIdentifier(child)) {
        const target = locals.get(child.text);
        if (target && !seen.has(target)) {
          seen.add(target);
          queue.push(target);
        }
      }
      ts.forEachChild(child, visit);
    };
    ts.forEachChild(node, visit);
  }
  return [...seen];
}

function functionOf(
  node: ts.Node | undefined,
  locals: Map<string, ts.Node>,
  depth = 0,
): ts.FunctionLikeDeclaration | null {
  if (!node || depth > 6) return null;
  if (
    ts.isArrowFunction(node) ||
    ts.isFunctionExpression(node) ||
    ts.isFunctionDeclaration(node)
  ) {
    return node;
  }
  if (ts.isVariableDeclaration(node)) {
    return functionOf(node.initializer, locals, depth + 1);
  }
  if (ts.isIdentifier(node)) {
    return functionOf(locals.get(node.text), locals, depth + 1);
  }
  if (ts.isCallExpression(node)) {
    for (const arg of node.arguments) {
      const found = functionOf(arg, locals, depth + 1);
      if (found) return found;
    }
  }
  if (ts.isAsExpression(node) || ts.isParenthesizedExpression(node)) {
    return functionOf(node.expression, locals, depth + 1);
  }
  return null;
}

/** Every exported verb of every route module under `src/app`. */
export function routeVerbs(options: { fileFloor: number }): RouteVerb[] {
  const root = join(process.cwd(), "src/app");
  const files = walkSourceFiles(root, { floor: options.fileFloor }).filter(
    (rel) => rel === "route.ts" || rel.endsWith("/route.ts"),
  );
  const verbs: RouteVerb[] = [];
  for (const rel of files) {
    const file = `src/app/${rel}`;
    const sourceFile = ts.createSourceFile(
      file,
      readSourceText(join(root, rel)),
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.TS,
    );
    const locals = localFunctions(sourceFile);
    for (const statement of sourceFile.statements) {
      if (!isExported(statement)) continue;
      const exported: Array<[string, ts.Node]> = [];
      if (ts.isFunctionDeclaration(statement) && statement.name) {
        exported.push([statement.name.text, statement]);
      }
      if (ts.isVariableStatement(statement)) {
        for (const decl of statement.declarationList.declarations) {
          if (ts.isIdentifier(decl.name)) exported.push([decl.name.text, decl]);
        }
      }
      for (const [name, node] of exported) {
        if (!(ROUTE_METHODS as readonly string[]).includes(name)) continue;
        verbs.push({
          path: toApiPath(file),
          method: name as RouteMethod,
          file,
          sourceFile,
          handler: functionOf(node, locals),
          nodes: closure(node, locals),
          locals,
        });
      }
    }
  }
  return verbs;
}

/** One function a verb reaches, and the module it is written in. */
export interface ReachedFunction {
  /** The name it was called by. */
  name: string;
  node: ts.Node;
  /** Repository-relative file. */
  file: string;
  sourceFile: ts.SourceFile;
  /** The function that led here, or null for the verb itself. */
  from: ReachedFunction | null;
}

interface ModuleIndex {
  file: string;
  sourceFile: ts.SourceFile;
  locals: Map<string, ts.Node>;
  /** Imported or re-exported name to the module and the name it has there. */
  imports: Map<string, { file: string; name: string }>;
}

interface Callee {
  name: string;
  node: ts.Node;
  module: ModuleIndex;
}

const moduleCache = new Map<string, ModuleIndex>();
const calleeCache = new Map<ts.Node, Callee[]>();

/** The repository file a module specifier names, or null outside `src/`. */
function resolveModule(from: string, specifier: string): string | null {
  const base = specifier.startsWith("@/")
    ? join("src", specifier.slice(2))
    : specifier.startsWith(".")
      ? join(dirname(from), specifier)
      : null;
  if (base === null || base.startsWith("src/generated")) return null;
  return (
    [`${base}.ts`, `${base}.tsx`, `${base}/index.ts`].find((file) =>
      existsSync(join(process.cwd(), file)),
    ) ?? null
  );
}

function moduleIndex(file: string): ModuleIndex {
  const cached = moduleCache.get(file);
  if (cached) return cached;
  const sourceFile = ts.createSourceFile(
    file,
    readSourceText(join(process.cwd(), file)),
    ts.ScriptTarget.Latest,
    true,
  );
  const locals = localFunctions(sourceFile);
  const imports: ModuleIndex["imports"] = new Map();
  const bind = (
    specifier: ts.Expression,
    elements: ts.NodeArray<ts.ImportSpecifier | ts.ExportSpecifier>,
  ): void => {
    const target = resolveModule(file, (specifier as ts.StringLiteral).text);
    if (!target) return;
    for (const element of elements) {
      if (element.isTypeOnly) continue;
      imports.set(element.name.text, {
        file: target,
        name: (element.propertyName ?? element.name).text,
      });
    }
  };
  for (const statement of sourceFile.statements) {
    if (ts.isClassDeclaration(statement) && statement.name) {
      locals.set(statement.name.text, statement);
    }
    if (ts.isImportDeclaration(statement)) {
      const named = statement.importClause?.namedBindings;
      if (named && ts.isNamedImports(named)) {
        bind(statement.moduleSpecifier, named.elements);
      }
    }
    if (
      ts.isExportDeclaration(statement) &&
      statement.moduleSpecifier &&
      statement.exportClause &&
      ts.isNamedExports(statement.exportClause)
    ) {
      bind(statement.moduleSpecifier, statement.exportClause.elements);
    }
  }
  const index = { file, sourceFile, locals, imports };
  moduleCache.set(file, index);
  return index;
}

/** Where a name used in `module` is defined, through re-exports. */
function definitionOf(module: ModuleIndex, name: string): Callee | null {
  let at = module;
  let wanted = name;
  for (let hop = 0; hop < 6; hop += 1) {
    const local = at.locals.get(wanted);
    if (local) return { name, node: local, module: at };
    const next = at.imports.get(wanted);
    if (!next) return null;
    at = moduleIndex(next.file);
    wanted = next.name;
  }
  return null;
}

function calleesOf(node: ts.Node, module: ModuleIndex): Callee[] {
  const cached = calleeCache.get(node);
  if (cached) return cached;
  const found = new Map<ts.Node, Callee>();
  const visit = (child: ts.Node): void => {
    if (ts.isTypeNode(child)) return;
    if (ts.isIdentifier(child)) {
      const { parent } = child;
      const isMemberName =
        (ts.isPropertyAccessExpression(parent) ||
          ts.isPropertyAssignment(parent)) &&
        parent.name === child;
      const callee = isMemberName ? null : definitionOf(module, child.text);
      // A class does something for the caller when it is built, not when an
      // `instanceof` asks about it.
      const inert =
        callee !== null &&
        ts.isClassDeclaration(callee.node) &&
        !ts.isNewExpression(parent);
      if (callee && !inert && callee.node !== node) {
        found.set(callee.node, callee);
      }
    }
    ts.forEachChild(child, visit);
  };
  ts.forEachChild(node, visit);
  const callees = [...found.values()];
  calleeCache.set(node, callees);
  return callees;
}

/**
 * Every function a verb reaches, its own first, through the imports under
 * `src/`. `stopAt` names a function the caller does not want followed, by its
 * name and file; it is left out together with whatever only it reaches.
 */
export function reachedFunctions(
  verb: RouteVerb,
  stopAt: (name: string, file: string) => boolean = () => false,
): ReachedFunction[] {
  const routeFile = moduleIndex(verb.file);
  const start = routeFile.locals.get(verb.method);
  if (!start) return [];
  const seen = new Set<ts.Node>([start]);
  const reached: ReachedFunction[] = [];
  const queue: Array<{ callee: Callee; from: ReachedFunction | null }> = [
    {
      callee: { name: verb.method, node: start, module: routeFile },
      from: null,
    },
  ];
  // A growing list read by index: some verbs reach four thousand functions.
  for (const { callee, from } of queue) {
    const here: ReachedFunction = {
      name: callee.name,
      node: callee.node,
      file: callee.module.file,
      sourceFile: callee.module.sourceFile,
      from,
    };
    reached.push(here);
    for (const next of calleesOf(callee.node, callee.module)) {
      if (seen.has(next.node) || stopAt(next.name, next.module.file)) continue;
      seen.add(next.node);
      queue.push({ callee: next, from: here });
    }
  }
  return reached;
}

/** The names followed from the route to a function, for a message. */
export function pathTo(reached: ReachedFunction): string {
  const names: string[] = [];
  for (let at: ReachedFunction | null = reached; at; at = at.from) {
    names.unshift(at.name);
  }
  return names.join(" > ");
}
