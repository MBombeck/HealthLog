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
 * A helper imported from `src/lib` is not followed; the ones that answer for a
 * route are named in {@link IMPORTED_HELPERS} with the statuses they send.
 *
 * The shared JSON body reader's 400, 413 and 415 are added to the assembled
 * table by `src/lib/openapi/routes/json-body.ts`; the second case holds its
 * list of operations that read their body themselves to the handlers.
 *
 * Limits, stated: any other imported helper's status is not seen, nor one
 * computed at run time. The floor below keeps a matcher that stopped
 * finding statuses from passing on an empty set.
 *
 * Mutation check: remove the 404 from `GET /api/mental-health/assessments/{id}`
 * in `src/lib/openapi/routes/mental-health.ts` and this fails naming it.
 */
import ts from "typescript";
import { describe, expect, it } from "vitest";

import { openApiPaths } from "@/lib/openapi/routes";
import { readsOwnBody } from "@/lib/openapi/routes/json-body";
import { readSource, requireFloor } from "./helpers/source-files";
import { routeVerbs, type RouteVerb } from "./helpers/route-handlers";

/** The statuses no shared response set covers. */
const WATCHED = new Set([400, 404, 409, 410, 413, 415, 502, 503]);

/** Imported helpers that answer for the route, with what they always may send. */
const IMPORTED_HELPERS: Readonly<
  Record<string, { file: string; statuses: readonly number[] }>
> = {
  folderKindParam: {
    file: "src/lib/documents/folders/route-support.ts",
    statuses: [404],
  },
  handleRecordImport: {
    file: "src/lib/import/record-import-route.ts",
    statuses: [413, 415],
  },
  refuseManagedRecord: {
    file: "src/lib/onboarding/confirm.ts",
    statuses: [404],
  },
  systemParam: {
    file: "src/lib/documents/sources/route-support.ts",
    statuses: [404],
  },
};

/** The shared JSON body reader, by the names a route calls it under. */
const BODY_READER =
  /\b(?:safeJson|parseJsonBody|parseExternalIdDelete)\s*(?:<[^()]*>)?\(/;

function statusesOf(verb: RouteVerb): Array<{ status: number; line: number }> {
  const found: Array<{ status: number; line: number }> = [];
  const add = (status: number, at: ts.Node): void => {
    if (!WATCHED.has(status)) return;
    const { line } = verb.sourceFile.getLineAndCharacterOfPosition(
      at.getStart(verb.sourceFile),
    );
    found.push({ status, line: line + 1 });
  };
  const take = (value: ts.Node | undefined, at: ts.Node): void => {
    if (value && ts.isNumericLiteral(value)) add(Number(value.text), at);
  };
  const visit = (node: ts.Node): void => {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "apiError"
    ) {
      take(node.arguments[1], node);
    }
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
      const helper = IMPORTED_HELPERS[node.expression.text];
      for (const status of helper?.statuses ?? []) add(status, node);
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
    Record<
      string,
      | {
          requestBody?: { content?: Record<string, unknown> };
          responses?: Record<string, unknown>;
        }
      | undefined
    >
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

  it("an operation with a JSON body reads it as the contract says", () => {
    const shared: string[] = [];
    const wrong: string[] = [];

    for (const verb of routeVerbs({ fileFloor: 300 })) {
      const method = verb.method.toLowerCase();
      const operation = table[verb.path]?.[method];
      if (!operation) continue;
      const usesReader = verb.nodes.some((node) =>
        BODY_READER.test(node.getText(verb.sourceFile)),
      );
      const listed = readsOwnBody(verb.path, method);
      if (usesReader) {
        shared.push(`${verb.method} ${verb.path}`);
        for (const status of ["400", "413", "415"]) {
          if (operation.responses?.[status] === undefined) {
            wrong.push(`${verb.method} ${verb.path} does not list ${status}`);
          }
        }
      }
      const hasJsonBody =
        operation.requestBody?.content?.["application/json"] !== undefined;
      if (hasJsonBody && usesReader === listed) {
        wrong.push(
          `${verb.method} ${verb.path}: handler ${usesReader ? "uses" : "does not use"} the shared reader, OWN_BODY_READER says otherwise`,
        );
      }
    }

    requireFloor("verbs that use the shared body reader", shared, 280);
    expect(wrong, "correct src/lib/openapi/routes/json-body.ts").toEqual([]);
  });

  it("each named helper still sends the statuses listed for it", () => {
    for (const [name, { file, statuses }] of Object.entries(IMPORTED_HELPERS)) {
      const source = readSource(file, `function ${name}`);
      for (const status of statuses) {
        expect(source, `${name} in ${file}`).toMatch(
          new RegExp(`apiError\\([^;]*?\\b${status}\\b`),
        );
      }
    }
  });
});
