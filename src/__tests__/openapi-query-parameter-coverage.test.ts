/**
 * Every query parameter a handler reads is a parameter of its operation.
 *
 * `GET /api/insights/derived`, `/derived/batch` and `/score-history` read
 * `?locale=` to choose the language of their assessment text, and the contract
 * did not name it, while their siblings (`bmi-status`, `pulse-status`, …)
 * listed the same override. A client generated from the contract had no way
 * to ask for another language.
 *
 * Each exported verb is read with the same-file functions it reaches
 * (`helpers/route-handlers.ts`), and every literal name in
 * `searchParams.get("x")` / `searchParams.has("x")` must be a query parameter
 * of that operation in the built document.
 *
 * Limits, stated: a name read inside an imported helper or through a variable
 * is not seen. The floor keeps a matcher that stopped finding reads from
 * passing on an empty set.
 *
 * Mutation check: remove `locale` from `scoreHistoryQuery` in
 * `src/lib/openapi/routes/insights/schemas.ts` and this fails naming it.
 */
import ts from "typescript";
import { describe, expect, it } from "vitest";

import { buildOpenApiDocument } from "@/lib/openapi/registry";
import { requireFloor } from "./helpers/source-files";
import { routeVerbs, type RouteVerb } from "./helpers/route-handlers";

function queryNamesOf(verb: RouteVerb): Array<{ name: string; line: number }> {
  const found: Array<{ name: string; line: number }> = [];
  const visit = (node: ts.Node): void => {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      (node.expression.name.text === "get" ||
        node.expression.name.text === "has") &&
      /\bsearchParams$/.test(
        node.expression.expression.getText(verb.sourceFile),
      )
    ) {
      const [arg] = node.arguments;
      if (arg && ts.isStringLiteral(arg)) {
        const { line } = verb.sourceFile.getLineAndCharacterOfPosition(
          node.getStart(verb.sourceFile),
        );
        found.push({ name: arg.text, line: line + 1 });
      }
    }
    ts.forEachChild(node, visit);
  };
  for (const node of verb.nodes) visit(node);
  return found;
}

describe("the contract lists every query parameter a handler reads", () => {
  const doc = buildOpenApiDocument() as unknown as {
    paths: Record<
      string,
      Record<string, { parameters?: Array<{ in?: string; name?: string }> }>
    >;
  };

  it("each published verb declares the query names its handler reads", () => {
    const read: string[] = [];
    const missing: string[] = [];

    for (const verb of routeVerbs({ fileFloor: 300 })) {
      const operation = doc.paths[verb.path]?.[verb.method.toLowerCase()];
      if (!operation) continue;
      const declared = new Set(
        (operation.parameters ?? [])
          .filter((parameter) => parameter.in === "query")
          .map((parameter) => parameter.name),
      );
      for (const { name, line } of queryNamesOf(verb)) {
        read.push(`${verb.method} ${verb.path} ${name}`);
        if (!declared.has(name)) {
          missing.push(
            `${name} ${verb.method} ${verb.path} (${verb.file}:${line})`,
          );
        }
      }
    }

    requireFloor("query names read by published handlers", read, 100);
    expect(
      [...new Set(missing)],
      "declare these as query parameters of the operation",
    ).toEqual([]);
  });
});
