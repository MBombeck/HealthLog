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
 * Limits, stated: a helper imported from another module is not followed (the
 * guards that need one name it explicitly), and a verb exported through a
 * re-export (`export { x as GET }`) is not seen. The route-coverage guard
 * reads exports with the same shapes, so such a verb would already fail there.
 */
import { join, relative } from "node:path";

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
