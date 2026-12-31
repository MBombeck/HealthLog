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
 * Each exported verb is read with every function it reaches, through the
 * imports into `src/lib` (`reachedFunctions`), and every literal status of 400
 * or more is collected: `apiError(…, N)`, `new HttpError(N, …)`, the
 * `super(N, …)` of an error class, a `status: N` property and the values of a
 * local table an `apiError` status is looked up in. So a route that answers
 * with a run's own outcome (`apiError(outcome.message, outcome.status)`) is
 * held to the statuses that outcome can carry. Each must be a key of that
 * verb's `responses`, unless {@link NEVER_SENT} says why this verb cannot
 * send it.
 *
 * The shared JSON body reader's 400, 413 and 415 are added to the assembled
 * table by `src/lib/openapi/routes/json-body.ts`; the second case holds its
 * list of operations that read their body themselves to the handlers.
 *
 * Limits, stated: what the wrapper and the auth guards answer for every route
 * alike (a lost session store's 503, a changed record session's 409, the 403
 * of a session that has to add a second factor) is not asked of each
 * operation, see {@link NOT_FOLLOWED}. A status built at run time from
 * anything but the shapes above is not seen. The floor below keeps a matcher
 * that stopped finding statuses from passing on an empty set.
 *
 * Mutation check: remove the 404 from `GET /api/mental-health/assessments/{id}`
 * in `src/lib/openapi/routes/mental-health.ts` and this fails naming it; remove
 * the 502 from `POST /api/documents/inbound/{id}/suggest` and it fails naming
 * the run body that answers it.
 */
import ts from "typescript";
import { describe, expect, it } from "vitest";

import { openApiPaths } from "@/lib/openapi/routes";
import { readsOwnBody } from "@/lib/openapi/routes/json-body";
import { requireFloor } from "./helpers/source-files";
import {
  pathTo,
  reachedFunctions,
  routeVerbs,
  type ReachedFunction,
  type RouteVerb,
} from "./helpers/route-handlers";

/** Modules that answer for every route alike, not for one operation. */
const NOT_FOLLOWED_FILES =
  /^src\/lib\/(?:api-handler\.ts|idempotency\.ts|auth\/guards\/)/;

/** Functions whose statuses do not become the route's answer. */
const NOT_FOLLOWED: Readonly<Record<string, string>> = {
  SessionStoreUnavailableError:
    "What any session lookup answers while the store is down, on every route alike.",
  enforceMfaEnrollment:
    "What any session answers while its account owes a second factor, on every route alike.",
  runStatusCompletion:
    "Reports a capability refusal as a value; the status card is served without its text.",
  deriveClarifyingQuestions:
    "Falls back to the built-in questions on a capability refusal.",
};

/** Statuses a shared helper knows and this verb never gets from it. */
const NEVER_SENT: Readonly<Record<string, string>> = {
  "400 POST /api/import/labs-csv":
    "The multipart reader is Daylio's; this body is `text/csv`.",
  "409 POST /api/import/labs-csv":
    "A taken marker name is caught per row and reported as `name_taken`.",
  "400 POST /api/import/medications-csv":
    "The multipart reader is Daylio's; this body is `text/csv`.",
  "400 POST /api/import/openscale-csv":
    "The multipart reader is Daylio's; this body is `text/csv`.",
  "403 POST /api/auth/claim/preview":
    "Only the password claim is refused on a single-sign-on-only instance.",
  "403 POST /api/auth/claim/sso":
    "Only the password claim is refused on a single-sign-on-only instance.",
  "409 DELETE /api/medications/{id}/merge":
    "Taking a merge back is refused only when there is none to take back.",
  "404 GET /api/documents/folders":
    "Asked without a folder kind, so no kind can be unavailable.",
  "404 GET /api/documents/sources":
    "Admitted without the operator's list (`needsList: false`).",
  "404 POST /api/medications":
    "A new medication's course is checked, never looked up.",
  "409 DELETE /api/ai-runs/{id}":
    "Written to the stopped run as its own outcome; the stop itself is a 200.",
  "409 DELETE /api/medications/{id}/courses/{courseId}":
    "`notRunning` belongs to ending the current course.",
  "409 PATCH /api/medications/{id}/courses/{courseId}":
    "`notRunning` belongs to ending the current course.",
  "409 POST /api/documents/inbound/{id}/index":
    "Only a background run can be stopped; a request has no run to stop.",
  "409 POST /api/documents/inbound/{id}/summary":
    "Only a background run can be stopped; a request has no run to stop.",
  "409 PUT /api/medications/{id}":
    "`notRunning` belongs to ending the current course.",
  "413 GET /api/documents/sources/{system}/search":
    "Only the import downloads a file.",
  "413 GET /api/documents/sources/{system}/tags":
    "Only the import downloads a file.",
  "413 POST /api/documents/sources/{system}/test":
    "Only the import downloads a file.",
  "500 GET /api/ai-runs/{id}":
    "The status is a field of the run in the answer, which is a 200.",
  "502 DELETE /api/documents/sources/{system}":
    "The admission check answers `unavailable` (404) only; the archive is not called.",
  "502 GET /api/documents/sources": "The archive is not called.",
};

