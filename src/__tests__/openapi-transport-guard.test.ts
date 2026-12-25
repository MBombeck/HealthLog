/**
 * The contract names the credential each handler really accepts.
 *
 * The document default is "a Bearer token or a session cookie", and a client
 * generated from it sends the token first. Eighty-one published operations
 * accept only the cookie (the admin console, token minting, the guardian
 * surfaces, re-proof) and five only a token (the paired Android device, the
 * native step-up mint, medication ingest), and all of them inherited the default: a generated
 * client reached for the token on an admin route and was answered 401, and a
 * reader of the Health Connect routes believed a browser session would do.
 * `openapi-security-declaration-guard.test.ts` proves an operation names a
 * scheme; this file proves it names the one the handler enforces.
 *
 * Each exported verb is read as its handler's top-level statements, in order,
 * following calls into same-file functions (`helpers/route-handlers.ts`). The
 * first statement that pins the transport decides it:
 *
 *   - cookie: `requireAdmin()`, `requireCookieAuth()`, `requireFreshMfa(…)`,
 *     a session read straight from the cookie (`validateSessionWithCreatedAt`,
 *     `validateSessionFromCookieValue`; all resolve through the session and
 *     have no Bearer arm), an
 *     `if (….authMethod !== "cookie")` refusal, or a call to a helper on
 *     {@link COOKIE_ONLY_HELPERS};
 *   - Bearer: `requireBearerAuth()`, `requirePairedDevice()`, an
 *     `if (….authMethod !== "bearer")` refusal, or, in the handler's own
 *     body, an `if (!header?.startsWith("Bearer "))` refusal of a handler
 *     that reads the Authorization header itself.
 *
 * A handler none of these pin takes either credential when it reaches one of
 * the shared auth guards ({@link AUTH_GUARD}) at all, itself or through the
 * helpers it calls, and no credential when it reaches none: a sign-in, a
 * token exchange, a link with its secret in the path. That one has to say
 * `security: []`, or be on {@link OPTIONAL_CREDENTIAL}.
 *
 * A guard call nested in a branch does not count, because it does not hold for
 * every request: inviting someone with MANAGE access refuses a token inside an
 * `if`, and the route still takes one for every other invitation.
 *
 * A helper imported from `src/lib` is not read for a pin, so one pinned in
 * one that is not on {@link COOKIE_ONLY_HELPERS} would read as "both". The last
 * case closes that: every place under `src/lib` that compares the transport
 * for inequality must be on that list or on {@link NOT_A_PIN} with its reason.
 *
 * Limits, stated: `getSession(…)` is not read as a pin, because the anonymous claim and health routes call
 * it only to see whether someone is signed in. The floors below are
 * what keep a matcher that stopped seeing the guards from passing quietly.
 *
 * Mutation check: drop `/api/tokens/measurements` from the cookie table in
 * `src/lib/openapi/routes/transport.ts` and the first case fails naming both
 * verbs; add a path the handlers do not restrict and the same case fails the
 * other way. Drop the `security: []` of `POST /api/auth/refresh` and it fails
 * naming that. Move `/api/auth/reproof` to the other cookie table there and
 * the scope case fails.
 */
import ts from "typescript";
import { describe, expect, it } from "vitest";

import { openApiPaths } from "@/lib/openapi/routes";
import { LISTED_TRANSPORT_PATHS } from "@/lib/openapi/routes/transport";
import {
  readSource,
  requireFloor,
  scanSourceMatches,
} from "./helpers/source-files";
import {
  reachedFunctions,
  routeVerbs,
  type RouteVerb,
} from "./helpers/route-handlers";

type Transport = "cookie" | "bearer" | "both" | "none";

/** The functions that resolve a caller, whatever module calls them. */
const AUTH_GUARD =
  /^(?:require(?:\w*Auth|RecentProof|FreshMfa\w*|Admin|PairedDevice)|validateSession(?:WithCreatedAt|FromCookieValue))$/;

/** Handlers that act on a credential when one is sent and ask for none. */
const OPTIONAL_CREDENTIAL: Readonly<Record<string, string>> = {
  "POST /api/auth/logout":
    "Ends whichever sign-in the request carries, so a client has to send it; without one it answers 200 too.",
};

