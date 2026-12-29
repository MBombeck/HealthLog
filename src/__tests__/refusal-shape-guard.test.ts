/**
 * Every refusal is `{ data: null, error: <text> }`.
 *
 * The apps hold an entry back until the server took it or refused it, and a
 * reverse proxy, a sign-in gateway or a captive portal answers 401, 403, 404
 * and 410 too. So an app reads such a status as HealthLog's own refusal only
 * when the body is a JSON object with `data: null` present and `error` a
 * string; anything else is somebody else's page and the entry stays queued.
 * The published contract promises that shape. A route that answers
 * `{ error: "not_found" }` would leave an entry in the queue for ever.
 *
 * `refusal-shape.test.ts` runs the shared builders. This guard covers what is
 * built by hand: every `Response.json(…)`, `NextResponse.json(…)`,
 * `new Response(…)` and `new NextResponse(…)` in `src/app`, `src/lib` and
 * `src/proxy.ts` whose status is 400 or more, or cannot be read off the call,
 * writes the envelope as a literal or is listed below with a reason and with
 * the exact number of such calls in the file.
 *
 * Its limits: a constructor reached under another name is not seen, nor is
 * what Next itself answers for a path or verb no route serves (an HTML page).
 */
import { join } from "node:path";

import ts from "typescript";
import { describe, expect, it } from "vitest";

import {
  readSourceText,
  requireFloor,
  scanSourceMatches,
  walkSourceFiles,
} from "./helpers/source-files";

const SRC = join(process.cwd(), "src");

/** Calls whose body is not a literal; `refusal-shape.test.ts` runs each. */
const PROVEN_BY_RUNNING: Record<string, { calls: number; what: string }> = {
  "lib/api-response.ts": {
    calls: 2,
    what: "`buildJsonErrorResponse` behind apiError / returnAllZodIssues / apiValidationError, and `withErrorEnvelopeDefaults`, which only rewrites an envelope",
  },
  "proxy.ts": { calls: 2, what: "the 410 of a retired path, the demo 403" },
  "lib/http/proxy-bypass-routes.ts": { calls: 1, what: "the demo 403" },
  "lib/idempotency.ts": {
    calls: 1,
    what: "the replay of a stored answer, with the envelope when it is unreadable",
  },
};

/** Answers another protocol defines, or that no app reads. */
const OTHER_PROTOCOL: Record<string, { calls: number; why: string }> = {
  "app/.well-known/oauth-authorization-server/route.ts": {
    calls: 1,
    why: "RFC 8414 discovery, read by OAuth clients",
  },
  "app/.well-known/oauth-protected-resource/route.ts": {
    calls: 1,
    why: "RFC 9728 discovery, read by OAuth clients",
  },
  "app/mcp/route.ts": {
    calls: 5,
    why: "MCP over HTTP: OAuth challenge and JSON-RPC, read by connectors",
  },
  "app/api/mcp/oauth/authorize/route.ts": {
    calls: 8,
    why: "OAuth error body (RFC 6749 / 7591), and the consent page's HTML",
  },
  "app/api/mcp/oauth/register/route.ts": {
    calls: 2,
    why: "OAuth error body (RFC 6749 / 7591)",
  },
  "app/api/mcp/oauth/token/route.ts": {
    calls: 2,
    why: "OAuth error body (RFC 6749 / 7591)",
  },
  "lib/boot/key-mismatch-refusal.ts": {
    calls: 1,
    why: "OAuth error body (RFC 6749 / 7591), a 503",
  },
  "lib/mcp/oauth/consent-csp.ts": {
    calls: 1,
    why: "copies an OAuth answer with another CSP",
  },
  "lib/fhir/rest.ts": { calls: 1, why: "FHIR OperationOutcome" },
  "app/api/internal/deploy-webhook/route.ts": {
    calls: 5,
    why: "the deploy webhook: the sender reads the status",
  },
  "app/api/telegram/webhook/route.ts": {
    calls: 3,
    why: "a provider's webhook: the sender reads the status",
  },
  "app/api/whoop/webhook/[token]/route.ts": {
    calls: 3,
    why: "a provider's webhook: the sender reads the status",
  },
  "app/api/withings/webhook/route.ts": {
    calls: 4,
    why: "a provider's webhook: the sender reads the status",
  },
  "app/api/withings/webhook/[token]/route.ts": {
    calls: 4,
    why: "a provider's webhook: the sender reads the status",
  },
  "lib/whoop/webhook-handler.ts": {
    calls: 1,
    why: "a provider's webhook: the sender reads the status",
  },
  "lib/withings/webhook-handler.ts": {
    calls: 2,
    why: "a provider's webhook: the sender reads the status",
  },
  "lib/emergency-card/wallet-pass/web-service.ts": {
    calls: 1,
    why: "Apple Wallet's web service: a bare status, read by Wallet",
  },
  "app/api/health/route.ts": {
    calls: 2,
    why: "the health probe: 200 or 503, read by Docker and monitors",
  },
  "app/api/monitoring/csp-report/route.ts": {
    calls: 3,
    why: "CSP reports: the browser ignores the answer",
  },
  "app/api/monitoring/umami/[...path]/route.ts": {
    calls: 1,
    why: "the analytics tracker's proxy: the script ignores the body",
  },
  "lib/http/scanner-probe.ts": {
    calls: 1,
    why: "paths only scanners ask for (/.env, *.php)",
  },
  "lib/http/url-credential.ts": {
    calls: 1,
    why: "HTML page of a link opened in a browser",
  },
};

