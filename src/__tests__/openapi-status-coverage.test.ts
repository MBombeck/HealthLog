/**
 * Every status a handler sends is in its operation's `responses`.
 *
 * The registry declares 401, 403, 422 and 429 across the board. Everything
 * else (a 404 for a record that is gone, a 409 for a request that lost a race,
 * a 400 for a body that will not parse, a 413, a 503) each module wrote by hand,
 * and nothing compared that with the handler. Forty-five operations sent a
 * status their contract did not name, the whole `/api/documents/inbound/{id}`
 * tree's 404 among them, so a decoder generated from the contract had no typed
 * branch for "this document is gone" and fell into its generic error.
 *
 * Each exported verb is read with the same-file functions it reaches
 * (`helpers/route-handlers.ts`), and every literal status in `apiError(…, N)`,
 * `new HttpError(N, …)` and `status: N` is collected for the codes in
 * {@link WATCHED}. Each must be a key of that verb's `responses`.
 *
 * Limits, stated: a status produced inside an imported helper is not seen,
 * nor one computed at run time. The floor below keeps a matcher that stopped
 * finding statuses from passing on an empty set.
 *
 * Mutation check: remove the 404 from `GET /api/mental-health/assessments/{id}`
 * in `src/lib/openapi/routes/mental-health.ts` and this fails naming it.
 */
import ts from "typescript";
import { describe, expect, it } from "vitest";

import { openApiPaths } from "@/lib/openapi/routes";
import { requireFloor } from "./helpers/source-files";
import { routeVerbs, type RouteVerb } from "./helpers/route-handlers";

/** The statuses no shared response set covers. */
const WATCHED = new Set([400, 404, 409, 410, 413, 415, 502, 503]);

function statusesOf(verb: RouteVerb): Array<{ status: number; line: number }> {
  const found: Array<{ status: number; line: number }> = [];
  const take = (value: ts.Node | undefined, at: ts.Node): void => {
    if (!value || !ts.isNumericLiteral(value)) return;
    const status = Number(value.text);
    if (!WATCHED.has(status)) return;
    const { line } = verb.sourceFile.getLineAndCharacterOfPosition(
      at.getStart(verb.sourceFile),
    );
    found.push({ status, line: line + 1 });
  };
  const visit = (node: ts.Node): void => {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "apiError"
    ) {
      take(node.arguments[1], node);
    }
    if (
      ts.isNewExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "HttpError"
    ) {
      take(node.arguments?.[0], node);
    }
    if (
      ts.isPropertyAssignment(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === "status"
    ) {
      take(node.initializer, node);
    }
    ts.forEachChild(node, visit);
  };
  for (const node of verb.nodes) visit(node);
  return found;
}

describe("the contract lists every status a handler sends", () => {
  const table = openApiPaths as Record<
    string,
    Record<string, { responses?: Record<string, unknown> } | undefined>
  >;

  it("each published verb declares the statuses its handler returns", () => {
    const sent: string[] = [];
    const missing: string[] = [];

    for (const verb of routeVerbs({ fileFloor: 300 })) {
      const operation = table[verb.path]?.[verb.method.toLowerCase()];
      if (!operation) continue;
      for (const { status, line } of statusesOf(verb)) {
        sent.push(`${verb.method} ${verb.path} ${status}`);
        if (operation.responses?.[String(status)] === undefined) {
          missing.push(
            `${status} ${verb.method} ${verb.path} (${verb.file}:${line})`,
          );
        }
      }
    }

    requireFloor("statuses read from published handlers", sent, 500);
    expect(
      [...new Set(missing)],
      "declare these in the operation's `responses`",
    ).toEqual([]);
  });
});