const COOKIE_GUARD =
  /\brequire(?:Admin|CookieAuth)\(|\brequireFreshMfa\(|\bvalidateSession(?:WithCreatedAt|FromCookieValue)\(/;
const BEARER_GUARD = /\brequire(?:BearerAuth|PairedDevice)\(/;
/** A handler that reads the Authorization header itself and refuses without it. */
const BEARER_HEADER_REFUSAL = /^!\s*\w+\?\.startsWith\(\s*"Bearer "\s*\)$/;

/**
 * Imported helpers that refuse every non-cookie caller as their first act.
 * Each one is read below and must still open with that refusal.
 */
const COOKIE_ONLY_HELPERS: Readonly<Record<string, string>> = {
  admitDocumentSourceCaller: "src/lib/documents/sources/route-support.ts",
  admitFolderCaller: "src/lib/documents/folders/route-support.ts",
};

/** Files under `src/lib` that compare the transport and refuse nobody by it. */
const NOT_A_PIN: Readonly<Record<string, string>> = {
  "src/lib/health-connect/device-auth.ts":
    "requirePairedDevice(), read by name through BEARER_GUARD.",
  "src/lib/http/newer-names.ts":
    "Picks the rows an app can name; every caller is answered.",
  "src/lib/i18n/server-locale.ts":
    "Picks the language source; every caller is answered.",
  "src/lib/sharing/record-session-fence.ts":
    "The fence has nothing to compare for a Bearer caller and lets it pass.",
};

function statementsOf(node: ts.Node | undefined): readonly ts.Statement[] {
  if (!node) return [];
  const fn = ts.isVariableDeclaration(node) ? node.initializer : node;
  if (
    !fn ||
    !(
      ts.isArrowFunction(fn) ||
      ts.isFunctionExpression(fn) ||
      ts.isFunctionDeclaration(fn)
    ) ||
    !fn.body
  ) {
    return [];
  }
  if (ts.isBlock(fn.body)) return fn.body.statements;
  return [ts.factory.createExpressionStatement(fn.body)];
}

function transportOf(verb: RouteVerb): Transport {
  const entered = new Set<ts.Node>();
  const helperCall = new RegExp(
    `\\b(?:${Object.keys(COOKIE_ONLY_HELPERS).join("|")})\\(`,
  );

  const walk = (
    statements: readonly ts.Statement[],
    depth = 0,
  ): Transport | null => {
    for (const statement of statements) {
      if (ts.isTryStatement(statement)) {
        const found = walk(statement.tryBlock.statements, depth);
        if (found) return found;
        continue;
      }
      if (ts.isIfStatement(statement)) {
        const condition = statement.expression.getText(verb.sourceFile);
        if (/\bauthMethod\s*!==\s*"cookie"/.test(condition)) return "cookie";
        if (/\bauthMethod\s*!==\s*"bearer"/.test(condition)) return "bearer";
        if (depth === 0 && BEARER_HEADER_REFUSAL.test(condition)) {
          return "bearer";
        }
        continue;
      }
      // A synthesised statement (an expression-bodied arrow) has no position
      // of its own; its expression does.
      const text =
        statement.pos >= 0
          ? statement.getText(verb.sourceFile)
          : (statement as ts.ExpressionStatement).expression.getText(
              verb.sourceFile,
            );
      for (const [name, local] of verb.locals) {
        if (entered.has(local) || !new RegExp(`\\b${name}\\(`).test(text)) {
          continue;
        }
        entered.add(local);
        const found = walk(statementsOf(local), depth + 1);
        if (found) return found;
      }
      if (COOKIE_GUARD.test(text) || helperCall.test(text)) return "cookie";
      if (BEARER_GUARD.test(text)) return "bearer";
    }
    return null;
  };

  return (
    walk(statementsOf(verb.handler ?? undefined)) ??
    (resolvesCaller(verb) ? "both" : "none")
  );
}

/** The request wrapper: it reads who is calling to log it, and asks nobody. */
const isWrapper = (_name: string, file: string): boolean =>
  file === "src/lib/api-handler.ts" || file === "src/lib/idempotency.ts";

function resolvesCaller(verb: RouteVerb): boolean {
  return reachedFunctions(verb, isWrapper).some(({ name }) =>
    AUTH_GUARD.test(name),
  );
}

function declaredTransport(security: unknown): Transport {
  if (security === undefined) return "both";
  if (!Array.isArray(security) || security.length === 0) return "none";
  const schemes = security.flatMap((entry) => Object.keys(entry as object));
  if (schemes.length === 1 && schemes[0] === "cookieAuth") return "cookie";
  if (schemes.length === 1 && schemes[0] === "bearerAuth") return "bearer";
  return "both";
}

describe("each operation declares the transport its handler enforces", () => {
  const table = openApiPaths as Record<
    string,
    Record<
      string,
      | {
          security?: unknown;
          responses?: Record<string, { description?: string } | undefined>;
        }
      | undefined
    >
  >;
  const published = routeVerbs({ fileFloor: 300 }).filter(
    (verb) => table[verb.path]?.[verb.method.toLowerCase()] !== undefined,
  );
  const derived = published.map((verb) => ({
    verb,
    transport: transportOf(verb),
    declared: declaredTransport(
      table[verb.path]![verb.method.toLowerCase()]!.security,
    ),
  }));

  it("the handler and the contract agree on every published verb", () => {
    requireFloor(
      "cookie-only verbs",
      derived.filter((d) => d.transport === "cookie"),
      81,
    );
    requireFloor(
      "Bearer-only verbs",
      derived.filter((d) => d.transport === "bearer"),
      5,
    );

    requireFloor(
      "credential-free verbs",
      derived.filter((d) => d.transport === "none"),
      32,
    );

    const disagree = derived
      .filter(
        ({ verb, declared, transport }) =>
          declared !== transport &&
          !(`${verb.method} ${verb.path}` in OPTIONAL_CREDENTIAL),
      )
      .map(
        (d) =>
          `${d.verb.method} ${d.verb.path}: handler ${d.transport}, contract ${d.declared}`,
      );

    expect(
      disagree,
      "set the transport in src/lib/openapi/routes/transport.ts to what the handler enforces, or `security: []` on an operation that asks for no credential",
    ).toEqual([]);
  });

  it("an optional credential is still optional", () => {
    const settled = Object.keys(OPTIONAL_CREDENTIAL).filter(
      (operation) =>
        !derived.some(
          ({ verb, declared, transport }) =>
            `${verb.method} ${verb.path}` === operation &&
            transport === "none" &&
            declared === "both",
        ),
    );

    expect(settled).toEqual([]);
  });

  it("a token's scope is refused only where a handler checks it", () => {
    const wrong = derived
      .filter(({ verb }) => !verb.path.startsWith("/api/admin/"))
      .filter(({ verb }) => {
        const checks = reachedFunctions(verb, isWrapper).some(
          ({ node, sourceFile }) =>
            node.getText(sourceFile).includes("AUTH_ERROR_CODES.scope"),
        );
        const refusal =
          table[verb.path]![verb.method.toLowerCase()]!.responses?.["403"];
        const says =
          refusal?.description?.includes("auth.scope.insufficient") ?? false;
        return says !== checks;
      })
      .map(({ verb }) => `${verb.method} ${verb.path}`);

    expect(
      wrong,
      "a handler that reads the session alone belongs in SESSION_GATE in src/lib/openapi/routes/transport.ts, one that passes the general gate first in REFUSES_A_TOKEN",
    ).toEqual([]);
  });

  it("the transport table names published paths only", () => {
    const stale = LISTED_TRANSPORT_PATHS.filter((path) => !(path in table));

    expect(stale).toEqual([]);
  });

  it("each named helper still refuses a non-cookie caller first", () => {
    for (const [name, file] of Object.entries(COOKIE_ONLY_HELPERS)) {
      const source = readSource(file, `function ${name}(`);

      expect(source, `${name} in ${file}`).toMatch(
        new RegExp(
          `function ${name}\\([\\s\\S]*?\\)\\s*:[^{]*\\{\\s*if \\(\\w+\\.authMethod !== "cookie"\\)`,
        ),
      );
    }
  });

  it("no other helper under src/lib pins a transport unseen", () => {
    const comparing = scanSourceMatches(
      "src/lib",
      /\bauthMethod\s*!==\s*"(?:cookie|bearer)"/g,
      {
        fileFloor: 500,
        matchFloor: 5,
        include: (rel) => !rel.includes("__tests__/"),
        stripComments: true,
      },
    ).map((match) => `src/lib/${match.file}`);
    const named = new Set([
      ...Object.values(COOKIE_ONLY_HELPERS),
      ...Object.keys(NOT_A_PIN),
    ]);

    expect(
      [...new Set(comparing)].filter((file) => !named.has(file)),
      "add the helper to COOKIE_ONLY_HELPERS, or the file to NOT_A_PIN with its reason",
    ).toEqual([]);
    expect(
      [...named].filter((file) => !comparing.includes(file)),
      "these no longer compare the transport",
    ).toEqual([]);
  });
});