/** Success builders whose status is a parameter; the last test reads it. */
const SUCCESS_ONLY: Record<string, { calls: number; why: string }> = {
  "lib/api-response.ts": { calls: 2, why: "apiSuccess, apiSuccessWithMeta" },
  "lib/documents/upload-responses.ts": {
    calls: 1,
    why: "the upload receipt, typed 200 | 201",
  },
};

interface Site {
  file: string;
  line: number;
  /** Every status the call can answer; null when it cannot be read. */
  statuses: number[] | null;
  envelope: boolean;
}

function unwrap(node: ts.Expression): ts.Expression {
  while (
    ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isSatisfiesExpression(node)
  ) {
    node = node.expression;
  }
  return node;
}

function property(
  object: ts.ObjectLiteralExpression,
  name: string,
): ts.Expression | null {
  for (const p of object.properties) {
    if (p.name === undefined || !("text" in p.name) || p.name.text !== name) {
      continue;
    }
    if (ts.isPropertyAssignment(p)) return unwrap(p.initializer);
    if (ts.isShorthandPropertyAssignment(p)) return p.name;
  }
  return null;
}

function literalStatuses(node: ts.Expression): number[] | null {
  const value = unwrap(node);
  if (ts.isNumericLiteral(value)) return [Number(value.text)];
  if (ts.isConditionalExpression(value)) {
    const a = literalStatuses(value.whenTrue);
    const b = literalStatuses(value.whenFalse);
    return a && b ? [...a, ...b] : null;
  }
  return null;
}

function statusesOf(init: ts.Expression | undefined): number[] | null {
  if (init === undefined) return [200];
  const value = unwrap(init);
  if (!ts.isObjectLiteralExpression(value)) return null;
  if (value.properties.some(ts.isSpreadAssignment)) return null;
  const status = property(value, "status");
  if (status) return literalStatuses(status);
  return value.properties.some(
    (p) => p.name && "text" in p.name && p.name.text === "status",
  )
    ? null
    : [200];
}

/** A spread that can only add keys other than `data` and `error`. */
function harmlessSpread(node: ts.Expression): boolean {
  const value = unwrap(node);
  if (ts.isConditionalExpression(value)) {
    return harmlessSpread(value.whenTrue) && harmlessSpread(value.whenFalse);
  }
  return (
    ts.isObjectLiteralExpression(value) &&
    !value.properties.some(ts.isSpreadAssignment) &&
    property(value, "data") === null &&
    property(value, "error") === null
  );
}

function canBeText(node: ts.Expression): boolean {
  const value = unwrap(node);
  if (ts.isConditionalExpression(value)) {
    return canBeText(value.whenTrue) && canBeText(value.whenFalse);
  }
  return !(
    value.kind === ts.SyntaxKind.NullKeyword ||
    value.kind === ts.SyntaxKind.TrueKeyword ||
    value.kind === ts.SyntaxKind.FalseKeyword ||
    ts.isNumericLiteral(value) ||
    ts.isObjectLiteralExpression(value) ||
    ts.isArrayLiteralExpression(value) ||
    (ts.isIdentifier(value) && value.text === "undefined")
  );
}

function isEnvelope(body: ts.Expression | undefined): boolean {
  if (body === undefined) return false;
  const value = unwrap(body);
  if (!ts.isObjectLiteralExpression(value)) return false;
  for (const p of value.properties) {
    if (ts.isSpreadAssignment(p) && !harmlessSpread(p.expression)) return false;
  }
  const data = property(value, "data");
  const error = property(value, "error");
  return (
    data?.kind === ts.SyntaxKind.NullKeyword &&
    error !== null &&
    canBeText(error)
  );
}

function isResponseClass(node: ts.Expression): boolean {
  return (
    ts.isIdentifier(node) &&
    (node.text === "Response" || node.text === "NextResponse")
  );
}