/** The shared JSON body reader, by the names a route calls it under. */
const BODY_READER =
  /\b(?:safeJson|parseJsonBody|parseExternalIdDelete)\s*(?:<[^()]*>)?\(/;

interface SentStatus {
  status: number;
  line: number;
}

const statusCache = new Map<ts.Node, SentStatus[]>();

/** The statuses an expression can be: a literal, a branch, a table lookup. */
function statusValues(
  value: ts.Node | undefined,
  sourceFile: ts.SourceFile,
): number[] {
  if (!value) return [];
  if (ts.isNumericLiteral(value)) return [Number(value.text)];
  if (ts.isConditionalExpression(value)) {
    return [value.whenTrue, value.whenFalse].flatMap((branch) =>
      statusValues(branch, sourceFile),
    );
  }
  if (
    ts.isElementAccessExpression(value) &&
    ts.isIdentifier(value.expression)
  ) {
    const name = value.expression.text;
    return sourceFile.statements
      .filter(ts.isVariableStatement)
      .flatMap((statement) => [...statement.declarationList.declarations])
      .filter((decl) => decl.name.getText(sourceFile) === name)
      .flatMap((decl) =>
        decl.initializer && ts.isObjectLiteralExpression(decl.initializer)
          ? [...decl.initializer.properties]
          : [],
      )
      .filter(ts.isPropertyAssignment)
      .flatMap((entry) => statusValues(entry.initializer, sourceFile));
  }
  return [];
}

function statusesIn({ node, sourceFile }: ReachedFunction): SentStatus[] {
  const cached = statusCache.get(node);
  if (cached) return cached;
  const found: SentStatus[] = [];
  const take = (value: ts.Node | undefined, at: ts.Node): void => {
    for (const status of statusValues(value, sourceFile)) {
      if (status < 400) continue;
      const { line } = sourceFile.getLineAndCharacterOfPosition(
        at.getStart(sourceFile),
      );
      found.push({ status, line: line + 1 });
    }
  };
  const visit = (child: ts.Node): void => {
    if (ts.isCallExpression(child)) {
      const callee = child.expression;
      if (ts.isIdentifier(callee) && callee.text === "apiError") {
        take(child.arguments[1], child);
      }
      if (callee.kind === ts.SyntaxKind.SuperKeyword) {
        take(child.arguments[0], child);
      }
    }
    if (
      ts.isNewExpression(child) &&
      ts.isIdentifier(child.expression) &&
      child.expression.text === "HttpError"
    ) {
      take(child.arguments?.[0], child);
    }
    if (
      ts.isPropertyAssignment(child) &&
      ts.isIdentifier(child.name) &&
      child.name.text === "status"
    ) {
      take(child.initializer, child);
    }
    ts.forEachChild(child, visit);
  };
  visit(node);
  statusCache.set(node, found);
  return found;
}

function statusesOf(
  verb: RouteVerb,
): Array<SentStatus & { reached: ReachedFunction }> {
  return reachedFunctions(
    verb,
    (name, file) => name in NOT_FOLLOWED || NOT_FOLLOWED_FILES.test(file),
  ).flatMap((reached) =>
    statusesIn(reached).map((sent) => ({ ...sent, reached })),
  );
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

  // Read while the file is collected, not inside a case: the first walk parses
  // every module the routes reach, and a case is held to a time limit.
  const verbs = routeVerbs({ fileFloor: 300 }).map((verb) => ({
    verb,
    operation: table[verb.path]?.[verb.method.toLowerCase()],
    statuses: statusesOf(verb),
  }));

  it("each published verb declares the statuses its handler returns", () => {
    const sent: string[] = [];
    const missing: string[] = [];
    const excused = new Set<string>();

    for (const { verb, operation, statuses } of verbs) {
      if (!operation) continue;
      for (const { status, line, reached } of statuses) {
        const answer = `${status} ${verb.method} ${verb.path}`;
        sent.push(answer);
        if (operation.responses?.[String(status)] !== undefined) continue;
        if (answer in NEVER_SENT) excused.add(answer);
        else
          missing.push(
            `${answer} (${pathTo(reached)}, ${reached.file}:${line})`,
          );
      }
    }

    requireFloor(
      "statuses read from published handlers",
      [...new Set(sent)],
      500,
    );
    expect(
      [...new Set(missing)],
      "declare these in the operation's `responses`",
    ).toEqual([]);
    expect(
      Object.keys(NEVER_SENT).filter((answer) => !excused.has(answer)),
      "these are declared now, or no longer reached",
    ).toEqual([]);
  });

  it("an operation with a JSON body reads it as the contract says", () => {
    const shared: string[] = [];
    const wrong: string[] = [];

    for (const { verb, operation } of verbs) {
      const method = verb.method.toLowerCase();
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
});