function sitesIn(file: string, text: string): Site[] {
  // The parse is the slow part, and most files build no response by hand.
  if (!/\b(?:Next)?Response\b/.test(text)) return [];
  const source = ts.createSourceFile(
    file,
    text,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const sites: Site[] = [];
  const visit = (node: ts.Node): void => {
    const json =
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === "json" &&
      isResponseClass(node.expression.expression);
    const built = ts.isNewExpression(node) && isResponseClass(node.expression);
    if (json || built) {
      const args = (node as ts.CallExpression | ts.NewExpression).arguments;
      sites.push({
        file,
        line: source.getLineAndCharacterOfPosition(node.getStart()).line + 1,
        statuses: statusesOf(args?.[1]),
        // A body handed to a constructor is bytes or text, never the literal.
        envelope: json && isEnvelope(args?.[0]),
      });
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return sites;
}

/** The literal statuses handed to `apiSuccess` / `apiSuccessWithMeta`. */
function successStatuses(file: string, text: string): number[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const statuses: number[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
      const at = { apiSuccess: 1, apiSuccessWithMeta: 2 }[node.expression.text];
      const status = at === undefined ? undefined : node.arguments[at];
      if (status) statuses.push(...(literalStatuses(status) ?? []));
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return statuses;
}

const mayRefuse = (site: Site): boolean =>
  site.statuses === null || site.statuses.some((status) => status >= 400);

function allSites(): Site[] {
  return walkSourceFiles(SRC, { floor: 3000 })
    .filter(
      (f) => f === "proxy.ts" || f.startsWith("app/") || f.startsWith("lib/"),
    )
    .filter((f) => !f.includes("__tests__/") && !/\.test\.tsx?$/.test(f))
    .flatMap((f) => sitesIn(f, readSourceText(join(SRC, f))));
}

describe("every hand-built refusal is the error envelope", () => {
  const sites = allSites();
  const refusals = sites.filter(mayRefuse);

  it("finds the calls it judges", () => {
    // A matcher that finds nothing agrees with every list below.
    requireFloor("response constructors", sites, 120);
    requireFloor("calls that may refuse", refusals, 60);
    requireFloor(
      "refusals written as the envelope",
      refusals.filter((s) => s.envelope),
      20,
    );
  });

  it("writes the envelope, or is listed with a reason and its exact count", () => {
    const found: Record<string, number> = {};
    const where: Record<string, number[]> = {};
    for (const site of refusals.filter((s) => !s.envelope)) {
      found[site.file] = (found[site.file] ?? 0) + 1;
      (where[site.file] ??= []).push(site.line);
    }
    const listed: Record<string, number> = {};
    for (const list of [PROVEN_BY_RUNNING, OTHER_PROTOCOL, SUCCESS_ONLY]) {
      for (const [file, { calls }] of Object.entries(list)) {
        listed[file] = (listed[file] ?? 0) + calls;
      }
    }
    expect(
      found,
      `Answer with apiError(…). Lines per file: ${JSON.stringify(where)}`,
    ).toEqual(listed);
  });

  it("never answers an error status through a success builder", () => {
    const calls = scanSourceMatches(
      SRC,
      /\bapiSuccess(?:WithMeta)?\s*(?:<[^>]*>)?\(/g,
      {
        fileFloor: 1000,
        matchFloor: 500,
        include: (f) => /^(?:app|lib)\//.test(f) && !f.includes("__tests__/"),
        stripComments: true,
      },
    );
    const files = [...new Set(calls.map((call) => call.file))];
    const wrong = files.flatMap((file) =>
      successStatuses(file, readSourceText(join(SRC, file)))
        .filter((status) => status >= 400)
        .map((status) => `${file}: ${status}`),
    );
    expect(wrong).toEqual([]);
  });
});

describe("the matcher itself", () => {
  it("reads an error status handed to a success builder", () => {
    expect(successStatuses("x.ts", "apiSuccess(a, b ? 200 : 404)")).toEqual([
      200, 404,
    ]);
  });

  const judge = (code: string) => {
    const [site] = sitesIn("app/api/x/route.ts", code);
    return !site || !mayRefuse(site) || site.envelope;
  };

  it.each([
    `NextResponse.json({ data: null, error: "No" }, { status: 404 })`,
    `Response.json({ data: null, error: err.message, ...(c ? { meta: { errorCode: c } } : {}) }, { status: err.statusCode })`,
    `NextResponse.json({ status: "ok" })`,
    `NextResponse.json({ data, error: null }, { status: made ? 201 : 200 })`,
    `new Response(null, { status: 204 })`,
  ])("accepts %s", (code) => {
    expect(judge(code)).toBe(true);
  });

  it.each([
    `NextResponse.json({ error: "not_found" }, { status: 404 })`,
    `NextResponse.json({ data: null, error: { message: "No" } }, { status: 422 })`,
    `NextResponse.json({ data: null, error: null }, { status: 401 })`,
    `NextResponse.json({ data: [], error: "No" }, { status: 403 })`,
    `NextResponse.json({ data: null, error: "No", ...extra }, { status: 403 })`,
    `NextResponse.json({ status: "gone" }, { status: ok ? 200 : 410 })`,
    `NextResponse.json({ error: "No" }, { status })`,
    `NextResponse.json({ error: "No" }, init)`,
    `new NextResponse(null, { status: 401 })`,
    `new Response("Not found", { status: 404 })`,
  ])("refuses %s", (code) => {
    expect(judge(code)).toBe(false);
  });
});
