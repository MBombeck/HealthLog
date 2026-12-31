/**
 * Structural guards on the sharing, guardian and actor-surface allowlists.
 *
 * `requireRecordAuth` is a declaration: this route may act on somebody else's
 * health record, at a named level and over a named section of it.
 * `requireGuardianAuth` is a narrower one: this route administers a record
 * belonging to somebody who cannot run their own, and is unreachable on every
 * other record at every grant level. `requireActorAuth` is the opposite
 * declaration: this route serves the caller's own account and keeps working
 * while the caller is acting as someone else. Which routes may say any of the
 * three is the single most security-sensitive list in the product, and it is a
 * judgement, not derived from anything a machine can check.
 *
 * v1.37.0 added the section column and the two newer literals. The column is
 * the one thing here a guard can do the least about, and the file says so at
 * {@link DelegableEntry}: a section transcribed wrongly into the literal agrees
 * perfectly with a call site transcribed wrongly the same way. The control is a
 * reader; the freeze is only what stops it drifting afterwards.
 *
 * That record is an argument on paper. This file is what makes it hold: the set
 * of route modules that actually reach each resolver has to equal a literal
 * written here, so every admission arrives as a diff a human reviewed rather
 * than as an import somebody added on a Friday.
 *
 * These are tripwires, not proofs. They cannot show a list is correct — only
 * that it has not changed without someone editing this file. A reviewer who
 * waves through a bad addition defeats every leg below, and no test substitutes
 * for that review.
 *
 * Two properties this file is built around, both learned the hard way:
 *
 *   1. **Every leg asserts its own matcher found something.** A matcher that
 *      matches nothing reports success, and this repository has shipped several
 *      of those — a resolver hidden behind a newline, a regex a variable slipped
 *      past, an absence asserted in a fixture that never held the thing. Legs
 *      (c) and (d) still expect an EMPTY offender set, so for them "found
 *      nothing" and "the list is correct" look identical from the outside.
 *      Each leg therefore pins a separate, non-empty count: the number of
 *      route modules SCANNED, or the number of files naming a symbol the leg
 *      depends on. Those counts are the evidence; the empty result is only the
 *      verdict. The delegable list itself was empty when this file was written
 *      and is not any more, which removes the trap from legs (a) and (b) but
 *      not from the ones below them — and legs (g) and (h) arrive with EMPTY
 *      literals of their own, so for those the trap is the whole condition of
 *      landing them early. Each carries the evidence its own matcher works:
 *      (g) shares `recordNeeds` with the large non-empty read set leg (e)
 *      measures, and (h) pins the declaration site as a guaranteed positive.
 *
 *   2. **AST decides, text only skips.** Membership is decided by parsing the
 *      module and reading its identifiers, so a comment explaining why a route
 *      is NOT delegable cannot enrol it, and an aliased import cannot hide one.
 *      A raw-substring test runs first, but only to skip files that cannot
 *      possibly match — the source text is a strict superset of the identifier
 *      set. `describe("the matchers see what they look for")` proves both
 *      halves of that sentence against synthetic modules, so the day a matcher
 *      stops matching is the day this file goes red rather than quiet.
 *
 * `acting-account-boundary-guard.test.ts` is the other half of this boundary
 * and stays as it is. It freezes who may touch the CARRIER — the session column
 * and the selector header — with a text matcher that deliberately does not
 * exempt comments, so a file merely naming the column in prose trips it. That
 * is argued at its own call site and it is the right direction to be wrong in
 * for an authorisation carrier. This file asks a different question of a
 * different set of symbols and answers it from the AST, because a route
 * explaining in a comment why it is NOT delegable is a thing worth writing.
 */
import { readdirSync } from "node:fs";
import { join, sep } from "node:path";

import ts from "typescript";
import { describe, expect, it } from "vitest";

import { GLP1_PLATEAU_RULE } from "@/components/insights/glp1-plateau-note";
import { isSharedRecordPathOpen } from "@/lib/navigation/shared-record";
import { PRESENCE_RULE } from "@/lib/queries/use-insights-presence";
import type {
  RecordRouteRule,
  RecordViewer,
} from "@/lib/sharing/record-page-surfaces";
import { ENTIRE_RECORD, SHARE_DOMAINS } from "@/lib/sharing/scope";
import type { ShareScope } from "@/lib/sharing/scope";

import { ADMITTED_MUTATING_HANDLERS } from "../../tests/fixtures/v137/sharing-matrix";
import { API_HANDLER, guardModuleOf } from "./helpers/auth-guards";
import { readSourceText, walkSourceFiles } from "./helpers/source-files";

const SRC = join(process.cwd(), "src");

/** The delegable declaration. Frozen by `DELEGABLE_ROUTES`. */
const RECORD_RESOLVER = "requireRecordAuth";
/** The actor-surface declaration. Frozen by `ACTOR_ROUTES`. */
const ACTOR_RESOLVER = "requireActorAuth";
/**
 * v1.37.0 — the guardian declaration. Frozen by `GUARDIAN_ROUTES`.
 *
 * A third declaration rather than a level on the second, because the routes it
 * admits are not health data at all: they are the record's settings,
 * integrations, notification routing, grant management, AI configuration,
 * export and deletion. Those are reachable on a managed profile, where there
 * is no self to reserve them for, and unreachable on an adult's record at
 * every grant level. Freezing them as their own list is what makes a route
 * moving between the two a diff somebody reviews.
 */
const GUARDIAN_RESOLVER = "requireGuardianAuth";

/**
 * The set of section names the production enum actually holds, imported rather
 * than restated.
 *
 * A copy of the vocabulary here would let the guard agree with a frozen domain
 * that no longer exists — the list would be internally consistent and would
 * have stopped describing the tree. Importing it means a renamed or removed
 * section fails the membership assertion below instead.
 */
const VALID_SCOPES: ReadonlySet<string> = new Set<string>([
  ...SHARE_DOMAINS,
  ENTIRE_RECORD,
]);

/**
 * The helpers that answer a question a delegate must never be able to reach:
 * "is this caller an admin", "has this caller just re-proven a second factor",
 * "is this caller here over a cookie". All three resolve through `getSession()`
 * and see the actor, never the owner — that is what
 * `acting-account-boundary-guard.test.ts` pins inside `lib/auth/guards/`.
 *
 * This file pins the other end. A handler that resolves a RECORD and then runs
 * one of these has put a role check and a substituted data scope in the same
 * module, and the next person to edit it has no way to tell which `user` they
 * are holding. `requireFreshMfaIfEnrolled` and `requireMfaManagementAuth` are
 * not listed separately: both are thin wrappers that call `requireFreshMfa` or
 * `requireCookieAuth`, so a module using either names one of these three too.
 */
const COOKIE_ONLY_HELPERS = [
  "requireAdmin",
  "requireFreshMfa",
  "requireCookieAuth",
] as const;

/**
 * Floors, not counts. The tree today holds 447 route modules (440 of them under
 * `app/api/`) and 2,338 source files, of which 236 route modules resolve auth
 * the ordinary way. These numbers exist so that a scan which collapses to a
 * handful of files — a changed enumeration, a moved `src`, a `cwd` that is not
 * the repo root — fails instead of agreeing with an empty allowlist. They sit
 * far below today's figures so ordinary churn never touches them.
 *
 * v1.37.0 — the bare-`requireAuth` floor came down from 250 to 200 because
 * that population SHRANK by seventy modules in one release: the MANAGE
 * perimeter moved them onto the record resolver. The floor is a "did the scan
 * happen" tripwire, not a budget, and leaving it above the real figure would
 * have made it fire on the change it was supposed to survive.
 */
const ROUTE_MODULE_FLOOR = 300;
const SOURCE_FILE_FLOOR = 1500;
const BARE_REQUIRE_AUTH_FLOOR = 200;

/* -------------------------------------------------------------------------- */
/* The file set                                                               */
/* -------------------------------------------------------------------------- */

/**
 * Every path under `src/`, as a `/`-joined relative string.
 *
 * A recursive `readdirSync` rather than a glob, and the difference is not
 * stylistic. `fs.globSync` skips dot-prefixed directories, so `app/**` silently
 * omits the three routes under `src/app/.well-known/` — three request handlers
 * that a glob-based sweep reports as if they did not exist. Leg (a) pins one of
 * them by name so this cannot quietly regress. Names only; nothing under
 * `generated/` is ever read.
 */
function allPaths(): string[] {
  return readdirSync(SRC, { recursive: true })
    .map((p) => String(p).split(sep).join("/"))
    .sort();
}

function nonTest(paths: string[]): string[] {
  return paths
    .filter((p) => !p.startsWith("generated/"))
    .filter((p) => !p.includes("__tests__"))
    .filter((p) => !p.endsWith(".test.ts") && !p.endsWith(".test.tsx"));
}

/**
 * Every request-handling module in the tree. `app/**` rather than `app/api/**`
 * on purpose: `app/mcp/route.ts` and the clinician share routes handle requests
 * too, and a resolver reached from one of those is exactly as interesting as
 * one reached from under `api/`.
 */
function routeModules(): string[] {
  return nonTest(
    allPaths().filter((p) => p.startsWith("app/") && p.endsWith("/route.ts")),
  );
}

/** Every non-test source file under `src/`, generated client excluded. */
function sourceFiles(): string[] {
  return nonTest(
    allPaths().filter((p) => p.endsWith(".ts") || p.endsWith(".tsx")),
  );
}

const textCache = new Map<string, string>();

function read(rel: string): string {
  const cached = textCache.get(rel);
  if (cached !== undefined) return cached;
  const text = readSourceText(join(SRC, rel));
  textCache.set(rel, text);
  return text;
}

/* -------------------------------------------------------------------------- */
/* The matcher                                                                */
/* -------------------------------------------------------------------------- */

/**
 * Every identifier in a module's parsed source.
 *
 * Identifiers only, which means: imports (including the original name of an
 * aliased one), calls, declarations, type references. Not comments, not string
 * literals. A route file may say in prose why it is not delegable without being
 * enrolled by saying so — the failure mode of a text matcher, and the reason
 * the plan asked for AST here.
 */
function identifiersIn(source: string, fileName: string): Set<string> {
  const parsed = ts.createSourceFile(
    fileName,
    source,
    ts.ScriptTarget.Latest,
    true,
    fileName.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const found = new Set<string>();
  const walk = (node: ts.Node): void => {
    if (ts.isIdentifier(node)) found.add(node.text);
    node.forEachChild(walk);
  };
  parsed.forEachChild(walk);
  return found;
}

const identifierCache = new Map<string, Set<string>>();

function identifiers(rel: string): Set<string> {
  const cached = identifierCache.get(rel);
  if (cached !== undefined) return cached;
  const found = identifiersIn(read(rel), rel);
  identifierCache.set(rel, found);
  return found;
}

/**
 * Does this module name `symbol` in code?
 *
 * The substring test runs first and decides nothing: it only skips files whose
 * raw text cannot contain the identifier, because the text is a strict superset
 * of the identifier set. Every candidate that survives it is decided by the
 * AST. Both halves are proved below against synthetic modules.
 */
function namesSymbol(rel: string, symbol: string): boolean {
  if (!read(rel).includes(symbol)) return false;
  return identifiers(rel).has(symbol);
}

function modulesNaming(files: readonly string[], symbol: string): string[] {
  return files.filter((rel) => namesSymbol(rel, symbol));
}

/* -------------------------------------------------------------------------- */
/* The call matcher: which symbol is called, and with what                    */
/* -------------------------------------------------------------------------- */

/**
 * One call site, with its callee resolved back to the ORIGINAL exported name
 * and its first argument, when that argument is a plain string literal.
 *
 * The membership matcher above answers "does this module name the symbol",
 * which is the right question for an allowlist and the wrong one for the write
 * leg: `requireRecordAuth("read")` and `requireRecordAuth("write")` name the
 * same identifier and mean opposite things. So this walks call expressions and
 * resolves the callee through the module's own import table — an aliased
 * import (`requireRecordAuth as resolveRecord`) and a namespace-qualified call
 * (`auth.requireRecordAuth`) both come back as `requireRecordAuth`, which is
 * the property that makes "the write set equals this literal" hold against a
 * module that renames its import.
 */
interface CallSite {
  /** The original exported name, after alias resolution. */
  name: string;
  /** The first argument when it is a string literal; null otherwise. */
  firstArg: string | null;
  /**
   * The second argument when it is a string literal; null otherwise.
   *
   * v1.37.0 — the domain leg turns on this and nothing else, and it carries
   * the same trap the need argument carried: a matcher that returned null for
   * every second argument would produce an empty resolved set, which agrees
   * with any frozen literal at all. The leg pins a non-zero count of resolved
   * domains for that reason, and the matcher's own proof below reads one
   * through a direct, an aliased and a namespaced call.
   */
  secondArg: string | null;
}

/** The literal text of an argument, or null when it is not a plain string. */
function literalArg(node: ts.Node | undefined): string | null {
  return node && ts.isStringLiteralLike(node) ? node.text : null;
}

function callSitesIn(source: string, fileName: string): CallSite[] {
  const parsed = ts.createSourceFile(
    fileName,
    source,
    ts.ScriptTarget.Latest,
    true,
    fileName.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );

  // local name -> original exported name, and the set of namespace imports.
  const aliases = new Map<string, string>();
  const namespaces = new Set<string>();
  parsed.forEachChild((node) => {
    if (!ts.isImportDeclaration(node)) return;
    const bindings = node.importClause?.namedBindings;
    if (!bindings) return;
    if (ts.isNamespaceImport(bindings)) {
      namespaces.add(bindings.name.text);
      return;
    }
    for (const spec of bindings.elements) {
      aliases.set(spec.name.text, (spec.propertyName ?? spec.name).text);
    }
  });

  const calls: CallSite[] = [];
  const walk = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      let name: string | null = null;
      if (ts.isIdentifier(callee)) {
        name = aliases.get(callee.text) ?? callee.text;
      } else if (
        ts.isPropertyAccessExpression(callee) &&
        ts.isIdentifier(callee.expression) &&
        namespaces.has(callee.expression.text)
      ) {
        name = callee.name.text;
      }
      if (name !== null) {
        calls.push({
          name,
          firstArg: literalArg(node.arguments[0]),
          secondArg: literalArg(node.arguments[1]),
        });
      }
    }
    node.forEachChild(walk);
  };
  parsed.forEachChild(walk);
  return calls;
}

const callCache = new Map<string, CallSite[]>();

function callSites(rel: string): CallSite[] {
  const cached = callCache.get(rel);
  if (cached !== undefined) return cached;
  const found = callSitesIn(read(rel), rel);
  callCache.set(rel, found);
  return found;
}

/**
 * Every call in this module that reaches the audit table through the Prisma
 * client instead of through `auditLog()`.
 *
 * Matched structurally: a call whose callee is `<something>.auditLog.<verb>`,
 * read off the property-access chain rather than off the file's text, so a
 * comment or a string discussing the old shape cannot produce a finding and a
 * call broken across lines cannot hide one. The delegated actor column is
 * stamped in exactly one place, so any client-level write against this table
 * is a row filed with no actor.
 */
const AUDIT_WRITE_VERBS = new Set([
  "create",
  "createMany",
  "createManyAndReturn",
  "upsert",
  "update",
  "updateMany",
]);

function directAuditWritesIn(source: string, fileName: string): string[] {
  const parsed = ts.createSourceFile(
    fileName,
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const found: string[] = [];
  const walk = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      if (
        ts.isPropertyAccessExpression(callee) &&
        AUDIT_WRITE_VERBS.has(callee.name.text) &&
        ts.isPropertyAccessExpression(callee.expression) &&
        callee.expression.name.text === "auditLog"
      ) {
        found.push(
          `${callee.expression.expression.getText()}.auditLog.${callee.name.text}`,
        );
      }
    }
    node.forEachChild(walk);
  };
  parsed.forEachChild(walk);
  return found;
}

/** Does this module call `symbol` anywhere, under any import name? */
function callsSymbol(rel: string, symbol: string): boolean {
  if (!read(rel).includes(symbol)) return false;
  return callSites(rel).some((c) => c.name === symbol);
}

/**
 * Route modules whose handler bodies live in service modules under `lib/`.
 *
 * The route keeps the resolver call, so the verb and membership legs read the
 * route alone. The legs about what a handler writes (the audit trail, the
 * tombstone, the overwrite and destruction details, the provenance a moved
 * dose keeps) ask the route AND the modules it hands the body to, because
 * that is where the rows are written now. A leg reading only the route would
 * go on passing for a reason that has nothing to do with the rule. Each
 * listed module has to be imported by its route (leg below), so an entry
 * cannot outlive the delegation it describes.
 */
const HANDLER_BODY_MODULES: Record<string, readonly string[]> = {
  "app/api/medications/route.ts": ["lib/medications/create-medication.ts"],
  "app/api/medications/[id]/route.ts": [
    "lib/medications/update-medication/update-medication.ts",
    "lib/medications/delete-medication.ts",
  ],
  "app/api/medications/[id]/intake/route.ts": [
    "lib/medications/record-intake/record-intake.ts",
  ],
  "app/api/medications/intake/route.ts": [
    "lib/medications/update-intake-status/admission.ts",
    "lib/medications/update-intake-status/update-intake-status.ts",
  ],
  "app/api/medications/[id]/intake/[eventId]/route.ts": [
    "lib/medications/update-intake-event.ts",
    "lib/medications/delete-intake-event.ts",
  ],
  // #1403 — the vault upload stores through the shared ingest, which files
  // `documents.inbound.store`.
  "app/api/documents/inbound/route.ts": ["lib/documents/ingest.ts"],
  // The document AI routes file their rows where the read finishes, in the
  // run module the route and the background worker share.
  "app/api/documents/inbound/[id]/extract/route.ts": [
    "lib/documents/ai-runs/extract-run.ts",
  ],
  "app/api/documents/inbound/[id]/suggest/route.ts": [
    "lib/documents/ai-runs/suggest-run.ts",
  ],
  "app/api/documents/inbound/[id]/index/route.ts": [
    "lib/documents/ai-runs/index-run.ts",
  ],
};

/** The route and the service modules carrying its handler bodies. */
function handlerModules(rel: string): string[] {
  return [rel, ...(HANDLER_BODY_MODULES[rel] ?? [])];
}

function handlerCallsSymbol(rel: string, symbol: string): boolean {
  return handlerModules(rel).some((m) => callsSymbol(m, symbol));
}

function handlerIdentifiers(rel: string): Set<string> {
  return new Set(handlerModules(rel).flatMap((m) => [...identifiers(m)]));
}

function handlerAuditDetailKeys(rel: string): string[][] {
  return handlerModules(rel).flatMap((m) => auditDetailKeysIn(m));
}

function handlerDirectAuditWrites(rel: string): string[] {
  return handlerModules(rel).flatMap((m) => directAuditWritesIn(read(m), m));
}

function handlerText(rel: string): string {
  return handlerModules(rel).map(read).join("\n");
}

/**
 * v1.37.0 — the exported HTTP verbs whose bodies reach the record resolver at
 * a given level.
 *
 * The membership matchers above answer "does this MODULE manage", which is the
 * right question for the frozen list and the wrong one for two conditions the
 * classification attached to VERBS. A module can hold a delegable read arm and
 * a MANAGE mutation, and "does the module call `auditLog`" is a question about
 * the file while "does the destructive arm file a row" is a question about the
 * handler. This resolves the export each call sits under, so the legs below
 * can ask the second one.
 *
 * Same alias resolution as `callSitesIn`: an aliased or namespace-qualified
 * import comes back under its original name. The verb names are the Next.js
 * route contract, so the set is closed and a helper function that happens to
 * call the resolver is not mistaken for a handler.
 */
const HTTP_VERB_EXPORTS = new Set([
  "GET",
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
  "HEAD",
  "OPTIONS",
]);

/** The non-safe verbs: the ones that can destroy or rewrite. */
const MUTATING_VERBS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

function resolverVerbsIn(rel: string, need: string): string[] {
  if (!read(rel).includes(RECORD_RESOLVER)) return [];
  const source = read(rel);
  const parsed = ts.createSourceFile(
    rel,
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );

  const aliases = new Map<string, string>();
  const namespaces = new Set<string>();
  parsed.forEachChild((node) => {
    if (!ts.isImportDeclaration(node)) return;
    const bindings = node.importClause?.namedBindings;
    if (!bindings) return;
    if (ts.isNamespaceImport(bindings)) {
      namespaces.add(bindings.name.text);
      return;
    }
    for (const spec of bindings.elements) {
      aliases.set(spec.name.text, (spec.propertyName ?? spec.name).text);
    }
  });

  // Module-level functions the handlers delegate to. Several routes export
  // `apiHandler(withIdempotency(postThing))` and resolve the record inside
  // `postThing`, so a walk that stopped at the export's own subtree would
  // report "declares nothing" for a route that plainly declares something.
  const localFunctions = new Map<string, ts.FunctionDeclaration>();
  parsed.forEachChild((node) => {
    if (ts.isFunctionDeclaration(node) && node.name) {
      localFunctions.set(node.name.text, node);
    }
  });

  const declares = (subtree: ts.Node, seen = new Set<string>()): boolean => {
    let found = false;
    const walk = (node: ts.Node): void => {
      if (found) return;
      if (ts.isIdentifier(node) && localFunctions.has(node.text)) {
        if (!seen.has(node.text)) {
          seen.add(node.text);
          if (declares(localFunctions.get(node.text) as ts.Node, seen)) {
            found = true;
            return;
          }
        }
      }
      if (ts.isCallExpression(node)) {
        const callee = node.expression;
        let name: string | null = null;
        if (ts.isIdentifier(callee)) {
          name = aliases.get(callee.text) ?? callee.text;
        } else if (
          ts.isPropertyAccessExpression(callee) &&
          ts.isIdentifier(callee.expression) &&
          namespaces.has(callee.expression.text)
        ) {
          name = callee.name.text;
        }
        if (
          name === RECORD_RESOLVER &&
          literalArg(node.arguments[0]) === need
        ) {
          found = true;
          return;
        }
      }
      node.forEachChild(walk);
    };
    subtree.forEachChild(walk);
    return found;
  };

  const verbs: string[] = [];
  parsed.forEachChild((node) => {
    if (ts.isVariableStatement(node)) {
      const exported = node.modifiers?.some(
        (m) => m.kind === ts.SyntaxKind.ExportKeyword,
      );
      if (!exported) return;
      for (const decl of node.declarationList.declarations) {
        if (!ts.isIdentifier(decl.name)) continue;
        if (!HTTP_VERB_EXPORTS.has(decl.name.text)) continue;
        if (declares(decl)) verbs.push(decl.name.text);
      }
      return;
    }
    if (ts.isFunctionDeclaration(node) && node.name) {
      const exported = node.modifiers?.some(
        (m) => m.kind === ts.SyntaxKind.ExportKeyword,
      );
      if (!exported || !HTTP_VERB_EXPORTS.has(node.name.text)) return;
      if (declares(node)) verbs.push(node.name.text);
    }
  });
  return verbs.sort();
}

/**
 * The keys of every `details` object literal this module passes to
 * `auditLog()`.
 *
 * Read structurally, so the keys the reviewer can see at the call site are the
 * ones the assertion is made against. Nested literals count — a conditional
 * spread is the shape a route uses when a fact only exists on one branch, and
 * the alternative (filing the key with a null on every request) is worse than
 * the widening: absence should read as absence on the wire.
 */
function auditDetailKeysIn(rel: string): string[][] {
  if (!read(rel).includes("auditLog")) return [];
  const parsed = ts.createSourceFile(
    rel,
    read(rel),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const found: string[][] = [];
  const walk = (node: ts.Node): void => {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "auditLog" &&
      node.arguments[1] !== undefined &&
      ts.isObjectLiteralExpression(node.arguments[1])
    ) {
      for (const prop of node.arguments[1].properties) {
        if (
          ts.isPropertyAssignment(prop) &&
          ts.isIdentifier(prop.name) &&
          prop.name.text === "details" &&
          ts.isObjectLiteralExpression(prop.initializer)
        ) {
          const keys: string[] = [];
          const collect = (inner: ts.Node): void => {
            if (ts.isPropertyAssignment(inner) && ts.isIdentifier(inner.name)) {
              keys.push(inner.name.text);
            }
            if (ts.isShorthandPropertyAssignment(inner)) {
              keys.push(inner.name.text);
            }
            inner.forEachChild(collect);
          };
          collect(prop.initializer);
          found.push(keys);
        }
      }
    }
    node.forEachChild(walk);
  };
  parsed.forEachChild(walk);
  return found;
}

/** The bucket-key expressions this module passes to a rate limiter. */
const RATE_LIMITERS = new Set([
  "checkRateLimit",
  "checkAuthSurfaceRateLimit",
  "checkImportRateLimit",
]);

function rateLimitKeysIn(rel: string): string[] {
  const source = read(rel);
  if (![...RATE_LIMITERS].some((name) => source.includes(name))) return [];
  const parsed = ts.createSourceFile(
    rel,
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const keys: string[] = [];
  const walk = (node: ts.Node): void => {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      RATE_LIMITERS.has(node.expression.text) &&
      node.arguments[0] !== undefined
    ) {
      keys.push(node.arguments[0].getText(parsed));
    }
    node.forEachChild(walk);
  };
  parsed.forEachChild(walk);
  return keys;
}

/**
 * v1.37.0 — the two MANAGE members whose reconstruction is real and is not
 * shaped like C3's helper. Frozen with their reason lines, for the same reason
 * every other exception in this file is: an unnamed exception is a hole, and a
 * named one is a decision somebody has to re-read to widen.
 *
 * The values are the audit-detail keys that DO the reconstructing, asserted by
 * the leg below, so an exception cannot survive the deletion of the thing it
 * excuses.
 */
const MANAGE_RECONSTRUCTION_BY_HAND: Record<
  string,
  { keys: readonly string[]; why: string }
> = {
  "app/api/medications/[id]/side-effects/[logId]/route.ts": {
    keys: ["entry", "severity", "occurredAt"],
    why: "A hard delete whose audit row already reconstructed the destroyed thing before this release — the only place the tree did §7.5 correctly on its own. It stays as it is rather than being re-routed through the C3 helper, because the helper would add nothing and the one defect here is the opposite one: `entry` is encrypted on the row and is held in the audit row as plaintext. That duplication is pre-existing, is named in the classification, and is not made worse by admitting the verb.",
  },
  "app/api/illness/episodes/[id]/day-logs/route.ts": {
    keys: ["date", "previousSymptoms", "revived"],
    why: "C3 in this domain's shape, and the shape is why the helper does not fit: nothing is deleted. The upsert's UPDATE branch forces `deletedAt: null` — reviving a day the owner removed — and replaces that day's symptom links wholesale. What has to survive is therefore the date, the symptom set that was there, and the revival, none of which is a destroyed ROW with an id.",
  },
};

/** The MANAGE modules carrying a given condition tag. */
function manageModulesWith(tag: ConditionTag): string[] {
  return Object.entries(DELEGABLE_MANAGE_ROUTES)
    .filter(([, entry]) => entry.conditions.includes(tag))
    .map(([rel]) => rel)
    .sort();
}

/** The `GrantNeed` literals this module passes to the record resolver. */
function recordNeeds(rel: string): Set<string> {
  if (!read(rel).includes(RECORD_RESOLVER)) return new Set();
  return new Set(
    callSites(rel)
      .filter((c) => c.name === RECORD_RESOLVER && c.firstArg !== null)
      .map((c) => c.firstArg as string),
  );
}

/**
 * The `ShareScope` literals this module passes to the record resolver.
 *
 * A SET, not a value, because the question the leg asks is "do this module's
 * call sites agree with each other and with the frozen entry" — and a module
 * whose GET says `medications` while its POST says `labs` is a defect that
 * looks like nothing at runtime until a scoped delegate reads the wrong
 * section. A set of size other than one is that defect.
 */
function recordDomains(rel: string): Set<string> {
  if (!read(rel).includes(RECORD_RESOLVER)) return new Set();
  return new Set(
    callSites(rel)
      .filter((c) => c.name === RECORD_RESOLVER && c.secondArg !== null)
      .map((c) => c.secondArg as string),
  );
}

/**
 * The source text of one top-level exported function, braces included.
 *
 * Bounded by the parser rather than by an index-of on the next `export`: a
 * slice that ran to the end of the file would let a symbol appearing anywhere
 * below satisfy an assertion about this function's body, which is the shape of
 * "a check that cannot fail".
 */
function functionSource(rel: string, name: string): string {
  const text = read(rel);
  const parsed = ts.createSourceFile(
    rel,
    text,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  let found = "";
  parsed.forEachChild((node) => {
    if (!ts.isFunctionDeclaration(node) || node.name?.text !== name) return;
    found = text.slice(node.getStart(parsed), node.getEnd());
  });
  return found;
}

/** Names a module re-exports with `export { … } from "…"`. */
function reexportedNames(rel: string): string[] {
  const parsed = ts.createSourceFile(
    rel,
    read(rel),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const names: string[] = [];
  parsed.forEachChild((node) => {
    if (!ts.isExportDeclaration(node) || !node.moduleSpecifier) return;
    const clause = node.exportClause;
    if (!clause || !ts.isNamedExports(clause)) return;
    for (const spec of clause.elements) names.push(spec.name.text);
  });
  return names;
}

/** Names of the top-level functions a module exports. */
function exportedFunctionNames(rel: string): string[] {
  const parsed = ts.createSourceFile(
    rel,
    read(rel),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const names: string[] = [];
  parsed.forEachChild((node) => {
    if (!ts.isFunctionDeclaration(node) || !node.name) return;
    const exported = node.modifiers?.some(
      (m) => m.kind === ts.SyntaxKind.ExportKeyword,
    );
    if (exported) names.push(node.name.text);
  });
  return names;
}

/* -------------------------------------------------------------------------- */
/* The frozen lists                                                           */
/* -------------------------------------------------------------------------- */

/**
 * One frozen admission: which section of the record the module touches, and
 * why a delegate reaching it cannot extend their own reach.
 *
 * v1.37.0 added `domain`. The reason lines already said the section in prose —
 * "the record's readings", "the medications family" — and the field is what
 * makes that sentence machine-checkable against the call site. It is the
 * single most review-sensitive column in this file and the one a guard can do
 * the least about: a domain transcribed wrongly here agrees with a call site
 * transcribed wrongly the same way, and the result is a delegate scoped to one
 * section quietly reading another, which looks like nothing from the outside.
 * The control is a reader comparing this column against the design's
 * clustering table in one sitting; the guard only freezes what that reader
 * agreed to.
 */
interface DelegableEntry {
  /** The section this module's `requireRecordAuth` calls declare. */
  domain: ShareScope;
  /** Why a delegate reaching it cannot extend their own reach. */
  why: string;
}

/**
 * v1.37.0 — the conditions a MANAGE admission was granted on.
 *
 * The classification pass admitted several verbs only WITH a named condition:
 * an actor-keyed rate bucket, an audit row that says what was destroyed, a
 * suppressed generation enqueue. A tag here is not a note — it is the half of
 * the admission that lives in code, and the legs below check the code carries
 * it. A verb whose condition is not implemented is a verb that was refused.
 *
 *   * **C1** the rate bucket keys on the ACTOR.
 *   * **C2** actor-facing strings resolve to the ACTOR's locale.
 *   * **C3** a hard delete files what it destroyed: model, id, label, date.
 *   * **C4** an overwrite files the field family and the previous scalars.
 *   * **C5** the delegated path enqueues no generation.
 *   * **C6** the delegated arm refuses the sync client's `externalId`.
 *   * **C7** a schedule replacement files the cadence and the slots it took.
 *   * **C8** a re-created row keeps the original's provenance.
 *   * **C9** work that outlives the request is joined by id to an
 *     actor-stamped audit row.
 */
type ConditionTag =
  "C1" | "C2" | "C3" | "C4" | "C5" | "C6" | "C7" | "C8" | "C9";

/** One frozen MANAGE admission: its section, its conditions, and its reason. */
interface ManageEntry extends DelegableEntry {
  /** The conditions this admission was granted on. Empty is a real answer. */
  conditions: readonly ConditionTag[];
}

/**
 * Route modules permitted to act on a record that may not be the caller's.
 *
 * Every member carries a line in the classification record that says why it
 * may. A route absent from that record cannot enter this list.
 *
 * The value is the reason, in one line, in the maintainer's words. Not the
 * route's description — the argument for why a delegate reading or writing
 * through it cannot extend their own reach.
 *
 * Note what a member means: the MODULE reaches the resolver. Until v1.36.x
 * that was the GET arm alone in every case; eleven of these files now also
 * reach it from a POST arm, and those eleven are frozen a second time in
 * {@link DELEGABLE_WRITE_ROUTES} with their own leg below. Membership here is
 * therefore necessary and not sufficient for a delegable write: a file can sit
 * in this list and still refuse every mutation, which is what the other
 * forty-one do. Any write arm not named in the write literal is a diff two
 * lists have to agree on.
 */
const DELEGABLE_ROUTES: Record<string, DelegableEntry> = {
  "app/api/measurements/route.ts": {
    domain: "measurements",
    why: "The record's readings. The GET returns values, units, timestamps and notes scoped `userId: user.id`; the POST arms are delegable writes (see the write literal) and the PUT / DELETE beside them are not. The POST additionally names a Bearer scope, so a narrow third-party ingest token reaches it — the two declarations do not compound: a scoped credential naming any record but its owner's is refused before a grant is read, so this route is delegable for a session and single-record for that token.",
  },
  "app/api/measurements/[id]/route.ts": {
    domain: "measurements",
    why: "One reading of the record, fetched by id and guarded against the resolved user before it is serialised. The PUT and DELETE beside it keep `requireAuth()`.",
  },
  "app/api/measurements/series/route.ts": {
    domain: "measurements",
    why: "A chart series over the record's own readings. Every `where` and every raw-SQL predicate binds the resolved user id; the route holds no write arm at all.",
  },
  "app/api/measurements/series-batch/route.ts": {
    domain: "measurements",
    why: "The multi-type form of the same series read, delegating to `readSeriesBatch(user.id, …)`. Nothing but the resolved id reaches the query.",
  },
  "app/api/measurements/blood-pressure/time-of-day/route.ts": {
    domain: "measurements",
    why: "The record's blood-pressure readings averaged by part of the day. The series read and the pulse lookup both bind the resolved user id, the hours are read in the record's own zone, and the route holds no write arm.",
  },
  "app/api/measurements/blood-pressure/home-week/route.ts": {
    domain: "measurements",
    why: "The record's guided blood pressure week, worked out from its own readings. It names no medicine, so a measurements-only grant sees none; the start is the manage arm below.",
  },
  "app/api/measurements/blood-pressure/home-week/[id]/cancel/route.ts": {
    domain: "measurements",
    why: "Ending the record's blood pressure week early. Reached only through this module's MANAGE arm; the argument for admitting it is the manage literal's reason line, and the entry here is what leg (a) freezes and leg (f) checks the section against.",
  },
  "app/api/measurement-reminders/route.ts": {
    domain: "measurements",
    why: "The record's own reminder schedule — what the owner asked to be reminded of, not a notification channel or a device. The GET reads `userId: user.id`; creating a reminder stays on `requireAuth()`.",
  },
  "app/api/measurement-reminders/recommendations/route.ts": {
    domain: "measurements",
    why: "The officially recommended check-ups that apply to the record, listed under its reminders. Which ones apply follows from the health background, so a grant without that section gets an empty answer.",
  },
  "app/api/measurement-reminders/[id]/route.ts": {
    domain: "measurements",
    why: "One reminder of the record, fetched by id then guarded against the resolved user. The PUT and DELETE keep `requireAuth()`.",
  },
  "app/api/labs/route.ts": {
    domain: "labs",
    why: "The record's lab results. The only nested include is the biomarker's own reference range — no third party, no credential. Creating a result is a delegable write; editing and deleting one are not.",
  },
  "app/api/labs/[id]/route.ts": {
    domain: "labs",
    why: "One lab result of the record, fetched by id then guarded against the resolved user before anything is serialised.",
  },
  "app/api/imaging/route.ts": {
    domain: "labs",
    why: "The record's imaging exams, and recording one. A finding read beside the lab results. The filed documents are read through the exam's own link rows, both ends narrowed to the resolved user, and their names are withheld from a grant that does not reach the vault. The create arm is a delegable write.",
  },
  "app/api/imaging/[id]/route.ts": {
    domain: "labs",
    why: "One imaging exam of the record, fetch-then-guard against the resolved user; another record's id is a 404.",
  },
  "app/api/labs/overview/route.ts": {
    domain: "labs",
    why: "The Labs list's per-marker overview of the record: the newest reading of each biomarker, its count and a short trend. The same rows and the same biomarker include as `GET /api/labs`, grouped server-side; read only. The category order it applies comes from the caller's own list layout, never the owner's, so it reveals nothing about the record.",
  },
  "app/api/biomarkers/route.ts": {
    domain: "labs",
    why: "The record's biomarker catalogue: the analytes this account tracks and the ranges it tracks them against. Adding a marker is a delegable write; the PUT and DELETE on the sibling route are manage-level.",
  },
  "app/api/biomarkers/[id]/route.ts": {
    domain: "labs",
    why: "One biomarker of the record, fetch-then-guard against the resolved user.",
  },
  "app/api/biomarkers/[id]/series/route.ts": {
    domain: "labs",
    why: "One marker's lab line (#1342), the timeline's `labSeries` for that marker: the marker is looked up under the resolved user, and the report behind a point is named only when the grant also covers documents. Read only.",
  },
  "app/api/biomarkers/[id]/merge/route.ts": {
    domain: "labs",
    why: "Merging markers of the record into one (v1.43): every read and write is narrowed to the resolved user, and the sources must be that record's markers.",
  },
  "app/api/allergies/route.ts": {
    domain: "profile",
    why: "The record's allergy list — the single most useful thing a caregiver can read, and a plain list of the owner's own rows. The POST beside it is NOT delegable and is deliberately absent from the write literal below: the only surface that posts to it lives under `/settings`, which a switch closes, so admitting the write would freeze a permission ahead of any caller for it. The route comment carries the argument.",
  },
  "app/api/allergies/[id]/route.ts": {
    domain: "profile",
    why: "One allergy of the record, fetch-then-guard against the resolved user.",
  },
  "app/api/family-history/route.ts": {
    domain: "profile",
    why: "The record's family history. The payload describes the owner's relatives, so it is the one admitted read where third-party health information is present by design rather than by accident; a caregiver reading it is the use the feature exists for, and the row is stored as the owner's. Its POST is not delegable, for the reason its allergy sibling gives plus one of its own — see the route comment.",
  },
  "app/api/family-history/[id]/route.ts": {
    domain: "profile",
    why: "One family-history entry of the record, fetch-then-guard against the resolved user.",
  },
  "app/api/mental-health/assessments/route.ts": {
    domain: "mind",
    why: "The record's screener history. The module gate resolves against the record, so a delegate sees the surface only where the owner switched it on; the rate limit on the POST arm is untouched and that arm still refuses under a switch.",
  },
  "app/api/mental-health/assessments/[id]/route.ts": {
    domain: "mind",
    why: "One administration of the record, fetch-then-guard against the resolved user, WITH its decrypted per-item answers. Admitted at the same level as the list beside it deliberately: the mind read grant already serves the mood diary's decrypted prose and the list already publishes the item-9 flag, so the per-item values sit inside what the domain shows, not beyond it. The route comment carries the argument; the module gate resolves against the record like the sibling.",
  },
  "app/api/mental-health/wording/route.ts": {
    domain: "mind",
    why: "The questionnaire text a check-in on the record is answered from. Reference data the record's module gate opens, admitted beside the history because a manager who may file a check-in needs its questions; nothing of the record itself.",
  },
  "app/api/anamnesis/facts/route.ts": {
    domain: "profile",
    why: "The record's health-profile facts, read through `readHealthProfileFacts(user.id)`. The module holds write helpers, and the GET calls none of them.",
  },
  "app/api/anamnesis/life-circumstances/route.ts": {
    domain: "profile",
    why: "The record's life circumstances (v1.43), the structured sibling of the facts above and under the same `profile` grant. Read-only: the section switches and confirmations are written through their own owner-only routes; AUDIT-C through the manage-level pair below.",
  },
  "app/api/anamnesis/audit-c/route.ts": {
    domain: "profile",
    why: "Recording an AUDIT-C (v1.43) into the record, the alcohol section of the life circumstances. Reached only through its MANAGE arm, the level allergies and family history are written at; the entry is scored on the server against the record's profile.",
  },
  "app/api/anamnesis/audit-c/[id]/route.ts": {
    domain: "profile",
    why: "Removing one AUDIT-C entry of the record, scoped `userId: user.id` and `instrument: AUDIT_C` in the guarded update, so a foreign id or a screener id is a 404. Reached only through its MANAGE arm.",
  },
  "app/api/profile/summary/route.ts": {
    domain: "profile",
    why: "The bounded shared profile read combines only the record's allergies, family history, and current lifestyle facts. It carries no settings, AI configuration, mutations, or encrypted free text.",
  },
  "app/api/mood-entries/route.ts": {
    domain: "mind",
    why: "The record's mood entries. The nested include is the tag vocabulary — a key and a kind, no identifiers. Note that `GET /api/mood/tags` is refused and stays refused: it pulls the owner's tag LAYOUT, which is a presentation preference and belongs to the person, not the record.",
  },
  "app/api/mood/linked-context/route.ts": {
    domain: "record",
    why: "What the sleep, activity, vitals and illness modules already hold for one of the record's days, read-only. It is reached from a mood surface and it is NOT a mind read: the payload is sleep minutes, steps, active energy, resting heart rate, heart-rate variability and an illness day-log with its symptom keys. Declared `mind` it let a mood-only delegate walk arbitrary dates and read two sections the owner had declined to share, with no entry needing to exist for the date. Admitted on the whole-record grant only, like the other cross-section reads; a scoped grant is refused rather than served a filtered day.",
  },
  "app/api/mood/prognosis/route.ts": {
    domain: "record",
    why: "The day's two readings — the record's own rating and what its past days imply — read-only. It is NOT a mind read: the fit takes the day's context AND the sleep, activity and recovery figures the owning modules hold, and the payload names the features that carried weight, so a reader sees that sleep or steps or resting heart rate mattered on a given day. Declared `mind` it would hand a mood-only delegate a derived view of sections the owner declined to share. Admitted on the whole-record grant only, like the linked-day read beside it; a scoped grant is refused rather than served a filtered contribution list, which would falsely read as \"the model weighted only the mood fields\".",
  },
  "app/api/mood-entries/[id]/route.ts": {
    domain: "mind",
    why: "One mood entry of the record, fetch-then-guard against the resolved user.",
  },
  "app/api/custom-metrics/route.ts": {
    domain: "measurements",
    why: "The record's own metric definitions and their latest values. Every `where` carries the resolved user id.",
  },
  "app/api/custom-metrics/[id]/route.ts": {
    domain: "measurements",
    why: "One custom metric of the record, scoped by the resolved user id in the query itself.",
  },
  "app/api/custom-metrics/[id]/entries/route.ts": {
    domain: "measurements",
    why: "The entries of one custom metric, reached only after the metric itself resolves under the record's user id — the ownership hop runs before the entry query. The READ arm only: the POST left the write literal below in v1.36.x for the reason its allergy and family-history siblings did, and the route comment carries the argument.",
  },
  "app/api/personal-records/route.ts": {
    domain: "measurements",
    why: "The record's personal bests, `where: { userId: user.id }`. Nothing else in the file.",
  },
  "app/api/sleep/night/route.ts": {
    domain: "measurements",
    why: "The record's hypnogram. Read-only, module-gated on the record, no write of any kind on the path.",
  },
  "app/api/sleep/rating/route.ts": {
    domain: "measurements",
    why: "The record's own rating of one night (v1.51): PUT one `SLEEP_QUALITY_SELF` row keyed `sleep-rating:<day>` under the resolved user id, gated on the record's sleep module. Nothing else in the file.",
  },
  "app/api/sleep/rhythm/route.ts": {
    domain: "measurements",
    why: "The record's sleep rhythm, built from `buildSleepRhythm(user.id)` and gated on the record's sleep module.",
  },
  "app/api/nutrients/catalog/route.ts": {
    domain: "measurements",
    why: "The nutrient catalogue as the composition form reads it (v1.43): codes, units and upper limits, labels in the record's language. Reference data the record's module gate opens; nothing of the record itself.",
  },
  "app/api/nutrients/route.ts": {
    domain: "measurements",
    why: "The record's nutrient overview. It reads the last ingest audit row to date the data — integration-adjacent metadata, and no credential, endpoint or token crosses the wire.",
  },
  "app/api/nutrients/daily/route.ts": {
    domain: "measurements",
    why: "One nutrient's daily series over the record, scoped by the resolved user id.",
  },
  "app/api/nutrition/meals/route.ts": {
    domain: "measurements",
    why: "The record's meals in a window, scoped by the resolved user id. The name is opened for the reader; nothing beyond the meal rows.",
  },
  "app/api/screen-time/route.ts": {
    domain: "measurements",
    why: "The record's screen-time days, scoped by the resolved user id: the day figures and the minutes per app category. The per-app names are served only when the actor is the record's owner, never to someone reading a shared record.",
  },
  "app/api/nutrition/meals/[id]/after/route.ts": {
    domain: "measurements",
    why: 'Readings after one of the record\'s meals: its pulse, its glucose while that module is on, all read for the resolved user id; its symptoms only while the illness module is on AND the grant opens the illness section (`actingDomainVisibility(…)("illness")`), else none. Arithmetic only, no generation.',
  },
  "app/api/nutrients/energy-balance/route.ts": {
    domain: "measurements",
    why: "The record's daily energy balance, read-only: its intake and energy readings plus the profile height, birth date and sex the resting estimate needs, all read for the resolved user id.",
  },
  "app/api/encounters/route.ts": {
    domain: "profile",
    why: "The record's visits — what happened at a practice and what is booked. Record content in the same sense as the allergies and family history already under this domain: it names no credential, no integration and no notification channel. Carries the honest cost of that classification, which is that a delegate granted `profile` for allergies also sees the visit list; the consent copy names visits for exactly this reason. The create arm is a delegable write.",
  },
  "app/api/encounters/[id]/route.ts": {
    domain: "profile",
    why: "One visit of the record, fetch-then-guard against the resolved user. The links it resolves are read through the link service, which narrows both ends to the same resolved id.",
  },
  "app/api/encounters/procedures/route.ts": {
    domain: "profile",
    why: "The record's procedure and surgery history: the visits of kind PROCEDURE that happened, searched by body site. The same rows the visit list serves, read one way, so it sits under the same domain and level; the search runs over the resolved user's own rows after the decrypt and cannot address anyone else's.",
  },
  "app/api/body-sites/route.ts": {
    domain: "profile",
    why: "The body sites the record holds and, for a picked one, the procedures and conditions filed there. It starts from the visits, so it sits in their section and level. Conditions join only when the grant also covers illness and the record has the module on; otherwise the condition table is not read, and a procedure's links into a section the grant does not cover come back as unlabelled placeholders. Matching runs over the resolved user's own rows after the decrypt.",
  },
  "app/api/encounters/suggest/route.ts": {
    domain: "profile",
    why: "Which of the record's visits a document or lab panel dated around a given day belongs to. A read over the same rows the visit list serves, reduced to a verdict — the caller learns nothing about the record it could not learn from the list itself, and the anchor it passes is a date rather than an id, so it cannot address a row.",
  },
  "app/api/treatment-series/route.ts": {
    domain: "profile",
    why: "The record's treatment series, courses of several visits, and starting one. They group the visits under this domain, so they sit with them; the condition each names comes back as an unlabelled placeholder when the grant does not cover illness. The create arm is a delegable write.",
  },
  "app/api/treatment-series/[id]/route.ts": {
    domain: "profile",
    why: "One treatment series of the record with its sessions, fetch-then-guard against the resolved user. The sessions are the record's own visits, read for the same id.",
  },
  "app/api/vaccinations/route.ts": {
    domain: "profile",
    why: "The record's immunization history. Health background in the same sense as the allergies and the visits already under this domain: it names no credential, no integration and no notification channel. It carries the same honest cost as those two, which is that a delegate granted `profile` to read an allergy list also sees every dose the person has had; the consent copy names the immunization history for exactly this reason. The create arm is a delegable write.",
  },
  "app/api/vaccinations/[id]/route.ts": {
    domain: "profile",
    why: "One dose of the record, fetch-then-guard against the resolved user. The pages it resolves are read through the link service, which narrows both ends to the same resolved id, and their names are withheld from a grant that does not reach the vault — the filename of a scanned page is itself the sensitive part.",
  },
  "app/api/vaccinations/[id]/booster/route.ts": {
    domain: "profile",
    why: "Arming the booster reminder a logged dose suggests. The antigen is read from the dose's own catalogue entry server-side, never from the body, so a delegate cannot key a reminder onto an antigen the dose does not contain, and the reminder is minted under the RECORD — it is the owner's booster plan and the owner's phone it rings, which is correct even when a helper transcribes the Impfpass.",
  },
  "app/api/vaccinations/suggest/route.ts": {
    domain: "profile",
    why: "Which of the record's doses a scanned page dated around a given day belongs to. A read over the same rows the immunization list serves, reduced to a verdict — the caller learns nothing it could not learn from the list itself, and the anchor it passes is a date rather than an id, so it cannot address a row.",
  },
  "app/api/vaccinations/custom/route.ts": {
    domain: "profile",
    why: "The record's own vaccine definitions: a name, the antigens from the catalogue's closed list, a series length and a booster interval. Part of the immunization history the dose list already shows a `profile` grant, and it names no credential, no integration and no notification channel. Every row is read and written under the resolved user id. The create arm is a delegable write.",
  },
  "app/api/vaccinations/custom/[id]/route.ts": {
    domain: "profile",
    why: "One of the record's own vaccine definitions, fetch-then-guard against the resolved user. Reached only through its MANAGE arms; a definition another record holds is a 404 like any foreign id.",
  },
  "app/api/practitioners/route.ts": {
    domain: "profile",
    why: "The record's own address book of doctors and practices. Record content, not account configuration — it touches no credential, no integration and no notification channel, which is the fence the classification turns on. The create arm is a delegable write.",
  },
  "app/api/practitioners/[id]/route.ts": {
    domain: "profile",
    why: "One practitioner of the record, fetch-then-guard against the resolved user.",
  },
  "app/api/practitioners/suggestions/route.ts": {
    domain: "profile",
    why: "The practices and specialties the record's own address book holds, offered back by the add-doctor form. A read over the resolved user's rows; on the caller's own record also over the address books shared with them for reading, frozen by `session-surface-guard.test.ts` (S7).",
  },
  "app/api/illness/episodes/route.ts": {
    domain: "illness",
    why: "The record's illness episodes. Module-gated on the record on both arms, so a delegate gets the surface only where the owner switched it on; the create arm is a delegable write.",
  },
  "app/api/illness/episodes/[id]/route.ts": {
    domain: "illness",
    why: "One episode of the record, fetch-then-guard against the resolved user.",
  },
  "app/api/illness/episodes/[id]/day-logs/route.ts": {
    domain: "illness",
    why: "The day logs of one episode. The episode-scoped queries are safe because `loadOwnedEpisode(id, user.id)` runs first and now resolves against the record; the upsert arm keeps `requireAuth()`.",
  },
  "app/api/symptoms/definitions/route.ts": {
    domain: "illness",
    why: "The record's own symptom list. Module-gated on the record on both arms and scoped `userId: user.id`; the create arm is MANAGE (see the manage literal), because the vocabulary is the owner's and a delegate who may log an occurrence picks from it.",
  },
  "app/api/symptoms/definitions/[id]/route.ts": {
    domain: "illness",
    why: "One symptom definition of the record, fetch-then-guard against the resolved user. Reached only through this module's MANAGE arm; the argument for admitting it is the manage literal's reason line.",
  },
  "app/api/symptoms/events/route.ts": {
    domain: "illness",
    why: "The record's symptom occurrences. Module-gated on the record; the definition and the optional episode a create names are both re-narrowed to the resolved user before anything is written, so a delegate cannot file one record's occurrence under another's episode. The create arm is a delegable write.",
  },
  "app/api/symptoms/events/[id]/route.ts": {
    domain: "illness",
    why: "One symptom occurrence of the record, fetch-then-guard against the resolved user. The GET is a READ (the save receipt's Edit opens the entry by id); every change is reached only through this module's MANAGE arm.",
  },
  // The seizure diary rides the illness section. A
  // guardian logging for a managed child is the primary user.
  "app/api/seizures/route.ts": {
    domain: "illness",
    why: "The record's seizure diary in one read: types, rule, the period's seizures and the summary derived from them. Module-gated on the record; every query is scoped `userId: user.id`.",
  },
  "app/api/seizures/events/route.ts": {
    domain: "illness",
    why: "Recording a seizure. Module-gated on the record; the type and every rescue medication the body names are re-narrowed to the resolved user before anything is written. The create arm is a delegable write.",
  },
  "app/api/seizures/events/[id]/route.ts": {
    domain: "illness",
    why: "One seizure of the record, fetch-then-guard against the resolved user. The GET is a READ (a link to a seizure outside the diary's period opens it by id); every change is reached only through this module's MANAGE arm.",
  },
  "app/api/seizures/events/[id]/rescue/route.ts": {
    domain: "illness",
    why: "Adding a rescue dose to one seizure of the record; the seizure and the medication are looked up under the resolved user. A delegable write.",
  },
  "app/api/seizures/events/[id]/rescue/[doseId]/route.ts": {
    domain: "illness",
    why: "One rescue dose, fetch-then-guard on dose, seizure and record together. Reached only through this module's MANAGE arm.",
  },
  "app/api/seizures/types/route.ts": {
    domain: "illness",
    why: "The record's seizure types. The read is READ; the create arm is MANAGE (see the manage literal), because the types and their rescue plans are set up once with the care team and a delegate who may log a seizure picks from them.",
  },
  "app/api/seizures/types/[id]/route.ts": {
    domain: "illness",
    why: "One seizure type, fetch-then-guard against the resolved user. Reached only through this module's MANAGE arm.",
  },
  "app/api/seizures/settings/route.ts": {
    domain: "illness",
    why: "The record's cluster rule. The read is READ; the write is MANAGE.",
  },
  // v1.42 (#613) — the day, its index and the visit preparation are admitted
  // on the readings and narrowed section by section after that: every other
  // section is read only when the grant also covers that section's own
  // domain (`actingDomainVisibility`), and a section it does not cover is
  // named `not_shared` and never read. The section-to-domain map
  // (`src/lib/day/sections.ts`) is the one the routes serving those rows
  // declare here, so the day never shows more of a section than its own list
  // would. The timeline and its readiness lay every section side by side and
  // stay whole-record reads; their lanes are narrowed the same way all the
  // same.
  "app/api/day/[date]/route.ts": {
    domain: "measurements",
    why: "One local day of the record: the readings in its window, and the other sections only where the grant covers each one's own domain, the rest named not_shared and never read. Read-only, every row scoped to the resolved user, decrypted only for the session that resolved it.",
  },
  "app/api/day/index/route.ts": {
    domain: "measurements",
    why: "Which days of a bounded window hold anything, by section key, narrowed per section like the day. Dates and section names only, no values and no free text; every read scoped to the resolved user.",
  },
  "app/api/day/notable/route.ts": {
    domain: "measurements",
    why: "The preparation of the next visit: notable days of the readings and the context changes of the sections the grant covers, as keys and the record's own names. Read-only, scoped to the resolved user, narrowed per section like the day.",
  },
  "app/api/timeline/route.ts": {
    domain: "record",
    why: "The record over the years: spans and points from every section plus value series. Read-only, scoped to the resolved user, module-gated on the record's own `timeline` switch.",
  },
  "app/api/insights/context/route.ts": {
    domain: "record",
    why: "The marks a metric chart draws: medication changes, illness episodes and cycle phases, read through the timeline's lane readers, each lane only when its module is on and its section is visible to the grant. Read-only, scoped to the resolved user, no AI-written text.",
  },
  "app/api/timeline/compare/route.ts": {
    domain: "record",
    why: "The timeline's value series averaged over the weeks before and after one day, and the entries that begin or end in them. Read-only, scoped to the resolved user, module-gated like the timeline, each series and lane narrowed to what the grant covers.",
  },
  "app/api/timeline/usual-range/route.ts": {
    domain: "record",
    why: "The usual range of one timeline value, as the day view shows it. Read-only, scoped to the resolved user, module-gated like the timeline, null for a series the grant does not cover.",
  },
  "app/api/timeline/readiness/route.ts": {
    domain: "record",
    why: "Counts per timeline lane with an in-app link per gap. Counts only, no record content; scoped to the resolved user and module-gated like the timeline.",
  },
  "app/api/search/route.ts": {
    domain: "record",
    why: "One search over the record: hits from every section with an in-app path each. Read-only, scoped to the resolved user, every source narrowed to the record's module switches and to the sections the grant covers, the query never logged.",
  },
  "app/api/workouts/route.ts": {
    domain: "measurements",
    why: "The record's workout list. Verified to carry no AI-written paragraph: the single-workout route beside it does, and stays refused for exactly that reason.",
  },
  "app/api/measurements/provenance/route.ts": {
    domain: "measurements",
    why: "Which source delivered a metric on one UTC day and which one the record's source priority picks, with the reason. Read-only aggregates of the resolved user's readings; no AI, no note text.",
  },
  "app/api/measurements/provenance/compare/route.ts": {
    domain: "measurements",
    why: "Two sources of one metric side by side over at most a year of UTC days, with the source the ladder picked each day. Read-only aggregates of the resolved user's readings; no AI, no note text.",
  },
  "app/api/activity/calendar/route.ts": {
    domain: "measurements",
    why: "The activity calendar: day totals of steps, active minutes and load, workouts by sport, and the record owner's goals, computed without AI. Read-only, scoped to the resolved user, module-gated on the record's own `workouts` switch like the workout list beside it.",
  },
  "app/api/cycle/cycles/route.ts": {
    domain: "cycle",
    why: "The record's cycle history. Whether cycle tracking applies is a property of the record, and the gate gets there by re-loading the profile and gender for the resolved user id — note that the `gender` argument at the call site is dead (`requireCycleEnabled` names it `_gender`), so it is the id that carries the substitution, not that argument.",
  },
  "app/api/cycle/calendar/route.ts": {
    domain: "cycle",
    why: "The initial cycle calendar read. Its gate resolves tracking eligibility from the substituted record id, and the handler only reads that record's bounded calendar inputs.",
  },
  "app/api/cycle/insights/route.ts": {
    domain: "cycle",
    why: "The initial cycle insights read. Its rate-limit key and every phase-correlation input use the resolved record id; it creates no provider egress or mutation.",
  },
  "app/api/cycle/day-logs/route.ts": {
    domain: "cycle",
    why: 'One day of the record\'s cycle log. The `auditLog("cycle.day-log.upsert")` in this file belongs to the PUT, which keeps `requireAuth()`.',
  },
  "app/api/cycle/profile/route.ts": {
    domain: "cycle",
    why: "The record's cycle profile, supplied by the gate itself. This is the one cycle route that does read the auth-context gender directly — `isCycleEnabled(user.gender, gate.profile)` computes the `resolved` flag it returns — and post-substitution that is the owner's.",
  },
  "app/api/cycle/symptoms/custom/route.ts": {
    domain: "cycle",
    why: "The record's own custom symptom vocabulary. The create arm carries the rate limit and keeps `requireAuth()`.",
  },
  "app/api/medications/route.ts": {
    domain: "medications",
    why: "The record's medication cabinet. The cached list projection keys on the same resolved id it scopes to, so the owner's cell holds the owner's data. Returns no ingest endpoint and no token count — the route that does is refused.",
  },
  "app/api/medications/categories/route.ts": {
    domain: "medications",
    why: "The record's own medication category vocabulary, read and added to from the wizard. The labels and the per-category counts are scoped to the resolved id; renaming and deleting live in the `[key]` sibling, the owner's and a managed profile's guardian's.",
  },
  "app/api/medications/[id]/route.ts": {
    domain: "medications",
    why: "One medication of the record, fetch-then-guard against the resolved user before anything is serialised.",
  },
  "app/api/medications/[id]/courses/end/route.ts": {
    domain: "medications",
    why: "Ending one medication's running course now (#1280), behind the course write's own ownership check against the resolved record. The POST is the route's only verb and is manage-level, the level the medication's PUT carried the end date at; starting, editing and removing courses are owner or managed-profile guardian only, in the two course modules below.",
  },
  // #1408 -- the detail page of a managed profile's medication. Its landing
  // read, the dose history, the Effect view and the course list all refused
  // a guardian, so the page showed a cabinet it could not open. The reads are
  // record reads like the cadence sibling; the course writes and the Effect
  // target declare `"guardian"` and are frozen again in the guardian literal.
  "app/api/medications/[id]/compliance/route.ts": {
    domain: "medications",
    why: "One medication's compliance for the detail page. The cache cell keys on the resolved record id, the ownership check runs inside the builder against the same id, and the rate bucket keys on the ACTOR, like the batched sibling.",
  },
  "app/api/medications/[id]/dose-history/route.ts": {
    domain: "medications",
    why: "One medication's dose ledger, behind `assertMedicationOwnership` against the resolved record; every intake query carries the record id. No cache. The rate bucket keys on the ACTOR.",
  },
  "app/api/medications/[id]/efficacy/route.ts": {
    domain: "record",
    why: "One medication's Effect view: the builder's own `findFirst({ id, userId })` is the ownership gate, and the series, labs, unit preferences and target bands it reads all belong to the resolved record. Declared at the whole record because it returns measurement series, lab history and the biomarker catalogue, which a medications-only grant does not cover. Descriptive numbers only, no model call, no cache. The rate bucket keys on the ACTOR.",
  },
  "app/api/medications/[id]/efficacy/target/route.ts": {
    domain: "record",
    why: "Which metric or lab the Effect view follows, behind the ownership guard; a pinned biomarker is looked up under the resolved record. Declares `\"guardian\"`: the owner or a managed profile's guardian, never an adult's delegate.",
  },
  "app/api/medications/[id]/courses/route.ts": {
    domain: "medications",
    why: "A medication's courses: the GET is a record read under the resolved id. Starting a course declares `\"guardian\"`: a managed profile's guardian runs its schedule, an adult's delegate edits the current window through the medication's PUT as before.",
  },
  "app/api/medications/[id]/courses/[courseId]/route.ts": {
    domain: "medications",
    why: 'Editing or removing one course, through the course service\'s ownership check against the resolved record. Both verbs declare `"guardian"`.',
  },
  "app/api/medications/[id]/ingredients/route.ts": {
    domain: "medications",
    why: "One medication's composition per unit (v1.43), behind the ownership check against the resolved record. The PUT is the route's only verb and is manage-level; the label read beside it stays owner-only, because provider work is never admitted inside somebody else's record.",
  },
  "app/api/medications/[id]/cadence/route.ts": {
    domain: "medications",
    why: "One medication's cadence, behind `assertMedicationOwnership(id, user.id)` — the shared guard, resolved against the record.",
  },
  "app/api/medications/[id]/schedule-revisions/route.ts": {
    domain: "medications",
    why: "One medication's archived schedule eras, behind the same ownership guard. The create arm keeps `requireAuth()` and its compliance backfill with it.",
  },
  "app/api/medications/[id]/side-effects/route.ts": {
    domain: "medications",
    why: "One medication's recorded side effects, behind the same ownership guard. The rate limit in this file belongs to the create arm, which is a delegable write and keys its bucket on the ACTOR for exactly that reason.",
  },
  "app/api/medications/[id]/inventory/route.ts": {
    domain: "medications",
    why: "One medication's inventory, behind the same ownership guard. The rate limit in this file belongs to the create arm.",
  },
  "app/api/medications/[id]/phase-config/route.ts": {
    domain: "medications",
    why: "One medication's reminder phase config, behind the same ownership guard. The upsert arm keeps `requireAuth()`.",
  },
  "app/api/medications/[id]/intake/route.ts": {
    domain: "medications",
    why: "One medication's intake history, behind the same ownership guard. Marking a dose is a delegable write, and the one that notifies the owner rather than only filing an audit row.",
  },
  "app/api/medications/intake/route.ts": {
    domain: "medications",
    why: "The account-wide intake list, scoped through the resolved user. Its cache cell keys on the same id it scopes to, and the canonical slot write on the POST arm is delegable.",
  },
  "app/api/medications/compliance/route.ts": {
    domain: "medications",
    why: "Batched compliance across the record's cabinet. The one delegable read that spends a quota, so its rate-limit bucket keys on the ACTOR: a delegate must burn their own allowance rather than lock the owner out, and must not collect a fresh one by switching records.",
  },

  // The front door. Eight reads admitted together because `/` is the first
  // page a delegate lands on and every one of them was refusing there, which
  // made the entry point of the feature the worst surface in it. Six are
  // aggregates or record state; two are presentation blobs whose write arms
  // stay bare, and those two say so in their own line below.
  "app/api/dashboard/snapshot/route.ts": {
    domain: "record",
    why: "The record's tile strip, and the widest aggregate in the product. Admitted on the whole-record grant: every input is a module the delegate may read directly, the briefing prose is lifted read-only off the owner's row rather than generated, and no credential or integration endpoint is in the payload. First route to re-examine if per-module scope ever lands.",
  },
  "app/api/daily/digest/route.ts": {
    domain: "record",
    why: "The record's Today hero. Same family and same argument as the snapshot, assembled from already-cached values with no provider on the path; the `insights` module gate now resolves against the RECORD, so a delegate gets the hero only where the owner switched it on.",
  },
  "app/api/daily/morning/route.ts": {
    domain: "record",
    why: "The record's morning read on the start page: one sentence and two cards from the record's own readings, by fixed rules, no provider on the path. Same family and same argument as the digest it sits beside; a switched-off module's facts are filtered by the loader against the RECORD's module map.",
  },
  "app/api/gamification/achievements/route.ts": {
    domain: "record",
    why: "The record's badges, every one derived from the record's own history. Read-only in fact as well as in declaration since v1.35.3 moved the unlock INSERT onto the sweep job. Spans every module carrying a badge category, so it joins the snapshot and the digest in the per-module-scope re-examination.",
  },
  "app/api/insights/coach/nudge-status/route.ts": {
    domain: "record",
    why: "Whether the RECORD's Coach thread holds something unopened — a timestamp, a boolean and a conversation id. Not in tension with the Coach chat staying refused: chat spends the owner's AI budget and writes into their conversation, and this reads neither.",
  },
  "app/api/coach/reminders/route.ts": {
    domain: "record",
    why: "The record's reminder ledger. A 'remind me about X' note is a statement about the owner's own health, stored and encrypted on their row — the same shape as a mood note. The POST beside it keeps `requireAuth()`: writing into somebody's Coach memory puts a delegate's words in the voice the Coach reads back to the owner.",
  },
  "app/api/settings/reminder-thresholds/route.ts": {
    domain: "medications",
    why: "The record's low-stock runway and reorder lead, which decide whether the OWNER's medication cards read 'low stock'. Projects exactly two integers out of `notificationPrefs`; the channels and endpoints in that object are unreachable from here and the route that serves it whole stays refused. No write arm exists.",
  },
  "app/api/dashboard/widgets/route.ts": {
    domain: "record",
    why: "The record's dashboard layout, read only. Settled by a fact rather than a preference: the snapshot already carries this layout and the client seeds the same cache cell from it, so an actor answer would put two people's arrangements in one key. The PUT and DELETE stay bare — a delegate adds to a record, never redecorates it.",
  },
  "app/api/medications/resolved-slots/route.ts": {
    domain: "medications",
    why: "Every scheduled dose of the record's medications over at most 14 days, the batched form of the dose history: the medications, the intake rows and the takes' origin are all read under the resolved record id, through the same ledger as `dose-history`. No cache. The rate bucket keys on the ACTOR.",
  },
  "app/api/medications/layout/route.ts": {
    domain: "medications",
    why: "The record's medication-list presentation, read only. The stored `order` is a list of the OWNER's medication ids and unknown ids are dropped at apply time, so the caller's own order resolves to nothing against the owner's cabinet. The PUT and DELETE stay bare, and this is the refusal a delegate can actually walk into, since `/medications` is a shared destination.",
  },

  // The document vault. Five reads admitted together for the reason the front
  // door's eight were: `/documents` carries `sharedRecord: true`, so the shell
  // offers the destination and every read behind it refused — the same failure
  // v1.36.1 describes as fixed on `/`. The split is per-arm, because the
  // resolver escalates a non-safe method to `"write"` on its own. #1403 —
  // uploading, retyping, linking, deleting, restoring, the document AI
  // actions and the review that confirms their values declare `"guardian"`:
  // a managed profile's guardian runs the vault, an adult's share at any level
  // does not. Those arms are frozen a second time in the guardian literal
  // below. Delete now, share links and the document sources stay bare.
  "app/api/documents/inbound/route.ts": {
    domain: "documents",
    why: "The record's document list. The GET never selects the encrypted blob column and scopes every predicate to the resolved user id. The POST upload beside it declares `\"guardian\"`: only a managed profile's guardian uploads into somebody else's vault.",
  },
  "app/api/documents/inbound/[id]/route.ts": {
    domain: "documents",
    why: "One document of the record with its staged facts and condition links, fetched under the resolved user id before anything is serialised. The PATCH and DELETE are edits and declare `\"guardian\"`: a managed profile's guardian makes them, an adult's delegate never does.",
  },
  "app/api/documents/inbound/[id]/restore/route.ts": {
    domain: "documents",
    why: "Bringing a deleted document back, under the resolved record. Declares `\"guardian\"` and nothing else: a managed profile's guardian replaces a bad scan and undoes a slip; an adult's delegate deleted nothing they could restore.",
  },
  "app/api/documents/inbound/deleted/route.ts": {
    domain: "documents",
    why: "Recently deleted, metadata only, for whoever may restore from it. A GET that declares `\"guardian\"` on purpose: an adult's delegate restores nothing, so they are not shown the owner's decisions in progress at any level.",
  },
  "app/api/documents/inbound/[id]/extract/route.ts": {
    domain: "documents",
    why: "Reading a document's values into staged facts, under the record's own `documentAi` capability and the provider the record resolves to (the operator's, for a managed profile). Declares `\"guardian\"` only: an adult's delegate starts no model work in somebody else's record.",
  },
  "app/api/documents/inbound/[id]/suggest/route.ts": {
    domain: "documents",
    why: 'A filing draft (title, kind, date) read by a model, written nowhere. Same capability, provider and egress re-check as extract; `"guardian"` only.',
  },
  "app/api/documents/inbound/[id]/summary/route.ts": {
    domain: "documents",
    why: 'A document\'s summary or transcribed text on request, optionally stored on the row. Same capability, provider and egress re-check as extract; `"guardian"` only.',
  },
  "app/api/documents/inbound/[id]/index/route.ts": {
    domain: "documents",
    why: 'Making one document searchable, and the lab staging that follows it. Same capability, provider and egress re-check as extract; `"guardian"` only.',
  },
  "app/api/documents/inbound/[id]/lab-values/route.ts": {
    domain: "documents",
    why: "Reading a lab report's values into staged facts by rule from the record's own stored text, with no model and no capability to ask. Owner-scoped load under the resolved user id, the same confirmed and partly-confirmed refusals as extract; `\"guardian\"` only, as staging writes into the record's review.",
  },
  "app/api/documents/inbound/reindex/route.ts": {
    domain: "documents",
    why: "Queueing the record's unindexed documents for search. The worker re-asks the record's capability before every read; `\"guardian\"` only.",
  },
  "app/api/documents/inbound/[id]/chat/route.ts": {
    domain: "documents",
    why: 'Asking about one document, grounded in its own text only, and the record\'s thread history. Same capability, provider and egress re-check as extract, its own rate bucket; `"guardian"` only.',
  },
  "app/api/documents/inbound/[id]/facts/[factId]/route.ts": {
    domain: "documents",
    why: 'Correcting a staged value before it is confirmed; nothing reaches a structured store here. `"guardian"` only, with an audit row naming the actor.',
  },
  "app/api/documents/inbound/[id]/confirm/route.ts": {
    domain: "documents",
    why: 'The one write path out of the staging area: approved values become the record\'s lab results, conditions or medications. Each fact is committed only into a section the grant opens, and the audit row names the actor. `"guardian"` only.',
  },
  "app/api/documents/inbound/capability/route.ts": {
    domain: "documents",
    why: 'Which document AI transport this record would use, without a model call; the vault needs it to offer the AI actions. `"guardian"`, because it describes actions only the owner or a guardian can take.',
  },
  "app/api/ai-runs/[id]/route.ts": {
    domain: "documents",
    why: 'Where one background document AI run stands, scoped to the record that queued it. A guardian who queued a read polls it here; `"guardian"`, the same people who can queue one.',
  },
  "app/api/documents/inbound/bulk/route.ts": {
    domain: "documents",
    why: 'The vault\'s selection actions — retype, link and unlink, delete, restore — batched under the resolved record, every id narrowed to it. Declares `"guardian"`, the same people as the single-document verbs it batches; the link targets are re-checked against the sections the grant opens.',
  },
  "app/api/documents/inbound/[id]/thumbnail/route.ts": {
    domain: "documents",
    why: "One document's thumbnail — the tile that makes the admitted list browsable. Owner-scoped through the 1:1 relation on the resolved document; the read-quota bucket keys on the ACTOR because decrypting costs something.",
  },
  "app/api/documents/inbound/[id]/original/route.ts": {
    domain: "documents",
    why: "The document itself, which is the read the rest of the vault exists to reach: a caregiver needs the discharge letter, not its filing card. Same owner-scoped lookup, and the same actor-keyed bucket as the thumbnail, tighter because it decrypts the whole file.",
  },
  "app/api/documents/inbound/usage/route.ts": {
    domain: "documents",
    why: "The record's vault state: quota, the filter bar's condition chips, and index coverage. Without it the admitted list loses its filters. The `assistAvailable` boolean is the same integration-adjacent availability flag `nutrients` already returns — no credential, endpoint or token — and every AI action it would gate stays refused. No write arm exists.",
  },
  "app/api/documents/inbound/layout/route.ts": {
    domain: "documents",
    why: "The record's vault presentation, read only: two closed enums (card or list view, stacked or flowing months) and nothing else. The admitted list renders through it, so a refused read would leave a delegate's vault waiting on a shape it can never learn. The PUT stays bare — how the owner's vault is laid out is the owner's choice, the same split `/api/medications/layout` keeps.",
  },

  /* ------------------------------------------------------------------ */
  /* v1.37.0 — the fifty-one modules that became delegable at MANAGE.    */
  /*                                                                    */
  /* They were not reachable on a shared record at any level before this */
  /* release, and they are not reachable at READ or WRITE now: every one */
  /* of them declares `"manage"`. They carry an entry here because leg   */
  /* (a) freezes the set of modules naming the resolver at all, and      */
  /* because leg (f) needs the section to check the call sites against —  */
  /* the admission argument itself lives in the manage literal below.    */
  /* ------------------------------------------------------------------ */

  "app/api/measurements/bulk-delete/route.ts": {
    domain: "measurements",
    why: "Tombstoning a selection. Reached only through this module's MANAGE arm; the argument for admitting it is the manage literal's reason line, and the entry here is what leg (a) freezes and leg (f) checks the section against.",
  },
  "app/api/measurements/restore/route.ts": {
    domain: "measurements",
    why: "Undoing a deletion, which is a management act once the manager holds the delete. Reached only through this module's MANAGE arm; the argument for admitting it is the manage literal's reason line, and the entry here is what leg (a) freezes and leg (f) checks the section against.",
  },
  "app/api/measurement-reminders/[id]/complete/route.ts": {
    domain: "measurements",
    why: "Marking a reminder satisfied. Reached only through this module's MANAGE arm; the argument for admitting it is the manage literal's reason line, and the entry here is what leg (a) freezes and leg (f) checks the section against.",
  },
  "app/api/measurement-reminders/[id]/satisfy/route.ts": {
    domain: "measurements",
    why: "The same primitive from the other caller. Reached only through this module's MANAGE arm; the argument for admitting it is the manage literal's reason line, and the entry here is what leg (a) freezes and leg (f) checks the section against.",
  },
  "app/api/measurement-reminders/[id]/skip/route.ts": {
    domain: "measurements",
    why: "Honestly skipping the current due cycle (v1.37.20, #223) — the counterpart of complete/satisfy, restarting the interval without claiming fulfilment. Reached only through this module's MANAGE arm; the argument for admitting it is the manage literal's reason line, and the entry here is what leg (a) freezes and leg (f) checks the section against.",
  },
  "app/api/measurement-reminders/[id]/snooze/route.ts": {
    domain: "measurements",
    why: "Pushing one due date back to a calendar day (v1.37.20, #223), the cadence untouched. Reached only through this module's MANAGE arm; the argument for admitting it is the manage literal's reason line, and the entry here is what leg (a) freezes and leg (f) checks the section against.",
  },
  "app/api/measurement-reminders/[id]/history/route.ts": {
    domain: "measurements",
    why: "The completion ledger behind one reminder (v1.37.20, iOS #68), read-only and newest-first. The lookup binds the resolved user id and refuses an appointment row like every by-id sibling.",
  },
  "app/api/labs/restore/route.ts": {
    domain: "labs",
    why: "Restoring tombstoned results, scoped so a foreign or live id is a no-op. Reached only through this module's MANAGE arm; the argument for admitting it is the manage literal's reason line, and the entry here is what leg (a) freezes and leg (f) checks the section against.",
  },
  "app/api/illness/episodes/[id]/resolve/route.ts": {
    domain: "illness",
    why: "Closing an episode. Reached only through this module's MANAGE arm; the argument for admitting it is the manage literal's reason line, and the entry here is what leg (a) freezes and leg (f) checks the section against.",
  },
  "app/api/illness/episodes/[id]/restore/route.ts": {
    domain: "illness",
    why: "Reopening a deleted episode with its day logs intact. Reached only through this module's MANAGE arm; the argument for admitting it is the manage literal's reason line, and the entry here is what leg (a) freezes and leg (f) checks the section against.",
  },
  "app/api/encounters/[id]/questions/route.ts": {
    domain: "profile",
    why: "Writing down a question for a visit of the record. Reached only through this module's MANAGE arm; the argument for admitting it is the manage literal's reason line, and the entry here is what leg (a) freezes and leg (f) checks the section against.",
  },
  "app/api/encounters/[id]/questions/[questionId]/route.ts": {
    domain: "profile",
    why: "Changing and removing one question of a visit of the record. Reached only through this module's MANAGE arm; the argument for admitting it is the manage literal's reason line, and the entry here is what leg (a) freezes and leg (f) checks the section against.",
  },
  "app/api/encounters/[id]/restore/route.ts": {
    domain: "profile",
    why: "Reopening a deleted visit with its links intact. Reached only through this module's MANAGE arm; the argument for admitting it is the manage literal's reason line, and the entry here is what leg (a) freezes and leg (f) checks the section against.",
  },
  "app/api/treatment-series/[id]/restore/route.ts": {
    domain: "profile",
    why: "Reopening a deleted treatment series; its sessions never lost the reference. Reached only through this module's MANAGE arm; the argument for admitting it is the manage literal's reason line, and the entry here is what leg (a) freezes and leg (f) checks the section against.",
  },
  "app/api/practitioners/[id]/restore/route.ts": {
    domain: "profile",
    why: "Reopening a deleted address-book entry. Reached only through this module's MANAGE arm; the argument for admitting it is the manage literal's reason line, and the entry here is what leg (a) freezes and leg (f) checks the section against.",
  },
  "app/api/vaccinations/[id]/restore/route.ts": {
    domain: "profile",
    why: "Reopening a deleted dose with the page it was transcribed from still filed against it. Reached only through this module's MANAGE arm; the argument for admitting it is the manage literal's reason line, and the entry here is what leg (a) freezes and leg (f) checks the section against.",
  },
  "app/api/mood-entries/bulk-delete/route.ts": {
    domain: "mind",
    why: "Tombstoning a selection. Reached only through this module's MANAGE arm; the argument for admitting it is the manage literal's reason line, and the entry here is what leg (a) freezes and leg (f) checks the section against.",
  },
  "app/api/mood-entries/restore/route.ts": {
    domain: "mind",
    why: "Undoing it. Reached only through this module's MANAGE arm; the argument for admitting it is the manage literal's reason line, and the entry here is what leg (a) freezes and leg (f) checks the section against.",
  },
  "app/api/cycle/cycles/[id]/route.ts": {
    domain: "cycle",
    why: "Deleting one cycle; soft, audited, tombstoned to sync. Reached only through this module's MANAGE arm; the argument for admitting it is the manage literal's reason line, and the entry here is what leg (a) freezes and leg (f) checks the section against.",
  },
  "app/api/cycle/day-logs/[id]/route.ts": {
    domain: "cycle",
    why: "Editing and deleting one day; the delete soft-deletes. Reached only through this module's MANAGE arm; the argument for admitting it is the manage literal's reason line, and the entry here is what leg (a) freezes and leg (f) checks the section against.",
  },
  "app/api/cycle/period/route.ts": {
    domain: "cycle",
    why: "Setting a period boundary, which re-anchors the neighbouring cycles. Reached only through this module's MANAGE arm; the argument for admitting it is the manage literal's reason line, and the entry here is what leg (a) freezes and leg (f) checks the section against.",
  },
  "app/api/medications/[id]/schedule-revisions/[revisionId]/route.ts": {
    domain: "medications",
    why: "Editing and deleting an era; the delete is hard, so C3 carries its dates and dose. Reached only through this module's MANAGE arm; the argument for admitting it is the manage literal's reason line, and the entry here is what leg (a) freezes and leg (f) checks the section against.",
  },
  "app/api/medications/[id]/inventory/[itemId]/route.ts": {
    domain: "medications",
    why: "Editing and deleting a stock item; the delete is hard and already carries its final state, so C3 adds the label and expiry. Reached only through this module's MANAGE arm; the argument for admitting it is the manage literal's reason line, and the entry here is what leg (a) freezes and leg (f) checks the section against.",
  },
  "app/api/medications/[id]/side-effects/[logId]/route.ts": {
    domain: "medications",
    why: "Removing a side-effect record. Reached only through this module's MANAGE arm; the argument for admitting it is the manage literal's reason line, and the entry here is what leg (a) freezes and leg (f) checks the section against.",
  },
  "app/api/medications/[id]/glp1/route.ts": {
    domain: "medications",
    why: "Reading the titration history, the recent injections and the supply math, and recording a titration step. The READ arm joined the MANAGE one when the route was published: the write had resolved the record since v1.37.0 while the read still resolved the caller, so a manager could add a dose the history refused them — may write, may not read, which the model does not produce. The read is at the level `/inventory`, `/side-effects` and `/cadence` use for the same medication's data and is strictly narrower than the write already admitted; the argument for the write is the manage literal's reason line.",
  },
  "app/api/medications/[id]/glp1/dose-changes/route.ts": {
    domain: "medications",
    why: "Removing one titration step by its client id (#169), for a step a device removed before its upload answered. Reached only through this module's MANAGE arm, the level the create on `.../glp1` already asks; the argument for admitting it is the manage literal's reason line, and the entry here is what leg (a) freezes and leg (f) checks the section against.",
  },
  "app/api/medications/[id]/glp1/dose-changes/[doseChangeId]/route.ts": {
    domain: "medications",
    why: "Correcting and removing one titration step (#169). Reached only through this module's MANAGE arm, the level the create on `.../glp1` already asks; the argument for admitting it is the manage literal's reason line, and the entry here is what leg (a) freezes and leg (f) checks the section against.",
  },
  "app/api/medications/[id]/intake/[eventId]/route.ts": {
    domain: "medications",
    why: "Correcting and deleting a dose. Reached only through this module's MANAGE arm; the argument for admitting it is the manage literal's reason line, and the entry here is what leg (a) freezes and leg (f) checks the section against.",
  },
  "app/api/medications/[id]/intake/bulk-delete/route.ts": {
    domain: "medications",
    why: "Tombstoning a run of doses. Reached only through this module's MANAGE arm; the argument for admitting it is the manage literal's reason line, and the entry here is what leg (a) freezes and leg (f) checks the section against.",
  },
  "app/api/medications/[id]/intake/purge/route.ts": {
    domain: "medications",
    why: "Clearing a medication's intake history. Reached only through this module's MANAGE arm; the argument for admitting it is the manage literal's reason line, and the entry here is what leg (a) freezes and leg (f) checks the section against.",
  },
  "app/api/medications/[id]/intake/import/route.ts": {
    domain: "medications",
    why: "Importing a dose history for one medication. Reached only through this module's MANAGE arm; the argument for admitting it is the manage literal's reason line, and the entry here is what leg (a) freezes and leg (f) checks the section against.",
  },
  "app/api/medications/[id]/intake/import/[jobId]/status/route.ts": {
    domain: "medications",
    why: "Polling the one-medication import the manager admitted. The row stays scoped to the record and medication, so its progress is part of the same MANAGE capability rather than an actor-only job lookup.",
  },
  "app/api/medications/intake/dose-history-import/route.ts": {
    domain: "medications",
    why: "The whole-regimen form of the same import, same worker, same properties. Reached only through this module's MANAGE arm; the argument for admitting it is the manage literal's reason line, and the entry here is what leg (a) freezes and leg (f) checks the section against.",
  },
  "app/api/medications/intake/dose-history-import/[jobId]/status/route.ts": {
    domain: "medications",
    why: "Polling the account-wide import the manager admitted. The row remains record-scoped, while the null medication scope prevents resolving a one-medication job through this route.",
  },
  "app/api/nutrients/water/route.ts": {
    domain: "measurements",
    why: "Logging hydration. Reached only through this module's MANAGE arm; the argument for admitting it is the manage literal's reason line, and the entry here is what leg (a) freezes and leg (f) checks the section against.",
  },
  "app/api/insights/biomarker-assessment/route.ts": {
    domain: "record",
    why: "Reading the generated biomarker assessment. Reached only through this module's MANAGE arm; the argument for admitting it is the manage literal's reason line, and the entry here is what leg (a) freezes and leg (f) checks the section against.",
  },
  "app/api/insights/blood-pressure-status/route.ts": {
    domain: "record",
    why: "The generated blood-pressure assessment. Reached only through this module's MANAGE arm; the argument for admitting it is the manage literal's reason line, and the entry here is what leg (a) freezes and leg (f) checks the section against.",
  },
  "app/api/insights/bmi-status/route.ts": {
    domain: "record",
    why: "The generated BMI assessment. Reached only through this module's MANAGE arm; the argument for admitting it is the manage literal's reason line, and the entry here is what leg (a) freezes and leg (f) checks the section against.",
  },
  "app/api/insights/medication-compliance-status/route.ts": {
    domain: "record",
    why: "The generated compliance assessment. Reached only through this module's MANAGE arm; the argument for admitting it is the manage literal's reason line, and the entry here is what leg (a) freezes and leg (f) checks the section against.",
  },
  "app/api/insights/metric-status/route.ts": {
    domain: "record",
    why: "The generic per-metric assessment, and the widest of them. Reached only through this module's MANAGE arm; the argument for admitting it is the manage literal's reason line, and the entry here is what leg (a) freezes and leg (f) checks the section against.",
  },
  "app/api/insights/mood-status/route.ts": {
    domain: "record",
    why: "The generated mood assessment. Reached only through this module's MANAGE arm; the argument for admitting it is the manage literal's reason line, and the entry here is what leg (a) freezes and leg (f) checks the section against.",
  },
  "app/api/insights/pulse-status/route.ts": {
    domain: "record",
    why: "The generated pulse assessment. Reached only through this module's MANAGE arm; the argument for admitting it is the manage literal's reason line, and the entry here is what leg (a) freezes and leg (f) checks the section against.",
  },
  "app/api/insights/weight-status/route.ts": {
    domain: "record",
    why: "The generated weight assessment. Reached only through this module's MANAGE arm; the argument for admitting it is the manage literal's reason line, and the entry here is what leg (a) freezes and leg (f) checks the section against.",
  },
  "app/api/insights/narrative/route.ts": {
    domain: "record",
    why: "The period narrative. Reached only through this module's MANAGE arm; the argument for admitting it is the manage literal's reason line, and the entry here is what leg (a) freezes and leg (f) checks the section against.",
  },
  "app/api/insights/derived/route.ts": {
    domain: "record",
    why: "The derived-score assessment, AI-warmed. Reached only through this module's MANAGE arm; the argument for admitting it is the manage literal's reason line, and the entry here is what leg (a) freezes and leg (f) checks the section against.",
  },
  "app/api/insights/derived/batch/route.ts": {
    domain: "record",
    why: "The deterministic batch form of the same read, no provider on this one. Reached only through this module's MANAGE arm; the argument for admitting it is the manage literal's reason line, and the entry here is what leg (a) freezes and leg (f) checks the section against.",
  },
  "app/api/insights/breathing-screening/route.ts": {
    domain: "record",
    why: "A deterministic screening read over the record's own data. Reached only through this module's MANAGE arm; the argument for admitting it is the manage literal's reason line, and the entry here is what leg (a) freezes and leg (f) checks the section against.",
  },
  "app/api/insights/cards/route.ts": {
    domain: "record",
    why: "The alert cards, from a rule engine rather than a provider. Reached only through this module's MANAGE arm; the argument for admitting it is the manage literal's reason line, and the entry here is what leg (a) freezes and leg (f) checks the section against.",
  },
  "app/api/insights/coach-read/route.ts": {
    domain: "record",
    why: "The two server-authoritative lines above a metric chart. Reached only through this module's MANAGE arm; the argument for admitting it is the manage literal's reason line, and the entry here is what leg (a) freezes and leg (f) checks the section against.",
  },
  "app/api/insights/comprehensive/route.ts": {
    domain: "record",
    why: "The heaviest SQL aggregation in the product, cached per record; no provider on the path. Reached only through this module's MANAGE arm; the argument for admitting it is the manage literal's reason line, and the entry here is what leg (a) freezes and leg (f) checks the section against.",
  },
  "app/api/insights/presence/route.ts": {
    domain: "record",
    why: "Which surfaces have data: reading counts per type and presence flags, the floor of the Insights tab strip and of the dashboard's data-floored cards. Counts and flags only, no values, bound to the resolved user id, no provider on the path. Read level, because the dashboard a read grant opens needs the answer; leg (k) holds it there.",
  },
  "app/api/insights/correlations/route.ts": {
    domain: "record",
    why: "Correlations over the record's own series. Reached only through this module's MANAGE arm; the argument for admitting it is the manage literal's reason line, and the entry here is what leg (a) freezes and leg (f) checks the section against.",
  },
  "app/api/insights/glp1-plateau/route.ts": {
    domain: "record",
    why: "A deterministic plateau read over the record's medication and weight series, bound to the resolved user id, no provider on the path. Read level, because the note sits on the medication page a read grant opens; leg (k) holds it there.",
  },
  "app/api/insights/glp1-timeline/route.ts": {
    domain: "record",
    why: "The titration timeline. Reached only through this module's MANAGE arm; the argument for admitting it is the manage literal's reason line, and the entry here is what leg (a) freezes and leg (f) checks the section against.",
  },
  "app/api/insights/health-status/route.ts": {
    domain: "record",
    why: "The composite status read. Reached only through this module's MANAGE arm; the argument for admitting it is the manage literal's reason line, and the entry here is what leg (a) freezes and leg (f) checks the section against.",
  },
  "app/api/insights/labs-changes/route.ts": {
    domain: "record",
    why: "What moved in the record's labs. Reached only through this module's MANAGE arm; the argument for admitting it is the manage literal's reason line, and the entry here is what leg (a) freezes and leg (f) checks the section against.",
  },
  "app/api/insights/patterns/route.ts": {
    domain: "record",
    why: "The record's correlation patterns. Reached only through this module's MANAGE arm; the argument for admitting it is the manage literal's reason line, and the entry here is what leg (a) freezes and leg (f) checks the section against.",
  },
  "app/api/insights/patterns/[id]/route.ts": {
    domain: "record",
    why: "Dismissing one pattern. Reached only through this module's MANAGE arm; the argument for admitting it is the manage literal's reason line, and the entry here is what leg (a) freezes and leg (f) checks the section against.",
  },
  "app/api/insights/intraday/route.ts": {
    domain: "record",
    why: "The intraday SpO2 and HRV series. Reached only through this module's MANAGE arm; the argument for admitting it is the manage literal's reason line, and the entry here is what leg (a) freezes and leg (f) checks the section against.",
  },
  "app/api/insights/pulse/intraday/route.ts": {
    domain: "record",
    why: "The intraday pulse series. Reached only through this module's MANAGE arm; the argument for admitting it is the manage literal's reason line, and the entry here is what leg (a) freezes and leg (f) checks the section against.",
  },
  "app/api/insights/rhythm-events/route.ts": {
    domain: "record",
    why: "Rhythm events over the record's own recordings. Reached only through this module's MANAGE arm; the argument for admitting it is the manage literal's reason line, and the entry here is what leg (a) freezes and leg (f) checks the section against.",
  },
  "app/api/insights/score-history/route.ts": {
    domain: "record",
    why: "A score's daily course: the stored health-score days, the nightly readiness rows, the per-night sleep score. Reached only through this module's MANAGE arm; the argument for admitting it is the manage literal's reason line, and the entry here is what leg (a) freezes and leg (f) checks the section against.",
  },
  "app/api/insights/targets/route.ts": {
    domain: "record",
    why: "The record's resolved targets: the bands and reference ranges the dashboard snapshot already paints on the whole-record grant, read the same way, with no provider on the path. GET only; nothing is written here.",
  },
  "app/api/insights/ecg/route.ts": {
    domain: "record",
    why: "Listing the record's ECG recordings. Reached only through this module's MANAGE arm; the argument for admitting it is the manage literal's reason line, and the entry here is what leg (a) freezes and leg (f) checks the section against.",
  },
  "app/api/insights/ecg/[id]/route.ts": {
    domain: "record",
    why: "One ECG recording of the record. Reached only through this module's MANAGE arm; the argument for admitting it is the manage literal's reason line, and the entry here is what leg (a) freezes and leg (f) checks the section against.",
  },
  "app/api/dashboard/summary/route.ts": {
    domain: "record",
    why: "The record's summary strip, beside the snapshot that is already delegable. Reached only through this module's MANAGE arm; the argument for admitting it is the manage literal's reason line, and the entry here is what leg (a) freezes and leg (f) checks the section against.",
  },
  "app/api/export/health-record/route.ts": {
    domain: "record",
    why: "The doctor report, a guardian in the paediatrician's office, and the one export surface an invited manager reaches. Reached only through this module's MANAGE arm; the argument for admitting it is the manage literal's reason line, and the entry here is what leg (a) freezes and leg (f) checks the section against.",
  },
};

/**
 * Route modules permitted to WRITE into a record that may not be the caller's.
 *
 * A strict subset of {@link DELEGABLE_ROUTES}, and the shorter list on purpose:
 * a delegate adds to a record and never rewrites it. No delete, no edit, no
 * restore, no import, no sync ingest sits here, and `PUT /api/medications/[id]`
 * is deliberately absent — adding a medication is in, correcting one is not,
 * including the one the delegate created ten seconds ago with a typo in the
 * dose. Every member is a create.
 *
 * Membership is decided by the ARGUMENT, not by the identifier: a module joins
 * this list when it passes `"write"` to `requireRecordAuth`. That is what the
 * thirty-one read-only delegable modules do not do, and it is the difference
 * the identifier matcher above cannot see.
 *
 * v1.36.x — `POST /api/allergies` and `POST /api/family-history` left this
 * list, and the removal is worth reading before either is proposed again. The
 * argument for admitting them was never wrong; what they lacked was a caller.
 * The only surface in the product that posts to either lives in Settings →
 * Anamnese, and a switch closes `/settings` — so a delegate could not reach
 * the form at any grant level, and the two entries were a permission frozen
 * ahead of the surface that would exercise it. Both delegable READ arms stay:
 * a caregiver reading the allergy list is what the feature is for. Whoever
 * builds a caregiver-reachable medical-history surface adds them back in the
 * same diff, which is the two-ended change this list is meant to hold to.
 *
 * `POST /api/custom-metrics/[id]/entries` followed them out, one release late,
 * and the delay is the lesson: the rule that removed the other two was applied
 * to two of the three routes it fitted. The only surface that posts a tracked
 * value is the entry form on `/custom-metrics/{id}`, which is not a
 * shared-record destination — the shell renders the unavailable panel there
 * before the form mounts, and `custom-metric-list.tsx` says so in its own
 * comment while returning null. So the capability shipped named on the consent
 * screen, in six languages, with nothing behind it. Its READ arm stays.
 *
 * Every member also has to call `auditLog`, asserted below. That is not a
 * stylistic preference. The decision not to add a `writtenBy` column to eleven
 * tables rests entirely on the audit trail carrying the actor, and `auditLog`
 * is the only writer that stamps `actorUserId` — a member that filed its rows
 * through a bare `prisma.auditLog.create`, or filed none at all, would make a
 * delegate's contribution indistinguishable from the owner's own. Asserting it
 * here is what turns that decision from a thing nobody has forgotten yet into
 * a property of the list.
 */
const DELEGABLE_WRITE_ROUTES: Record<string, string> = {
  "app/api/sleep/rating/route.ts":
    "Rating a night of the record that never had a rating. One row per wake day under the resolved record; a delegate who may enter its readings may say how a night went, as they may enter the night's other readings by hand. Rating it again asks for `manage` inside the handler.",
  "app/api/measurements/route.ts":
    "Entering a reading. Both POST arms — single and batch — land rows under the resolved record; the safety-floor check, the reminder satisfaction and the rollup recompute all address the same record and are correct under substitution. The narrow ingest scope this route also names never reaches the substitution: it is refused a selector outright, so every row it writes is its own holder's.",
  "app/api/labs/route.ts":
    "Entering a lab result. The free-text path may mint a biomarker, and mints it into the RECORD's catalogue — a result added to somebody's record that left the marker on the helper's account would be worse than useless to the owner.",
  "app/api/imaging/route.ts":
    "Recording an imaging exam. The document ids the body may carry are re-narrowed to the resolved record by the link service before anything is filed, so a delegate cannot attach one record's report to another's exam.",
  "app/api/biomarkers/route.ts":
    "Adding an analyte to the record's catalogue. A name the record already tracks is the ordinary 409 from the same `(userId, name)` uniqueness the owner would hit themselves.",
  "app/api/illness/episodes/route.ts":
    "Opening an illness episode. The module gate runs against the RECORD before the write, so a delegate cannot create an episode inside a record whose owner switched the module off.",
  "app/api/symptoms/events/route.ts":
    "Logging a symptom occurrence. The definition and the episode the body names are looked up under the RECORD, and an episode must still be open, so a delegate cannot attach an occurrence to an episode the owner closed or to another record's.",
  "app/api/seizures/events/route.ts":
    "Recording a seizure, typically a guardian logging for a managed child with a timer running. The type and each rescue medication the body names are looked up under the RECORD. A rescue dose also writes an intake on the RECORD's as-needed medication through the medication's own intake path, which notifies the owner of a delegated dose exactly as marking it taken would; the consent copy for this section names that one write outside it.",
  "app/api/seizures/events/[id]/rescue/route.ts":
    "Adding a rescue dose to a seizure already recorded, for the carer who gave it after the timer stopped. Same lookups and the same intake write as the create.",
  "app/api/encounters/route.ts":
    "Filing a visit, or booking one. Every id the body may carry — the practitioner, the checkup it closes, the three link arrays — is re-narrowed to the resolved record before anything is written, so a delegate cannot attach one record's document to another's visit. Booking mints the appointment reminder under the RECORD, which is correct: it is the owner's appointment and the owner's channels that should be nudged about it.",
  "app/api/treatment-series/route.ts":
    "Starting a treatment series. The two practitioners and the condition the body names are re-narrowed to the resolved record before anything is written, so a delegate cannot point one record's series at another's address book or condition.",
  "app/api/practitioners/route.ts":
    "Adding a doctor or practice to the record's address book. Nothing is unique across accounts here by design, so a delegate adding a practice the owner already has produces a second row rather than a collision with somebody else's namespace.",
  "app/api/vaccinations/route.ts":
    "Logging a dose. Every id the body may carry — the practitioner, the visit, the pages to file it against — is re-narrowed to the resolved record before anything is written, so a delegate cannot attach one record's scan to another's dose. The booster reminders it clears are the RECORD's, which is correct: it is the owner's booster plan, and a helper transcribing an Impfpass is doing exactly the work that should settle it.",
  "app/api/vaccinations/[id]/booster/route.ts":
    "Confirming the booster reminder a dose suggests. The reminder is minted under the RECORD and keyed on the antigen the server reads from the dose's catalogue entry, never from the body, so a delegate cannot point it at an antigen the dose does not contain; a second confirmation re-anchors the one reminder rather than minting another.",
  "app/api/vaccinations/custom/route.ts":
    "Adding a vaccine definition to the record. It lands under the RECORD, which is correct: it is the owner's Impfpass a helper is transcribing, and the doses logged against it are the owner's. The rate bucket keys on the ACTOR, and a name the record already holds is the ordinary 409 the owner would hit themselves.",
  "app/api/medications/[id]/side-effects/route.ts":
    "Recording a side effect. Admitted on one condition, met at the call site: the POST rate bucket keys on the ACTOR, so a delegate burns their own allowance rather than the owner's and cannot collect a fresh one by switching records.",
  "app/api/medications/route.ts":
    "Adding a medication with its nested schedule. The schedule is the point — a medication nobody scheduled reminds nobody of anything. The edit and delete verbs on the sibling route stay refused.",
  "app/api/medications/intake/route.ts":
    "Marking a dose, canonical slot form. The cross-device sync, the web-push dose-clear and the badge recount stay addressed to the OWNER, which is correct: it is their dose and their devices. The owner also gets told who marked it.",
  "app/api/medications/[id]/intake/route.ts":
    "Marking a dose, per-medication form. Same family, same ownership guard against the record, same notification to the owner; this arm has no snooze, so the state is always one of the two markings.",
};

/**
 * Add-only routes that write onto a stored row and may: what they replace is
 * no entry the owner made. Every other one asks `grantIdAllows(grantId,
 * "manage", …)` first and answers `refuseReplacement`.
 */
const REPLACES_NOTHING_OF_THE_OWNER: Record<string, string> = {
  "app/api/labs/route.ts":
    "Imports only the read side of `biomarker-units` (`withMarkerUnits`); the upsert there belongs to the marker's edit, which needs manage.",
  "app/api/biomarkers/route.ts":
    "Imports only the read side of `biomarker-units` and `biomarker-aliases`; the upserts there belong to the marker's edit, which needs manage.",
  "app/api/vaccinations/custom/route.ts":
    "A removed definition's name entered again takes that row, with every value new and no dose attached, because the name index covers removed rows. Nothing the owner removed is shown again.",
};

/**
 * v1.37.0 — route modules permitted to MANAGE a record that is not the
 * caller's: the edit, delete and restore verbs beside the admitted creates,
 * and the record-wide derived reads.
 *
 * **Empty on purpose, and the emptiness is not the finished state.** The
 * vocabulary, the resolver and the sweep land first; the classification pass
 * that decides which verbs may say `"manage"` is its own piece of work, and
 * the routes are flipped against its appendix afterwards. Landing the leg
 * before the literal is deliberate: an empty frozen list that the tree is
 * measured against is the thing that makes the first admission arrive as a
 * diff here rather than as a call site somebody added.
 *
 * Which is exactly the shape this file's own header warns about — a leg whose
 * result set starts empty reports success whether or not its matcher works. So
 * the leg below pins its own non-zero evidence: the number of route modules
 * scanned, and the number of resolved domain literals the SAME matcher found
 * across the tree. A blinded second-argument matcher drops the second count to
 * zero and fails, rather than agreeing that nothing manages anything.
 */
const DELEGABLE_MANAGE_ROUTES: Record<string, ManageEntry> = {
  "app/api/measurements/[id]/route.ts": {
    domain: "measurements",
    conditions: ["C4"],
    why: "Editing and deleting a reading. The delete tombstones and the audit row already names the reading; the edit needs C4 because a value overwritten with no before-image cannot be read back out of the feed.",
  },
  "app/api/measurements/bulk-delete/route.ts": {
    domain: "measurements",
    conditions: ["C1"],
    why: "Tombstoning a selection. Reconstruction rides the rows, not the details; C1 so a manager burns their own bucket.",
  },
  "app/api/measurements/restore/route.ts": {
    domain: "measurements",
    conditions: ["C1"],
    why: "Undoing a deletion, which is a management act once the manager holds the delete. C1.",
  },
  "app/api/measurement-reminders/route.ts": {
    domain: "measurements",
    conditions: [],
    why: "Arming a preventive-care reminder. It rings the record's own phone, which is the person the reminder is about.",
  },
  "app/api/measurement-reminders/[id]/route.ts": {
    domain: "measurements",
    conditions: ["C3", "C4"],
    why: "Editing and deleting one reminder. The delete is hard and its details are an id, so C3; the edit takes C4.",
  },
  "app/api/measurement-reminders/[id]/complete/route.ts": {
    domain: "measurements",
    conditions: [],
    why: "Marking a reminder satisfied. Additive management of a schedule the level admits.",
  },
  "app/api/measurement-reminders/[id]/satisfy/route.ts": {
    domain: "measurements",
    conditions: [],
    why: "The same primitive from the other caller.",
  },
  "app/api/measurement-reminders/[id]/skip/route.ts": {
    domain: "measurements",
    conditions: [],
    why: "Honestly letting one due cycle go (v1.37.20, #223). Additive management of a schedule the level admits — the interval restarts, lastSatisfiedAt is never touched.",
  },
  "app/api/measurement-reminders/[id]/snooze/route.ts": {
    domain: "measurements",
    conditions: [],
    why: "Pushing one due date back (v1.37.20, #223). Additive, self-expiring, the anchor untouched.",
  },
  "app/api/labs/[id]/route.ts": {
    domain: "labs",
    conditions: ["C4"],
    why: "Editing and deleting a lab result. The delete soft-deletes with a restore route beside it; the edit takes C4.",
  },
  "app/api/imaging/[id]/route.ts": {
    domain: "labs",
    conditions: ["C3", "C4"],
    why: "Correcting and removing one imaging exam. The delete is hard, so C3 files the model, id, modality and day; the documents stay in the vault. C4 on the edit over the modality, day and side, the sealed text never quoted.",
  },
  "app/api/labs/restore/route.ts": {
    domain: "labs",
    conditions: ["C1"],
    why: "Restoring tombstoned results, scoped so a foreign or live id is a no-op. C1.",
  },
  "app/api/biomarkers/[id]/route.ts": {
    domain: "labs",
    conditions: ["C3", "C4"],
    why: "Editing an analyte's reference range, the one admitted edit whose error is silent, which is why C4 puts it in the feed. The DELETE beside it resolves through the same labs authority since v1.43 instead of a bare requireAuth; it hard-deletes the marker with its readings, so C3 files the name, unit and reading count it took.",
  },
  "app/api/biomarkers/[id]/merge/route.ts": {
    domain: "labs",
    conditions: ["C3"],
    why: "Merging markers moves their readings into one and deletes the sources, with no undo, so it sits at the same level as the delete beside it. C3: each deleted source files its id and how many readings went with it; the name stays in the merge ledger. The shared record-write ceiling is charged to the actor, like every record write.",
  },
  "app/api/allergies/route.ts": {
    domain: "profile",
    conditions: [],
    why: "Recording an allergy. Reachable through the record's settings on a managed profile, dormant on an invited one, and argued as such.",
  },
  "app/api/anamnesis/audit-c/route.ts": {
    domain: "profile",
    conditions: ["C1"],
    why: "Recording an AUDIT-C (v1.43) in the record a manager runs, like an allergy. C1: the 30-an-hour bucket keys on the actor. Arithmetic on three answers, no generation; the trail files the entry id and instrument, never the answers.",
  },
  "app/api/anamnesis/audit-c/[id]/route.ts": {
    domain: "profile",
    conditions: [],
    why: "Removing an AUDIT-C entry is a soft delete (`deletedAt`), so the row stays to reconstruct and the delete needs no C3; it is the counterpart of the create beside it.",
  },
  "app/api/allergies/[id]/route.ts": {
    domain: "profile",
    conditions: ["C3", "C4"],
    why: "Correcting and removing an allergy. The delete is hard, so C3 carries the allergen, severity and date and never the encrypted reaction text; the edit takes C4.",
  },
  "app/api/family-history/route.ts": {
    domain: "profile",
    conditions: [],
    why: "Recording a relative's condition. Third-party data by design, admitted on the same reasoning the read arm was.",
  },
  "app/api/family-history/[id]/route.ts": {
    domain: "profile",
    conditions: ["C4"],
    why: "Correcting and removing one entry; the delete soft-deletes. C4 on the edit.",
  },
  "app/api/illness/episodes/[id]/route.ts": {
    domain: "illness",
    conditions: ["C4"],
    why: "Editing and deleting an episode; the delete soft-deletes. C4 on the edit.",
  },
  "app/api/encounters/[id]/route.ts": {
    domain: "profile",
    conditions: ["C4"],
    why: "Editing and deleting a visit; the delete soft-deletes and retires the visit's own appointment reminder with it, never a checkup the visit closed. C4 on the edit: the date, the status, the kind and the practitioner are filed before and after, and the encrypted reason and outcome deliberately are not.",
  },
  "app/api/encounters/[id]/questions/route.ts": {
    domain: "profile",
    conditions: [],
    why: "Adding a question to a planned visit. MANAGE rather than WRITE: it changes a visit that exists. The visit is locked and read under the resolved record, so another record's visit answers 404.",
  },
  "app/api/encounters/[id]/questions/[questionId]/route.ts": {
    domain: "profile",
    conditions: ["C3", "C4"],
    why: "Changing and removing one question of a planned visit. The delete is hard, so C3 files the visit, the question id and how many remain, and never the text; C4 on the edit names the fields that changed, not the encrypted words before and after.",
  },
  "app/api/encounters/[id]/restore/route.ts": {
    domain: "profile",
    conditions: [],
    why: "Reopening a deleted visit with its links intact.",
  },
  "app/api/measurements/blood-pressure/home-week/route.ts": {
    domain: "measurements",
    conditions: [],
    why: "Starting the record's blood pressure week. MANAGE and not WRITE, as for a check-up reminder: it makes the server remind the owner twice a day. One week runs at a time, decided under a lock on the record.",
  },
  "app/api/measurements/blood-pressure/home-week/[id]/cancel/route.ts": {
    domain: "measurements",
    conditions: [],
    why: "Ending the record's blood pressure week early. The id is looked up under the resolved record, no reading is touched and the week keeps what it held.",
  },
  "app/api/treatment-series/[id]/route.ts": {
    domain: "profile",
    conditions: ["C4"],
    why: "Editing, ending and deleting a treatment series; the delete soft-deletes and leaves every session standing as the visit it is. C4 on the edit: the count, the window and the kind are filed before and after, and the encrypted title and note deliberately are not.",
  },
  "app/api/treatment-series/[id]/restore/route.ts": {
    domain: "profile",
    conditions: [],
    why: "Reopening a deleted treatment series; its sessions name it again.",
  },
  "app/api/practitioners/[id]/route.ts": {
    domain: "profile",
    conditions: ["C4"],
    why: "Correcting and removing one address-book entry; the delete soft-deletes and leaves every visit that named it, because the reference nulls rather than cascades. C4 on the edit, over the plaintext fields only.",
  },
  "app/api/practitioners/[id]/restore/route.ts": {
    domain: "profile",
    conditions: [],
    why: "Reopening a deleted address-book entry. It does not re-attach the visits whose reference was nulled, because which visits meant this practice is not recoverable.",
  },
  "app/api/vaccinations/[id]/route.ts": {
    domain: "profile",
    conditions: ["C4"],
    why: "Correcting and removing one dose; the delete soft-deletes and deliberately does not rewind the booster reminder the dose once cleared, because tidying a transcription is not evidence the dose never happened. C4 on the edit: the date, the antigen, the dose number and the two references are filed before and after, and the encrypted note deliberately is not. The edit never re-runs the satisfy matcher, so a delegate cannot move a booster's due date by correcting a typo.",
  },
  "app/api/vaccinations/[id]/restore/route.ts": {
    domain: "profile",
    conditions: [],
    why: "Reopening a deleted dose. The document links survived the tombstone, so it comes back with its page still filed against it.",
  },
  "app/api/vaccinations/custom/[id]/route.ts": {
    domain: "profile",
    conditions: ["C4"],
    why: "Correcting and removing one vaccine definition. The removal soft-deletes it and lets go of the doses that named it, each keeping a name, so no dose leaves the record; the audit row names the definition and how many doses it let go. C4 on the edit: the antigens, the series length and the booster interval are filed before and after, and a rename is named, never quoted. Neither verb re-runs the booster satisfy matcher, so a delegate cannot move a booster's due date by correcting a definition.",
  },
  "app/api/illness/episodes/[id]/resolve/route.ts": {
    domain: "illness",
    conditions: [],
    why: "Closing an episode.",
  },
  "app/api/illness/episodes/[id]/restore/route.ts": {
    domain: "illness",
    conditions: [],
    why: "Reopening a deleted episode with its day logs intact.",
  },
  "app/api/illness/episodes/[id]/day-logs/route.ts": {
    domain: "illness",
    conditions: ["C3"],
    why: "Writing a day of an episode. The upsert revives a tombstoned day and replaces that day's symptom links, so C3 names the date, the previous symptom set, and the revival.",
  },
  "app/api/symptoms/definitions/route.ts": {
    domain: "illness",
    conditions: ["C1"],
    why: "Defining a symptom on the record. Capped at eight active ones; C1 so a manager burns their own bucket rather than the owner's.",
  },
  "app/api/symptoms/definitions/[id]/route.ts": {
    domain: "illness",
    conditions: ["C1", "C3", "C4"],
    why: "Renaming, hiding and deleting a symptom. Hiding keeps the history; the purge is hard and takes the occurrences with it, so C3 names the definition and the count. C4 on the edit, over the plaintext fields only; a rename is named, never quoted. C1 on the bucket.",
  },
  "app/api/symptoms/events/[id]/route.ts": {
    domain: "illness",
    conditions: ["C3", "C4"],
    why: "Correcting and removing one occurrence. The delete is hard, so C3 carries its time and intensity; C4 on the edit, the encrypted note named and never quoted.",
  },
  "app/api/seizures/events/[id]/route.ts": {
    domain: "illness",
    conditions: ["C3", "C4"],
    why: "Adding details to, correcting and removing one seizure. The delete is hard, so C3 files its time, type id, count and how many intakes it undid; C4 on the edit over the plaintext scalars, the encrypted notes named and never quoted.",
  },
  "app/api/seizures/events/[id]/rescue/[doseId]/route.ts": {
    domain: "illness",
    conditions: ["C3", "C4"],
    why: "Recording whether a rescue dose worked, correcting it, or removing it. The delete is hard and undoes the intake the dose wrote on the medication, so C3 names the medication and the time; C4 on the edit.",
  },
  "app/api/seizures/types/route.ts": {
    domain: "illness",
    conditions: [],
    why: "Setting up a seizure type with its rescue plan on the record. Capped at twelve active types; the name and plan are encrypted and never filed.",
  },
  "app/api/seizures/types/[id]/route.ts": {
    domain: "illness",
    conditions: ["C3", "C4"],
    why: "Editing, archiving and deleting a seizure type. A type any seizure names cannot be deleted, only archived, so no recorded seizure loses its type; C3 on the delete, C4 on the edit with the name and plan named, never quoted.",
  },
  "app/api/seizures/settings/route.ts": {
    domain: "illness",
    conditions: ["C4"],
    why: "Setting the record's cluster rule. C4: the rule it had before is filed beside the new one.",
  },
  "app/api/mood-entries/route.ts": {
    domain: "mind",
    conditions: ["C6"],
    why: "Recording a mood observation. C6: the delegated arm refuses `externalId`, which is the sync client's upsert handle and not a person's.",
  },
  "app/api/mood-entries/[id]/route.ts": {
    domain: "mind",
    conditions: ["C4"],
    why: "Editing and deleting an entry; the delete soft-deletes. C4 on the edit.",
  },
  "app/api/mood-entries/bulk-delete/route.ts": {
    domain: "mind",
    conditions: ["C1"],
    why: "Tombstoning a selection. C1.",
  },
  "app/api/mood-entries/restore/route.ts": {
    domain: "mind",
    conditions: ["C1"],
    why: "Undoing it. C1.",
  },
  "app/api/mental-health/assessments/route.ts": {
    domain: "mind",
    conditions: ["C1", "C2"],
    why: "Recording a screener administered by the manager. C1, and C2 because the crisis-resource copy must be in the language of the person holding the phone.",
  },
  "app/api/cycle/cycles/[id]/route.ts": {
    domain: "cycle",
    conditions: [],
    why: "Deleting one cycle; soft, audited, tombstoned to sync.",
  },
  "app/api/cycle/day-logs/route.ts": {
    domain: "cycle",
    conditions: ["C4"],
    why: "Writing a day of the cycle log. The upsert replaces the day, so C4 names the date and the fields replaced.",
  },
  "app/api/cycle/day-logs/[id]/route.ts": {
    domain: "cycle",
    conditions: ["C4"],
    why: "Editing and deleting one day; the delete soft-deletes. C4 on the edit.",
  },
  "app/api/cycle/period/route.ts": {
    domain: "cycle",
    conditions: ["C4"],
    why: "Setting a period boundary, which re-anchors the neighbouring cycles. C4 on the dates it moves.",
  },
  "app/api/cycle/symptoms/custom/route.ts": {
    domain: "cycle",
    conditions: ["C1"],
    why: "Adding to the record's own symptom vocabulary. C1.",
  },
  "app/api/medications/categories/route.ts": {
    domain: "medications",
    conditions: ["C1"],
    why: "Adding to the record's own medication category vocabulary, the cycle symptom precedent. C1.",
  },
  "app/api/medications/[id]/route.ts": {
    domain: "medications",
    conditions: ["C4", "C7"],
    why: "Replacing a medication and its schedule. C4, and C7 because the previous cadence and the tombstoned pending slots are the only unrecoverable part. The DELETE beside it follows the owner rule (`requireAuth`).",
  },
  "app/api/medications/[id]/courses/end/route.ts": {
    domain: "medications",
    conditions: ["C4"],
    why: "Ending the running course at this instant, which the medication's PUT already admitted as an end date. C4: the end the course had before is filed beside the new one, with the count of pending slots it took.",
  },
  "app/api/medications/[id]/ingredients/route.ts": {
    domain: "medications",
    conditions: ["C1", "C4"],
    why: "Replacing a supplement's composition (v1.43), which rewrites what every taken dose adds to the record's micronutrients. C1, and C4 because the replaced composition is filed as one comparable line. The recompute it queues is arithmetic, not generation.",
  },
  "app/api/medications/[id]/schedule-revisions/route.ts": {
    domain: "medications",
    conditions: [],
    why: "Archiving a schedule era the compliance engine reads.",
  },
  "app/api/medications/[id]/schedule-revisions/[revisionId]/route.ts": {
    domain: "medications",
    conditions: ["C3", "C4"],
    why: "Editing and deleting an era; the delete is hard, so C3 carries its dates and dose. C4 on the edit.",
  },
  "app/api/medications/[id]/inventory/route.ts": {
    domain: "medications",
    conditions: ["C1"],
    why: "Recording stock the low-stock notification reads. C1.",
  },
  "app/api/medications/[id]/inventory/[itemId]/route.ts": {
    domain: "medications",
    conditions: ["C3", "C4"],
    why: "Editing and deleting a stock item; the delete is hard and already carries its final state, so C3 adds the label and expiry. C4 on the edit.",
  },
  "app/api/medications/[id]/side-effects/[logId]/route.ts": {
    domain: "medications",
    conditions: [],
    why: "Removing a side-effect record. The one hard delete in the tree whose details already reconstruct.",
  },
  "app/api/medications/[id]/glp1/route.ts": {
    domain: "medications",
    conditions: ["C1"],
    why: "Recording a titration step. C1.",
  },
  "app/api/medications/[id]/glp1/dose-changes/route.ts": {
    domain: "medications",
    conditions: ["C1", "C3"],
    why: "Removing a titration step by its client id. The removal is hard and files the step's dose and date (C3); it burns the actor's bucket (C1).",
  },
  "app/api/medications/[id]/glp1/dose-changes/[doseChangeId]/route.ts": {
    domain: "medications",
    conditions: ["C1", "C3", "C4"],
    why: "Correcting and removing a titration step. The correction files the previous dose, unit and date (C4); the removal is hard and files the step's dose and date (C3); both burn the actor's bucket (C1).",
  },
  "app/api/medications/[id]/intake/[eventId]/route.ts": {
    domain: "medications",
    conditions: ["C4", "C8"],
    why: "Correcting and deleting a dose. The correction tombstones and re-creates, so C8 preserves the original's source and C4 names what changed; the delete soft-deletes.",
  },
  "app/api/medications/[id]/intake/bulk-delete/route.ts": {
    domain: "medications",
    conditions: ["C1"],
    why: "Tombstoning a run of doses. C1.",
  },
  "app/api/medications/[id]/intake/purge/route.ts": {
    domain: "medications",
    conditions: [],
    why: "Clearing a medication's intake history. Tombstones since the delegated-write release and drops only recomputable rollups.",
  },
  "app/api/medications/[id]/intake/import/route.ts": {
    domain: "medications",
    conditions: ["C1", "C9"],
    why: "Importing a dose history for one medication. Additive with duplicates skipped and honest provenance. C1, C9.",
  },
  "app/api/medications/[id]/intake/import/[jobId]/status/route.ts": {
    domain: "medications",
    conditions: [],
    why: "Polling a one-medication import requires the same record MANAGE capability that admitted it, but creates no data or audit row.",
  },
  "app/api/medications/intake/dose-history-import/route.ts": {
    domain: "medications",
    conditions: ["C1", "C9"],
    why: "The whole-regimen form of the same import, same worker, same properties. C1, C9.",
  },
  "app/api/medications/intake/dose-history-import/[jobId]/status/route.ts": {
    domain: "medications",
    conditions: [],
    why: "Polling an account-wide import requires the same record MANAGE capability that admitted it, but creates no data or audit row.",
  },
  "app/api/nutrients/water/route.ts": {
    domain: "measurements",
    conditions: ["C1", "C4"],
    why: "Logging hydration. It overwrites a day total with no per-entry ledger, so C4 carries the previous total; C1 on the bucket.",
  },
  "app/api/insights/biomarker-assessment/route.ts": {
    domain: "record",
    conditions: ["C5"],
    why: "Reading the generated biomarker assessment. C5: a cache miss must not enqueue generation on a delegated path.",
  },
  "app/api/insights/blood-pressure-status/route.ts": {
    domain: "record",
    conditions: ["C5"],
    why: "The generated blood-pressure assessment. C5.",
  },
  "app/api/insights/bmi-status/route.ts": {
    domain: "record",
    conditions: ["C5"],
    why: "The generated BMI assessment. C5.",
  },
  "app/api/insights/medication-compliance-status/route.ts": {
    domain: "record",
    conditions: ["C5"],
    why: "The generated compliance assessment. C5.",
  },
  "app/api/insights/metric-status/route.ts": {
    domain: "record",
    conditions: ["C5"],
    why: "The generic per-metric assessment, and the widest of them. C5.",
  },
  "app/api/insights/mood-status/route.ts": {
    domain: "record",
    conditions: ["C5"],
    why: "The generated mood assessment. C5.",
  },
  "app/api/insights/pulse-status/route.ts": {
    domain: "record",
    conditions: ["C5"],
    why: "The generated pulse assessment. C5.",
  },
  "app/api/insights/weight-status/route.ts": {
    domain: "record",
    conditions: ["C5"],
    why: "The generated weight assessment. C5.",
  },
  "app/api/insights/narrative/route.ts": {
    domain: "record",
    conditions: ["C5"],
    why: "The period narrative. It warms unconditionally rather than on a miss, so C5 matters more here than anywhere.",
  },
  "app/api/insights/derived/route.ts": {
    domain: "record",
    conditions: ["C5"],
    why: "The derived-score assessment, AI-warmed. C5.",
  },
  "app/api/insights/derived/batch/route.ts": {
    domain: "record",
    conditions: ["C1"],
    why: "The deterministic batch form of the same read, no provider on this one. C1.",
  },
  "app/api/insights/breathing-screening/route.ts": {
    domain: "record",
    conditions: [],
    why: "A deterministic screening read over the record's own data.",
  },
  "app/api/insights/cards/route.ts": {
    domain: "record",
    conditions: [],
    why: "The alert cards, from a rule engine rather than a provider.",
  },
  "app/api/insights/coach-read/route.ts": {
    domain: "record",
    conditions: [],
    why: "The two server-authoritative lines above a metric chart. Pure compute, no provider, no cache table.",
  },
  "app/api/insights/comprehensive/route.ts": {
    domain: "record",
    conditions: [],
    why: "The heaviest SQL aggregation in the product, cached per record; no provider on the path.",
  },
  "app/api/insights/correlations/route.ts": {
    domain: "record",
    conditions: [],
    why: "Correlations over the record's own series. No LLM, no cache table.",
  },
  "app/api/insights/glp1-timeline/route.ts": {
    domain: "record",
    conditions: [],
    why: "The titration timeline.",
  },
  "app/api/insights/health-status/route.ts": {
    domain: "record",
    conditions: [],
    why: "The composite status read.",
  },
  "app/api/insights/labs-changes/route.ts": {
    domain: "record",
    conditions: [],
    why: "What moved in the record's labs.",
  },
  "app/api/insights/patterns/route.ts": {
    domain: "record",
    conditions: [],
    why: "The record's correlation patterns.",
  },
  "app/api/insights/patterns/[id]/route.ts": {
    domain: "record",
    conditions: [],
    why: "Dismissing one pattern. The dismissal stores its own evidence hash and effect size, so it reverses and reads back.",
  },
  "app/api/insights/intraday/route.ts": {
    domain: "record",
    conditions: [],
    why: "The intraday SpO2 and HRV series.",
  },
  "app/api/insights/pulse/intraday/route.ts": {
    domain: "record",
    conditions: [],
    why: "The intraday pulse series.",
  },
  "app/api/insights/rhythm-events/route.ts": {
    domain: "record",
    conditions: [],
    why: "Rhythm events over the record's own recordings.",
  },
  "app/api/insights/score-history/route.ts": {
    domain: "record",
    conditions: [],
    why: "A score's daily course, read from the same rows the score pages and the day view read. Deterministic, no provider, nothing enqueued.",
  },
  "app/api/insights/ecg/route.ts": {
    domain: "record",
    conditions: [],
    why: "Listing the record's ECG recordings. The POST arm beside it is a device ingest and stays refused.",
  },
  "app/api/insights/ecg/[id]/route.ts": {
    domain: "record",
    conditions: [],
    why: "One ECG recording of the record.",
  },
  "app/api/dashboard/summary/route.ts": {
    domain: "record",
    conditions: [],
    why: "The record's summary strip, beside the snapshot that is already delegable.",
  },
  "app/api/export/health-record/route.ts": {
    domain: "record",
    conditions: ["C1"],
    why: "The doctor report, a guardian in the paediatrician's office, and the one export surface an invited manager reaches. C1 moves the shared export bucket to the actor.",
  },
};

/**
 * v1.37.0 — route modules permitted to administer a MANAGED PROFILE: a record
 * belonging to somebody who cannot run their own.
 *
 * The other empty literal, and the more dangerous one. Its members are the
 * identity and reach surfaces — settings, integrations, notification routing,
 * grant management, AI configuration and consent, export, deletion — which are
 * refused on an adult's record at every grant level and reachable here only
 * because a managed profile has no self to reserve them for. `requireGuardianAuth`
 * gates them on the profile marker and not on the grant, so no future argument
 * about what MANAGE means can reach them.
 *
 * Same reasoning about the emptiness, same non-zero evidence in the leg, plus
 * one anchor the other lists do not need: the resolver has to be exported from
 * the auth layer, or "no module reaches it" would be true because the symbol
 * had been renamed rather than because no module reaches it.
 */
const GUARDIAN_ROUTES: Record<string, string> = {
  "app/api/record-settings/route.ts":
    "The managed record's settings descriptor; it is refused for an adult record even with MANAGE.",
  "app/api/record-settings/integrations/route.ts":
    "Verified integration connection status for the managed record, without any provider control surface.",
  "app/api/record-settings/[family]/route.ts":
    "The closed, field-specific managed-record configuration DTOs; identity and credentials remain excluded.",
  "app/api/record-settings/integrations/[provider]/connect/route.ts":
    "Starts an OAuth connect for the managed record a guardian administers. It returns the consent URL and the state names the managed record; the callback re-checks the browser's live MANAGE grant before any token lands. Refused on an adult record by the marker, at every grant level.",
  "app/api/record-settings/integrations/[provider]/disconnect/route.ts":
    "Disconnects a provider from the managed record a guardian administers, through the same disconnect the owner runs. Imported data stays. Refused on an adult record by the marker, at every grant level.",
  "app/api/cycle/feed-subscription/route.ts":
    "The record's cycle calendar subscription (#1350): status, turning it on, its options, turning it off. A standing credential whose contents land in a third party's calendar cloud, so only the person the dates are about or the guardian of a managed profile may hold one; refused on an adult record at every grant level, MANAGE included. Cookie-only, fresh proof on the mint; the feed re-reads the grant and the marker on every fetch and a handover claim revokes it.",
  "app/api/cycle/feed-subscription/rotate/route.ts":
    "A new link for the record's cycle calendar subscription, the old one revoked in the same transaction (#1350). Same argument as the subscription route: owner or managed-profile guardian only, cookie-only, fresh proof.",
  "app/api/settings/report-schedule/route.ts":
    "The scheduled doctor report, a standing instruction that files a report into the record's vault every month, quarter or year. Only the person the record is about sets one, or the guardian of a managed profile, which has nobody who signs in to set it; refused on an adult record at every grant level, MANAGE included. The job re-checks both modules on every run.",
  "app/api/emergency-card/route.ts":
    "The emergency card. The person's own card for their own pocket, and for a managed profile (a child, a parent with dementia) the card its guardian carries for it. Refused on an adult record at every grant level: carrying another adult's emergency facts is that adult's decision.",
  "app/api/emergency-card/offline/route.ts":
    "The offline copy of the card, a file the holder keeps. The owner's own, or a managed profile's for its guardian; refused on an adult record at every grant level.",
  "app/api/emergency-card/wallet/route.ts":
    "The printed wallet card, with the QR code of the record's own link, in the printing person's language. The owner's own, or a managed profile's for its guardian; refused on an adult record at every grant level.",
  "app/api/emergency-card/link/route.ts":
    "The emergency card link, a standing URL credential printed on a card a stranger scans. Only the person the card is about, or the guardian of a managed profile, may make one; refused on an adult record at every grant level. Cookie-only, fresh proof of the person at the keyboard on the mint.",
  "app/api/emergency-card/wallet/apple/route.ts":
    "The emergency card's Apple Wallet pass (v1.50): its status, making it and withdrawing it. The pass carries its own standing URL credential in its QR code, so only the person the card is about, or the guardian of a managed profile, may make one; refused on an adult record at every grant level. Making and withdrawing are cookie-only, making needs a fresh proof; the status also answers the app's full-access token.",
  "app/api/emergency-card/wallet/apple/pass/route.ts":
    "The signed `.pkpass` of that pass, for the owner's Wallet or a managed profile's guardian. Same admission as the pass itself; cookie or the app's full-access token, refused on an adult record at every grant level.",
  "app/api/emergency-card/wallet/apple/relay-hint/route.ts":
    "The caller's no to the Wallet relay prompt on the card (v1.50). It writes only the caller's own interface flag, never the record; admitted wherever the card's Wallet action is, so a guardian on a managed profile's card can answer it there, and refused on an adult record at every grant level like the rest of the card.",
  "app/api/emergency-card/wallet/apple/ready-push/dismiss/route.ts":
    "The caller's no to the Wallet ready push (v1.50), reported by the app. It writes only the caller's own notification flag, never the record; admitted where the card's other Wallet routes are, and refused on an adult record at every grant level like the rest of the card.",
  "app/api/onboarding/extras/route.ts":
    "Presence only (counts, never contents) of the optional parts of a first setup, deprecated and removed in 2.0: the emergency card, care calendar and report schedule a managed profile's guardian holds, plus the person-only parts on one's own record. Read only. Refused on an adult record at every grant level.",
  "app/api/care/feed-subscription/route.ts":
    "The record's care calendar subscription (appointments, check-ups, booster dates), a standing URL credential whose contents land in a third party's calendar cloud. Like the cycle feed: the person the dates are about, or the guardian of a managed profile, whose appointments they keep; refused on an adult record at every grant level, MANAGE included. Cookie-only, fresh proof on the mint.",
};

/**
 * #1403 — route modules whose arms declare `requireRecordAuth("guardian", …)`:
 * a change only the record's owner or a managed profile's guardian may make.
 *
 * A subset of {@link DELEGABLE_ROUTES} (each is health data in a section, so
 * the section column lives there) frozen a second time here, because the
 * people it admits are a different set from every level above: a MANAGE grant
 * on a record carrying the managed-profile marker, and nobody on an adult's
 * record at any level. A route joining this list widens what a guardian may do
 * and is the diff to review; a route that should have joined it and declared
 * `"manage"` instead would open the vault to every adult manager, which is
 * what leg (g) and `domain-write-support-guard.test.ts` would show.
 *
 * Every member with a mutating guardian arm files its rows through
 * `auditLog`, for the reason the write literal states: the actor column is the
 * only trail of who did it.
 */
const DELEGABLE_GUARDIAN_ROUTES: Record<string, string> = {
  "app/api/documents/inbound/route.ts":
    "The vault upload. The file lands on the resolved record, counts against its quota, and the AI work it queues follows the record's capability under the guardian's authority. The importer's `documents:write` token is refused under any selector before a grant is read.",
  "app/api/documents/inbound/[id]/route.ts":
    "Renaming, retyping, re-dating and re-linking a document, and moving it to Recently deleted. Links are narrowed to the record and re-checked against the sections the grant opens.",
  "app/api/documents/inbound/[id]/restore/route.ts":
    "Restoring a deleted document, through the shared restore with its duplicate check and import-ledger cleanup.",
  "app/api/documents/inbound/deleted/route.ts":
    "The list the restore is chosen from. Read only; it writes nothing and so files nothing.",
  "app/api/documents/inbound/bulk/route.ts":
    "The batched form of the single-document verbs above, one audit row per batch.",
  "app/api/documents/inbound/[id]/extract/route.ts":
    "Reading a document's values into staged facts. The record's capability, consent and provider, the egress re-check on the pick, the record's budget.",
  "app/api/documents/inbound/[id]/suggest/route.ts":
    "A filing draft from a model, written nowhere.",
  "app/api/documents/inbound/[id]/summary/route.ts":
    "A summary or the transcribed text, on request.",
  "app/api/documents/inbound/[id]/index/route.ts":
    "Making one document searchable, and the lab staging it continues into.",
  "app/api/documents/inbound/[id]/lab-values/route.ts":
    "Reading a lab report's values by rule into staged facts, from the record's stored text; no model, no egress.",
  "app/api/documents/inbound/reindex/route.ts":
    "Queueing the record's unindexed documents; the worker re-checks the record's capability.",
  "app/api/documents/inbound/[id]/chat/route.ts":
    "Asking about one document, and reading the record's threads about it.",
  "app/api/documents/inbound/[id]/facts/[factId]/route.ts":
    "Correcting a staged value before confirmation.",
  "app/api/documents/inbound/[id]/confirm/route.ts":
    "Confirming staged values into the record's labs, conditions or medications, per section the grant opens.",
  "app/api/documents/inbound/capability/route.ts":
    "The AI transport probe the vault needs to offer the actions. Read only.",
  "app/api/ai-runs/[id]/route.ts":
    "Polling a background run the guardian queued. Read only.",
  // #1408 -- a managed profile's guardian runs its medication schedule.
  "app/api/medications/[id]/courses/route.ts":
    "Starting a course on the resolved record, through the course service that re-projects the medication's window in the same transaction. Audited; the row names the guardian.",
  "app/api/medications/[id]/courses/[courseId]/route.ts":
    "Editing or removing one course, the same service and the same audit as the start.",
  "app/api/medications/[id]/efficacy/target/route.ts":
    "Pinning or clearing what the Effect view follows. Audited on both arms; the row names the guardian.",
};

/**
 * Route modules that deliberately resolve the ACTOR and keep working under a
 * switch, because they serve the caller's own account and nothing of the
 * owner's.
 *
 * The intended members are the surfaces a switched session needs in order to
 * stay usable and to get back out: the account bootstrap payload, the switch
 * endpoint, logout, the native refresh route, the locale setter. Four of them
 * exist so far. The rest arrive as their own diffs here; naming them before
 * they exist would freeze a guess.
 *
 * Note that "the caller's own thing" is the test, not "read-only": the locale
 * setter WRITES, and writes to the caller's own row resolved from their own
 * session. No grant is consulted because none is needed.
 */
const ACTOR_ROUTES: Record<string, string> = {
  "app/api/account/switch/route.ts":
    "The way back out. Every other route refuses under a switch, so if this one did too a browser could enter a record and never leave it. It reads and writes exactly one row — the caller's own session — renders nothing of the owner's, and grants nothing: the account it stamps is validated against a live grant first, and the stamp is re-checked on every request after.",
  "app/api/auth/me/route.ts":
    "The app shell reads it on every boot, including while a switch is on: the switcher, the banner naming whose record is open, and the route back out all bind this payload. Every field it returns is the caller's own — their preferences, their modules, their identity — and the one field about the switch says only which records they may open and which they are inside. It reads no row of the owner's, and its `accountAccess` block grants nothing: the resolver re-checks the grant on every delegated request regardless of what this payload said a moment ago.",
  "app/api/auth/me/dismissed-hints/route.ts":
    "The one-time hints the person has put away. `/api/auth/me` publishes the list from the caller's own row, so the write lands on the same row: written to the record's, a guardian's closed hint would come back on reload and the profile's list would hold choices nobody reads. It reads and writes the caller's row only and reveals nothing of the owner's.",
  "app/api/auth/me/show-nav-counts/route.ts":
    "Whether the person's navigation shows its counts. Read on `/api/auth/me` from the caller's own row, so written there too; under a switch it changes the guardian's chrome, not a setting of the record.",
  "app/api/auth/me/locale/route.ts":
    "The UI language belongs to the person reading the screen, never to the record on it. Under a record scope this would transplant a delegate's choice onto the owner's row and send the owner's cron mail in a language they may not read. It has to keep working rather than merely refuse safely: the switcher's mount-time backfill fires on every page load, including the shared dashboard.",
  "app/api/settings/module-list-layout/route.ts":
    "How the person's own labs, illness and checkups lists are laid out: card or list view, manual order, sort. It reads and writes the caller's own row only. Inside another record the ids of a saved order simply match nothing and the list keeps the server order, so serving the person's own choice there reveals nothing of the owner's and grants nothing; refusing it under a switch broke the list controls in exactly the context they are used in.",
  "app/api/feature-flags/route.ts":
    "Reads the `AppSettings` singleton and no user row at all, so there is no record for a switch to substitute. It answers about the deployment, which for this purpose is the caller's side of the request; the shell gates the Coach launcher and the assistant surfaces on it, so a 403 here is a piece of chrome deciding it does not exist.",
};

/**
 * Entries across all five lists. Pinned so that the reason-loop below cannot
 * stay a formality by accident: every addition has to be counted here as well
 * as listed above, which is one more place a careless admission has to pass.
 *
 * v1.37.0 — 69 → 190 as the MANAGE perimeter lands: 51 modules join the
 * delegable list (108), and the manage literal fills with 70. The guardian
 * literal is still empty, so the number moves again when it fills. It is one
 * number rather than one per list on purpose: filling either of the new
 * literals collides here by construction, so two people filling them at once
 * find out from the merge rather than from production. Import-status polling
 * adds two record entries and two MANAGE entries: 190 → 194. Managed-record
 * settings add two guardian-only entries: 194 → 196. Field-specific
 * managed-record configuration adds one more: 196 → 197. The bounded
 * read-only profile summary makes the next explicit admission: 197 → 198.
 * The two initial Cycle reads follow as separate, scoped admissions: 198 → 200.
 * The mood day's linked figures, read-only, add one: 200 -> 201. The visit
 * record and its address book bring twelve: 201 -> 213. The mood prognosis,
 * read-only and admitted on the whole record for the same reason as the linked
 * figures, adds one: 213 -> 214. The visit-suggestion read, which serves the
 * three incidental-linking moments from the same rule, adds one: 214 -> 215.
 *
 * v1.38.0 -- the immunization log adds six: two reads and one restore on the
 * record list, one create on the write literal, and the edit/delete pair plus
 * the restore on the manage literal. 215 -> 221.
 *
 * v1.37.20 (#223 / iOS #68) -- Vorsorge skip/snooze adds five: skip, snooze
 * and the completion-ledger history read on the record list, plus skip and
 * snooze on the manage literal. 224 -> 229.
 *
 * The screener detail read adds one: the per-administration read that
 * decrypts the stored item answers, on the record list at the same level as
 * the screener history beside it. 229 -> 230.
 *
 * v1.39.1 -- the procedure history adds one: a read on the record list at the
 * level and domain of the visit list it is a view of. 230 -> 231.
 *
 * v1.39.2 -- the body-site view adds one: a read on the record list in the
 * visits' domain, with conditions joined only under an illness grant.
 * 231 -> 232.
 *
 * v1.40 -- the custom medication categories add two: the vocabulary read on
 * the record list and its create on the manage literal, the cycle symptom
 * precedent. Rename and delete stay owner-only.
 * v1.40 -- person-defined symptoms add eight: four modules on the record
 * list, the occurrence create on the write literal, and the definition create,
 * the definition edit/delete and the occurrence edit/delete on the manage
 * literal. 232 -> 242 with both.
 *
 * v1.42 -- the person's own vaccine definitions (#1005) add four: both
 * modules on the record list, the create on the write literal and the
 * edit/delete on the manage literal. 242 -> 246.
 *
 * v1.42 -- the day view and the timeline add five reads on the record list:
 * the day, the day index, the timeline, its readiness inventory and the
 * life-event list in `profile`. 246 -> 251.
 *
 * v1.42 -- the visit preparation joins the record list beside the day, and
 * the life-event writes join it with their audit rows: the edit/delete module
 * on the record list, the create and the edit/delete on the manage literal.
 * 251 -> 255.
 *
 * v1.42 -- the document vault's presentation read joins the record list
 * beside the rest of the vault; its PUT stays bare. 255 -> 256.
 *
 * v1.42 -- life events leave every list: they are owner-only in this
 * release (no share level was worded for them), so both modules take a bare
 * `requireAuth()` and drop off the record list and the manage literal.
 * 256 -> 252.
 *
 * v1.42 — the score-history read joins the record list and the manage
 * literal (a score's daily course, MANAGE like the derived score itself).
 * 252 -> 254.
 *
 * v1.42.4 -- the Labs list's per-marker overview joins the record list
 * beside `GET /api/labs`, the rows it groups. 255 -> 256.
 *
 * v1.43 -- two reads join the record list: the life circumstances beside the
 * facts (`profile`) and the nutrient catalogue beside the nutrient reads
 * (`measurements`). The biomarker DELETE joins the manage literal on a module
 * that was already there. 256 -> 258.
 *
 * v1.43 -- merging biomarkers joins the record list and the manage literal
 * (D1223). 258 -> 260.
 *
 * v1.43 -- a supplement's composition joins the record list and the manage
 * literal: its PUT replaces the composition every taken dose counts with.
 * 260 -> 262.
 *
 * v1.43 -- AUDIT-C's create and soft delete join the record list and the
 * manage literal under `profile`, the level allergies are written at.
 * 262 -> 266.
 *
 * v1.44 -- a guardian connects and disconnects a managed profile's OAuth
 * providers: two guardian-only entries. 266 -> 268.
 *
 * v1.44 -- the module list layout and the preview-feature switch are the
 * person's own presentation and join the actor list. 268 -> 270.
 *
 * v1.44 -- three readable routes join the record list: the activity calendar
 * read and the two source provenance reads (one day, and two sources side by
 * side). The activity goals route does not: setting or changing goals stays
 * owner-only, and a delegate sees the goals only as the calendar reports them.
 * 270 -> 273.
 *
 * The preview-feature switch went with its column in the next release; the
 * topic pages it was kept for were dropped. 273 -> 272.
 *
 * Ending a running course (#1280) joins the record list and the
 * manage literal: it was refused under a switch while the medication's PUT,
 * which used to carry the end, admitted a manager. 272 -> 274.
 *
 * The cycle calendar subscription (#1350) and its rotate join the guardian
 * list: a standing credential to a third-party calendar is the owner's to
 * make, or a managed profile's guardian's, never an adult record's delegate's.
 * 276 -> 278.
 *
 * The Insights presence read joins the record list and the manage literal:
 * the tab strip's gate over the overview, counts and flags only. 277 -> 279.
 *
 * The seizure diary (#1368) adds fifteen: eight modules on the
 * record list in `illness`, the seizure and rescue-dose creates on the write
 * literal, and the seizure, rescue-dose and type edits/deletes, the type
 * create and the cluster rule on the manage literal. 279 -> 294.
 *
 * Correcting and removing a GLP-1 dose step joins the manage literal: the
 * step's PATCH and DELETE. With the diary, 279 -> 296.
 *
 * #1403 -- a managed profile's guardian runs the vault: the restore, the
 * Recently deleted list and the bulk actions join the record list, and the
 * new guardian literal holds the five modules with a `"guardian"` arm.
 * 279 -> 287.
 *
 * #1403 -- the guardian finishes what an upload starts: the document AI
 * actions, the staged-fact edit and confirm, the AI transport probe and the
 * background-run poll join the record list and the guardian literal.
 * 287 -> 307.
 *
 * Together, the diary, the dose step and the vault: 279 -> 324.
 *
 * #1408 -- a managed profile's medication detail page: the compliance, dose
 * history and Effect reads join the record list, and the course writes and
 * the Effect target join both the record list and the guardian literal.
 * 324 -> 333.
 *
 * The care calendar subscription joins the actor list: its feed is only ever
 * the caller's own. 333 -> 334.
 *
 * The energy balance read joins the record list, read-only. 334 -> 335.
 *
 * The emergency card's four routes join the actor list: the card, its
 * offline copy, its wallet PDF and its link are only ever the caller's own.
 * 336 -> 340.
 *
 * Removing a titration step by its client id joins the record list and the
 * manage literal. 340 -> 342.
 *
 * 1.49: the getting-started checklist's optional-row presence read joins the
 * guardian list. 342 -> 343.
 *
 * Reading a lab report's values by rule, with no model (`lab-values`), joins
 * the record list and the guardian list. 352 -> 354.
 *
 * The context marks on metric charts (`insights/context`) join the record
 * list. 354 -> 355.
 *
 * The dismissed hints and the navigation counts join the actor list: both are
 * read on `/api/auth/me` from the caller's own row, so both are written
 * there. 358 -> 360.
 *
 * #1615 reached the managed profile's guardian through the owner rule
 * (`requireAuth`), so the medication DELETE and the custom category and
 * symptom edits join no list here.
 *
 * Imaging exams (#1672) join the record, write and manage lists: the list and
 * detail routes, the create arm, and the edit and delete. 360 -> 364.
 *
 * The SpO2 and HRV day read (`insights/intraday`) joins the record list and
 * the manage literal, beside the pulse day read. 369 -> 371.
 *
 * "Delete all matching" (`measurements/delete-matching`) leaves the record
 * list and the manage literal: the owner rule (`requireAuth`), because every
 * reading it matches is stamped as the person's own deletion. 371 -> 369.
 *
 * The address book's suggestions (`practitioners/suggestions`) join the record
 * list beside the address book itself. 369 -> 370.
 *
 * The night rating (`sleep/rating`, v1.51) joins the record and write lists.
 * 370 -> 372.
 *
 * The presence answer (`insights/presence`) and the GLP-1 plateau note
 * (`insights/glp1-plateau`) leave the manage literal: both are reads that a
 * page a read grant opens depends on, so they declare read level (leg (k)).
 * 372 -> 370.
 *
 * The questions of a planned visit (`encounters/[id]/questions` and its item
 * route) join the record list and the manage literal. 370 -> 374.
 *
 * The questionnaire text (`mental-health/wording`) joins the record list
 * beside the screener history. 374 -> 375.
 *
 * The blood pressure week (`measurements/blood-pressure/home-week` and its
 * cancel route) joins the record and write lists. 375 -> 379.
 * The recommended check-ups join the record list. 379 -> 380.
 * The timeline's comparison joins it. 380 -> 381.
 * A timeline value's usual range joins it. 381 -> 382.
 */
const FROZEN_ENTRY_COUNT = 382;

/**
 * The two surfaces that authenticate a Bearer token outside `requireAuth` —
 * frozen as a set by `bearer-scope-enforcement-guard.test.ts`, repeated here
 * for the one property that guard does not cover: neither may reach either new
 * resolver. Both hand-roll their own token resolution, so neither would inherit
 * the refusal arms that make the switch fail closed.
 *
 * The value is the identifier that proves the file is still that surface. If a
 * file stops resolving a Bearer token, the "it never reaches the resolvers"
 * assertion below becomes true for the wrong reason, so the anchor is checked
 * first.
 */
const OUT_OF_BAND_BEARER: Record<string, string> = {
  // Hand-rolled `tokenHash` lookup; gates on the per-medication grant.
  "app/api/ingest/medication/route.ts": "tokenHash",
  // Resolves through `resolveMcpAuthContext`, the MCP edge of the resolver.
  "app/mcp/route.ts": "resolveMcpAuthContext",
};

/* -------------------------------------------------------------------------- */
/* The matcher's own proof                                                    */
/* -------------------------------------------------------------------------- */

describe("the matchers see what they look for", () => {
  /**
   * These run against strings, not the tree, and they are the reason the empty
   * allowlists above mean anything. Every leg below reports "no route calls
   * these resolvers". That sentence is worth exactly as much as the evidence
   * that the matcher could have said otherwise.
   */
  const DELEGABLE_MODULE = `
    import { apiHandler, requireRecordAuth } from "@/lib/api-handler";
    import { apiSuccess } from "@/lib/api-response";

    export const GET = apiHandler(async () => {
      const { user, actor } = await requireRecordAuth("read", "measurements");
      return apiSuccess({ owner: user.id, actor: actor.id });
    });
  `;

  const ALIASED_MODULE = `
    import { requireRecordAuth as resolveRecord } from "@/lib/api-handler";

    export const GET = apiHandler(async () => {
      const { user } = await resolveRecord("read", "labs");
      return apiSuccess({ id: user.id });
    });
  `;

  const NAMESPACE_MODULE = `
    import * as auth from "@/lib/api-handler";

    export const GET = auth.apiHandler(async () => {
      const { user } = await auth.requireActorAuth();
      return apiSuccess({ id: user.id });
    });
  `;

  const PROSE_ONLY_MODULE = `
    /**
     * Not delegable: requireRecordAuth would substitute the data scope, and
     * this route reads the caller's own notification channels. requireAdmin is
     * not used either.
     */
    import { apiHandler, requireAuth } from "@/lib/api-handler";

    const NOTE = "requireActorAuth";

    export const GET = apiHandler(async () => {
      const { user } = await requireAuth();
      return apiSuccess({ id: user.id, note: NOTE });
    });
  `;

  it("finds a direct call", () => {
    expect(identifiersIn(DELEGABLE_MODULE, "d.ts").has(RECORD_RESOLVER)).toBe(
      true,
    );
  });

  it("finds an aliased import, which a call-site matcher would miss", () => {
    const ids = identifiersIn(ALIASED_MODULE, "a.ts");
    expect(ids.has(RECORD_RESOLVER)).toBe(true);
    // The call itself reads `resolveRecord(`. Matching calls rather than
    // identifiers would have found nothing here and reported the route clean.
    expect(ids.has("resolveRecord")).toBe(true);
  });

  it("finds a namespace-qualified call", () => {
    expect(identifiersIn(NAMESPACE_MODULE, "n.ts").has(ACTOR_RESOLVER)).toBe(
      true,
    );
  });

  it("does not enrol a module that only mentions the resolvers", () => {
    const ids = identifiersIn(PROSE_ONLY_MODULE, "p.ts");
    expect(ids.has(RECORD_RESOLVER)).toBe(false);
    expect(ids.has(ACTOR_RESOLVER)).toBe(false);
    expect(ids.has("requireAdmin")).toBe(false);
    // And it is a real module, not an empty parse.
    expect(ids.has("requireAuth")).toBe(true);
  });

  it("the substring pre-filter decides nothing", () => {
    // The prose module contains all three names as raw text. If the pre-filter
    // were doing the deciding, the assertions above would be inverted.
    expect(PROSE_ONLY_MODULE.includes(RECORD_RESOLVER)).toBe(true);
    expect(PROSE_ONLY_MODULE.includes(ACTOR_RESOLVER)).toBe(true);
    expect(PROSE_ONLY_MODULE.includes("requireAdmin")).toBe(true);
  });

  it("reads the need argument through a direct, aliased and namespaced call", () => {
    // The write leg turns on this and nothing else. `requireRecordAuth("read")`
    // and `requireRecordAuth("write")` are the same identifier, so the
    // identifier matcher above cannot tell a delegable read from a delegable
    // write; if this matcher silently returned an empty set, the write leg
    // would compare an empty set to an empty literal and agree with itself.
    expect([...callSitesIn(DELEGABLE_MODULE, "d.ts")]).toContainEqual({
      name: RECORD_RESOLVER,
      firstArg: "read",
      secondArg: "measurements",
    });

    const WRITE_MODULE = `
      import { requireRecordAuth as resolveRecord } from "@/lib/api-handler";

      export const POST = apiHandler(async () => {
        const { user } = await resolveRecord("write", "labs");
        await auditLog("thing.create", { userId: user.id });
        return apiSuccess({ id: user.id });
      });
    `;
    const aliased = callSitesIn(WRITE_MODULE, "w.ts");
    // Resolved back through the import table: the call site itself reads
    // `resolveRecord(`, and a matcher keyed on the written name would report
    // this module as neither a read nor a write.
    expect(aliased).toContainEqual({
      name: RECORD_RESOLVER,
      firstArg: "write",
      secondArg: "labs",
    });
    expect(aliased.some((c) => c.name === "auditLog")).toBe(true);

    const NAMESPACED_WRITE = `
      import * as auth from "@/lib/api-handler";

      export const POST = auth.apiHandler(async () => {
        const { user } = await auth.requireRecordAuth("write", "cycle");
        return apiSuccess({ id: user.id });
      });
    `;
    expect(callSitesIn(NAMESPACED_WRITE, "nw.ts")).toContainEqual({
      name: RECORD_RESOLVER,
      firstArg: "write",
      secondArg: "cycle",
    });
  });

  it("reads the section argument, and reads it as its own position", () => {
    // v1.37.0 — leg (f) turns on the SECOND argument, and the failure it has
    // to survive is a matcher that reports null for every one of them: the
    // per-module comparison would then be `new Set()` against a frozen domain
    // and would fail loudly, but only because the leg also pins a non-zero
    // total. Both halves are measured here.
    const MODULE = `
      import { requireRecordAuth } from "@/lib/api-handler";

      export const GET = apiHandler(async () => {
        const { user } = await requireRecordAuth("read", "documents");
        return apiSuccess({ id: user.id });
      });
    `;
    const sites = callSitesIn(MODULE, "s.ts");
    expect(sites.length).toBeGreaterThan(0);
    expect(sites).toContainEqual({
      name: RECORD_RESOLVER,
      firstArg: "read",
      secondArg: "documents",
    });

    // Positional, not "any string in the call". A one-argument call must
    // report null rather than sliding the first argument into the second slot,
    // or every pre-v1.37.0 call site would appear to declare a section named
    // `read`.
    const UNCLASSIFIED = `
      import { requireRecordAuth } from "@/lib/api-handler";

      export const GET = apiHandler(async () => {
        const { user } = await requireRecordAuth("read");
        return apiSuccess({ id: user.id });
      });
    `;
    expect(callSitesIn(UNCLASSIFIED, "u.ts")).toContainEqual({
      name: RECORD_RESOLVER,
      firstArg: "read",
      secondArg: null,
    });

    // And a section named in prose or in a constant is not a declaration. A
    // grep-shaped matcher reads `labs` out of this file twice.
    const NOT_A_DECLARATION = `
      /** Delegable under measurements. Nothing here touches labs. */
      import { requireRecordAuth } from "@/lib/api-handler";

      const SECTION = "labs";

      export const GET = apiHandler(async () => {
        const { user } = await requireRecordAuth("read", "measurements");
        return apiSuccess({ id: user.id, section: SECTION });
      });
    `;
    const declared = callSitesIn(NOT_A_DECLARATION, "nd.ts")
      .filter((c) => c.name === RECORD_RESOLVER)
      .map((c) => c.secondArg);
    expect(declared).toEqual(["measurements"]);
    expect(NOT_A_DECLARATION.includes('"labs"')).toBe(true);
  });

  it("does not read a need out of prose or an unrelated string", () => {
    // The word "write" appears twice as raw text here and neither occurrence
    // is an argument to the resolver. A grep-shaped matcher enrols this file.
    const NOT_A_WRITE = `
      /** This route is delegable for reads. It must never write. */
      import { requireRecordAuth } from "@/lib/api-handler";

      const MODE = "write";

      export const GET = apiHandler(async () => {
        const { user } = await requireRecordAuth("read", "mind");
        return apiSuccess({ id: user.id, mode: MODE });
      });
    `;
    const sites = callSitesIn(NOT_A_WRITE, "nr.ts");
    // Non-zero: the parse produced call sites, so the negative below is a
    // measurement rather than an empty walk.
    expect(sites.length).toBeGreaterThan(0);
    expect(sites).toContainEqual({
      name: RECORD_RESOLVER,
      firstArg: "read",
      secondArg: "mind",
    });
    expect(sites.filter((c) => c.firstArg === "write")).toEqual([]);
    expect(NOT_A_WRITE.includes('"write"')).toBe(true);
  });

  it("does not count an imported-but-uncalled auditLog", () => {
    // Leg (e)'s audit assertion asks whether the module CALLS the helper. An
    // import the module never reaches would satisfy an identifier matcher and
    // stamp no actor on anything.
    const IMPORTED_ONLY = `
      import { auditLog } from "@/lib/auth/audit";
      import { requireRecordAuth } from "@/lib/api-handler";

      export const POST = apiHandler(async () => {
        const { user } = await requireRecordAuth("write", "illness");
        return apiSuccess({ id: user.id, helper: auditLog.name });
      });
    `;
    const sites = callSitesIn(IMPORTED_ONLY, "io.ts");
    expect(sites).toContainEqual({
      name: RECORD_RESOLVER,
      firstArg: "write",
      secondArg: "illness",
    });
    expect(sites.some((c) => c.name === "auditLog")).toBe(false);
    // …while the identifier matcher, which is the one this would have fooled,
    // says yes.
    expect(identifiersIn(IMPORTED_ONLY, "io.ts").has("auditLog")).toBe(true);
  });

  it("sees a client-level audit write, and not a comment about one", () => {
    const OFFENDER = `
      import { prisma } from "@/lib/db";
      import { requireRecordAuth } from "@/lib/api-handler";

      export const POST = apiHandler(async () => {
        const { user } = await requireRecordAuth("write");
        prisma.auditLog
          .create({ data: { userId: user.id, action: "thing.failed" } })
          .catch(() => {});
        return apiSuccess({ id: user.id });
      });
    `;
    // Split across lines exactly as the shipped call sites were. A matcher
    // demanding a literal `prisma.auditLog.create(` on one line finds nothing
    // here — the class of bug this repository has already shipped twice.
    expect(directAuditWritesIn(OFFENDER, "off.ts")).toEqual([
      "prisma.auditLog.create",
    ]);

    const PROSE = `
      import { auditLog } from "@/lib/auth/audit";

      export const POST = apiHandler(async () => {
        // Through auditLog() rather than a bare prisma.auditLog.create,
        // because only the helper stamps the actor.
        await auditLog("thing.created", {});
        return apiSuccess({});
      });
    `;
    expect(directAuditWritesIn(PROSE, "prose.ts")).toEqual([]);
    expect(PROSE.includes("prisma.auditLog.create")).toBe(true);
  });

  it("the co-occurrence rule fires on a module that does both", () => {
    // Leg (c) finds nothing on today's tree because no delegable module runs a
    // role check. This is the shape it exists to catch, proved against the
    // same predicate the tree scan uses.
    const OFFENDER = `
      import { requireRecordAuth, requireAdmin } from "@/lib/api-handler";

      export const POST = apiHandler(async () => {
        await requireAdmin();
        const { user } = await requireRecordAuth("write");
        return apiSuccess({ id: user.id });
      });
    `;
    const ids = identifiersIn(OFFENDER, "o.ts");
    expect(ids.has(RECORD_RESOLVER)).toBe(true);
    expect(COOKIE_ONLY_HELPERS.some((h) => ids.has(h))).toBe(true);
  });

  it("the two-resolvers rule fires on a module that names both", () => {
    // v1.37.0 — leg (c)'s second half finds nothing on today's tree because
    // the guardian list is empty. This is the shape it exists to catch: one
    // module with two answers to "whose record is this `user`".
    const OFFENDER = `
      import { requireRecordAuth, requireGuardianAuth } from "@/lib/api-handler";

      export const GET = apiHandler(async () => {
        const { user } = await requireRecordAuth("read", "measurements");
        return apiSuccess({ id: user.id });
      });

      export const PATCH = apiHandler(async () => {
        const { user } = await requireGuardianAuth();
        return apiSuccess({ id: user.id });
      });
    `;
    const ids = identifiersIn(OFFENDER, "two.ts");
    expect(ids.has(RECORD_RESOLVER)).toBe(true);
    expect(ids.has(GUARDIAN_RESOLVER)).toBe(true);
  });
});

/* -------------------------------------------------------------------------- */
/* The anchor: the symbols this file names are the symbols in production       */
/* -------------------------------------------------------------------------- */

describe("the resolvers exist and live in one place", () => {
  it("all three are exported from the auth layer", () => {
    // If any symbol were renamed, every leg below would find nothing and
    // agree with its empty allowlist. This is the assertion that stops that,
    // and for `requireGuardianAuth` it is currently the ONLY thing standing
    // between "no route administers a managed profile" and "the guard is
    // looking for a function that does not exist": its frozen list is empty,
    // so its leg's negative result proves nothing on its own.
    const declaring = guardModuleOf(RECORD_RESOLVER);
    const exported = exportedFunctionNames(declaring);
    expect(exported.length).toBeGreaterThan(0);
    expect(exported).toContain(RECORD_RESOLVER);
    expect(exported).toContain(ACTOR_RESOLVER);
    expect(exported).toContain(GUARDIAN_RESOLVER);
    // And the public entry routes import them from re-exports all three.
    const reexported = reexportedNames(API_HANDLER);
    expect(reexported).toContain(RECORD_RESOLVER);
    expect(reexported).toContain(ACTOR_RESOLVER);
    expect(reexported).toContain(GUARDIAN_RESOLVER);
  });

  it("nothing outside the frozen route lists reaches any resolver", () => {
    // A shared helper calling `requireRecordAuth` would make every route that
    // imports it delegable without any route file saying so. The route-level
    // legs below cannot see that; this one can.
    const files = sourceFiles();
    expect(files.length).toBeGreaterThan(SOURCE_FILE_FLOOR);

    const naming = files.filter(
      (rel) =>
        namesSymbol(rel, RECORD_RESOLVER) ||
        namesSymbol(rel, ACTOR_RESOLVER) ||
        namesSymbol(rel, GUARDIAN_RESOLVER),
    );

    expect(naming.length).toBeGreaterThan(0);
    expect(naming).toEqual(
      [
        // Declares all three. Not a caller.
        guardModuleOf(RECORD_RESOLVER),
        // Re-exports all three as the public entry. Not a caller.
        API_HANDLER,
        ...Object.keys(DELEGABLE_ROUTES),
        ...Object.keys(GUARDIAN_ROUTES),
        ...Object.keys(ACTOR_ROUTES),
      ].sort(),
    );
  });
});

/* -------------------------------------------------------------------------- */
/* (a) the delegable list                                                     */
/* -------------------------------------------------------------------------- */

describe("(a) the delegable route set is frozen", () => {
  it("equals the frozen list", () => {
    const scanned = routeModules();

    // The scan must find routes. This is the count that starts non-zero; the
    // result set is the count that starts at zero, and they are not the same
    // claim. Without this line an empty glob and an empty allowlist agree.
    expect(scanned.length).toBeGreaterThan(ROUTE_MODULE_FLOOR);
    expect(scanned.every((rel) => rel.endsWith("/route.ts"))).toBe(true);
    expect(scanned).toContain("app/api/measurements/route.ts");
    // The dot-directory pin. A glob-based enumeration drops this file and the
    // two beside it without saying anything; the scan would still look healthy
    // at 444 modules. Naming one of them makes that failure loud.
    expect(scanned).toContain(
      "app/.well-known/oauth-protected-resource/route.ts",
    );

    // Positive control for this leg's own matcher. It was written when the
    // frozen list was empty and "no route names the resolver" and "the matcher
    // names nothing" were the same sentence; the list is populated now, so the
    // assertion below would catch a neutered matcher on its own. Kept anyway,
    // because a future removal could empty the list again and the day that
    // happens is not the day to rediscover this. The guard module that
    // declares the symbol is the guaranteed positive.
    const recordModule = guardModuleOf(RECORD_RESOLVER);
    expect(modulesNaming([recordModule], RECORD_RESOLVER)).toEqual([
      recordModule,
    ]);

    expect(modulesNaming(scanned, RECORD_RESOLVER)).toEqual(
      Object.keys(DELEGABLE_ROUTES).sort(),
    );
  });
});

/* -------------------------------------------------------------------------- */
/* (b) the actor-surface list                                                 */
/* -------------------------------------------------------------------------- */

describe("(b) the actor-surface route set is frozen", () => {
  it("equals the frozen list", () => {
    const scanned = routeModules();

    expect(scanned.length).toBeGreaterThan(ROUTE_MODULE_FLOOR);

    // Positive control, same reason as leg (a).
    const actorModule = guardModuleOf(ACTOR_RESOLVER);
    expect(modulesNaming([actorModule], ACTOR_RESOLVER)).toEqual([actorModule]);

    expect(modulesNaming(scanned, ACTOR_RESOLVER)).toEqual(
      Object.keys(ACTOR_ROUTES).sort(),
    );
  });
});

describe("every frozen entry carries a reason", () => {
  it("names why the route may say what it says", () => {
    const entries: [string, string][] = [
      ...Object.entries(DELEGABLE_ROUTES).map(
        ([rel, entry]): [string, string] => [rel, entry.why],
      ),
      ...Object.entries(DELEGABLE_MANAGE_ROUTES).map(
        ([rel, entry]): [string, string] => [rel, entry.why],
      ),
      ...Object.entries(DELEGABLE_WRITE_ROUTES),
      ...Object.entries(DELEGABLE_GUARDIAN_ROUTES),
      ...Object.entries(GUARDIAN_ROUTES),
      ...Object.entries(ACTOR_ROUTES),
    ];

    for (const [rel, reason] of entries) {
      expect(reason.trim().length, `${rel} has no reason`).toBeGreaterThan(0);
    }

    // The loop above now runs, once. The count stays because it is what makes
    // an addition visible twice — in the list and here — rather than once.
    expect(entries.length).toBe(FROZEN_ENTRY_COUNT);
  });
});

/* -------------------------------------------------------------------------- */
/* (c) the record resolver never sits beside a role or step-up check          */
/* -------------------------------------------------------------------------- */

describe("(c) a record resolver never shares a module with a role or step-up check", () => {
  it("no handler module names both", () => {
    const scanned = routeModules();
    expect(scanned.length).toBeGreaterThan(ROUTE_MODULE_FLOOR);

    // This leg's own non-zero proof, and the one that matters most here: the
    // offender set is empty today whether or not the helper names are right,
    // because no delegable module runs a role check. So each helper has to be
    // findable in the very tree being scanned. Rename `requireAdmin` and this
    // fails, rather than the guard quietly checking for a symbol that no
    // longer exists.
    for (const helper of COOKIE_ONLY_HELPERS) {
      expect(modulesNaming(scanned, helper).length, helper).toBeGreaterThan(0);
    }

    const offenders = scanned.filter((rel) => {
      if (
        !namesSymbol(rel, RECORD_RESOLVER) &&
        !namesSymbol(rel, GUARDIAN_RESOLVER)
      ) {
        return false;
      }
      const ids = identifiers(rel);
      return COOKIE_ONLY_HELPERS.some((helper) => ids.has(helper));
    });

    expect(offenders).toEqual([]);
  });

  it("no module names both record resolvers", () => {
    // v1.37.0 — the co-occurrence hazard this leg exists for, one ring out.
    // `requireRecordAuth` resolves a record a delegate may hold at some level;
    // `requireGuardianAuth` resolves one only a guardian may touch at all. A
    // module holding both has two answers to "who is this `user`", and the
    // next person to edit an arm has no way to tell which one they are in.
    // The route moves list, or it splits into two routes.
    const scanned = routeModules();
    expect(scanned.length).toBeGreaterThan(ROUTE_MODULE_FLOOR);

    // Non-zero proof, and the one that carries this leg: the guardian list is
    // empty today, so the offender set below is empty whether or not either
    // matcher works. The record resolver IS reached, by many modules, by the
    // same predicate — if that count went to zero the matcher would be broken
    // and this leg would be agreeing with nothing.
    expect(modulesNaming(scanned, RECORD_RESOLVER).length).toBeGreaterThan(0);

    const offenders = scanned.filter(
      (rel) =>
        namesSymbol(rel, RECORD_RESOLVER) &&
        namesSymbol(rel, GUARDIAN_RESOLVER),
    );
    expect(offenders).toEqual([]);
  });

  it("the declaration site is out of scope by construction", () => {
    // The auth layer declares the record resolver AND all three cookie-only
    // helpers (in `lib/auth/guards/`, re-exported by `lib/api-handler.ts`), so
    // a scan of every source file would need those modules exempted, and an
    // exemption is a hole. Scoping the leg to handler modules removes the need
    // for one. This asserts the scoping still holds.
    const declaring = [RECORD_RESOLVER, ...COOKIE_ONLY_HELPERS].map((name) =>
      guardModuleOf(name),
    );
    expect(exportedFunctionNames(declaring[0])).toContain(RECORD_RESOLVER);
    COOKIE_ONLY_HELPERS.forEach((helper, i) =>
      expect(exportedFunctionNames(declaring[i + 1])).toContain(helper),
    );
    const routes = routeModules();
    for (const rel of [API_HANDLER, ...declaring]) {
      expect(routes).not.toContain(rel);
    }
  });
});

/* -------------------------------------------------------------------------- */
/* (d) the out-of-band Bearer surfaces                                        */
/* -------------------------------------------------------------------------- */

describe("(d) the out-of-band Bearer surfaces stay out of the switch", () => {
  it("both are still route modules in the tree", () => {
    const scanned = routeModules();
    for (const rel of Object.keys(OUT_OF_BAND_BEARER)) {
      expect(scanned, rel).toContain(rel);
    }
  });

  it.each(Object.entries(OUT_OF_BAND_BEARER))(
    "%s resolves its own Bearer token and reaches neither resolver",
    (rel, anchor) => {
      const ids = identifiers(rel);

      // Non-zero proof, twice: the parse produced identifiers at all, and the
      // file is still the Bearer surface this list claims it is. A file that
      // stopped resolving a token would satisfy the two assertions below for a
      // reason that has nothing to do with the switch.
      expect(ids.size).toBeGreaterThan(0);
      expect(ids.has(anchor), `${rel} no longer names ${anchor}`).toBe(true);

      expect(ids.has(RECORD_RESOLVER)).toBe(false);
      expect(ids.has(ACTOR_RESOLVER)).toBe(false);
    },
  );
});

/* -------------------------------------------------------------------------- */
/* (e) the delegable WRITE set                                                */
/* -------------------------------------------------------------------------- */

/** The `lib` modules a route imports itself. */
let knownSources: Set<string> | undefined;
function libImports(rel: string): string[] {
  const known = (knownSources ??= new Set(sourceFiles()));
  return ts
    .preProcessFile(read(rel), true, true)
    .importedFiles.map((ref) => resolveSpecifier(rel, ref.fileName, known))
    .filter((m): m is string => m !== null && m.startsWith("lib/"));
}

/** Writes that can land on a stored row: an upsert, or a cleared deletion. */
const replacingWritesOf = new Map<string, string[]>();
function replacingWrites(rel: string): string[] {
  // Many routes import the same modules; each is parsed once.
  const known = replacingWritesOf.get(rel);
  if (known) return known;
  const found: string[] = [];
  replacingWritesOf.set(rel, found);
  const clearsDeletion = (node: ts.Node): boolean =>
    (ts.isPropertyAssignment(node) &&
      node.name.getText() === "deletedAt" &&
      node.initializer.kind === ts.SyntaxKind.NullKeyword) ||
    (ts.forEachChild(node, clearsDeletion) ?? false);
  const visit = (node: ts.Node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression)
    ) {
      const verb = node.expression.name.text;
      const [arg] = node.arguments;
      const data =
        arg && ts.isObjectLiteralExpression(arg)
          ? arg.properties.find((p) => p.name?.getText() === "data")
          : undefined;
      if (
        verb === "upsert" ||
        (/^update(Many)?$/.test(verb) && data && clearsDeletion(data))
      ) {
        found.push(node.expression.getText());
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile(rel, read(rel), ts.ScriptTarget.Latest, true));
  return found;
}

describe("(e) the delegable write set is frozen", () => {
  it("equals the frozen write list", () => {
    const scanned = routeModules();
    expect(scanned.length).toBeGreaterThan(ROUTE_MODULE_FLOOR);

    const writing = scanned.filter((rel) => recordNeeds(rel).has("write"));
    expect(writing).toEqual(Object.keys(DELEGABLE_WRITE_ROUTES).sort());
  });

  it("is a strict subset of the delegable set", () => {
    // A module cannot write into a record it may not read. The read list is
    // where the argument for each file lives, so a write entry with no read
    // entry would be an admission with no recorded reason.
    for (const rel of Object.keys(DELEGABLE_WRITE_ROUTES)) {
      expect(DELEGABLE_ROUTES, rel).toHaveProperty([rel]);
    }
    expect(Object.keys(DELEGABLE_WRITE_ROUTES).length).toBeLessThan(
      Object.keys(DELEGABLE_ROUTES).length,
    );
  });

  it("leaves the rest of the delegable set off the write level", () => {
    // The non-zero half of the leg above, and the one that makes an empty
    // matcher fail: the remainder must be found, must be large, and must be
    // found by the SAME matcher that decided the write set. If `recordNeeds`
    // stopped returning anything, this drops to zero and fails rather than
    // agreeing that nothing writes.
    //
    // v1.37.0 — the remainder is no longer "read-only". A module can now be
    // delegable because it declares `"manage"` and nothing else: the fifty-one
    // that joined this list in this release are exactly that, and demanding a
    // `"read"` from them would be demanding they open at a level the
    // classification refused. What every non-write member must still be is
    // NOT a write: `"write"` is the one level whose members are frozen
    // separately, and a module that grew a write arm without joining that
    // literal is the diff this leg exists to catch.
    const remainder = Object.keys(DELEGABLE_ROUTES).filter(
      (rel) => !(rel in DELEGABLE_WRITE_ROUTES),
    );
    expect(remainder.length).toBeGreaterThan(20);
    for (const rel of remainder) {
      const needs = recordNeeds(rel);
      expect(
        needs.has("read") || needs.has("manage") || needs.has("guardian"),
        `${rel} resolves no record level at all`,
      ).toBe(true);
      expect(needs.has("write"), `${rel} writes without being listed`).toBe(
        false,
      );
    }
  });

  it("every write module files its rows through auditLog", () => {
    // The condition of admission, enforced. `auditLog()` is the only writer
    // that stamps `actorUserId`; a delegated write recorded without it is
    // indistinguishable from the owner having done it themselves, and the
    // decision NOT to add a provenance column to eleven tables was taken on
    // the strength of this trail existing.
    const modules = Object.keys(DELEGABLE_WRITE_ROUTES);
    expect(modules.length).toBeGreaterThan(0);

    for (const rel of modules) {
      expect(
        handlerCallsSymbol(rel, "auditLog"),
        `${rel} never calls auditLog`,
      ).toBe(true);
    }
  });

  it("asks for manage before an add-only write lands on a stored row", () => {
    // "View and add" never consented to a replaced entry or to one the owner
    // deleted coming back. An upsert, or an update that clears `deletedAt`,
    // does both without a verb that says so: `PUT /api/sleep/rating` and a
    // second `POST` of a sleep apnea night shipped that way in review.
    const found = Object.keys(DELEGABLE_WRITE_ROUTES).filter(
      (rel) =>
        resolverVerbsIn(rel, "write").some((v) => v !== "POST") ||
        [rel, ...libImports(rel)].some((m) => replacingWrites(m).length > 0),
    );
    // The two the rule was written for, so a blinded matcher fails here.
    expect(found).toEqual(
      expect.arrayContaining([
        "app/api/measurements/route.ts",
        "app/api/sleep/rating/route.ts",
      ]),
    );
    expect(
      found.filter(
        (rel) =>
          !handlerCallsSymbol(rel, "grantIdAllows") &&
          !(rel in REPLACES_NOTHING_OF_THE_OWNER),
      ),
    ).toEqual([]);
    for (const rel of Object.keys(REPLACES_NOTHING_OF_THE_OWNER)) {
      expect(found, `${rel} no longer needs its entry`).toContain(rel);
    }
  });

  it("no write module reaches the audit table without the helper", () => {
    // The other half of the same property, and the failure this repository
    // actually shipped: the helper is imported and used on the happy path
    // while a validation-failure breadcrumb goes straight to the table, where
    // it lands with `actorUserId` NULL — a delegate's malformed payload filed
    // as if the owner had typed it. Eleven such calls existed across these
    // files before the write migration.
    //
    // AST, not text, per this file's own doctrine: these modules explain in
    // prose why they no longer call the client directly, and a comment saying
    // so must not be the thing that trips the guard.
    const modules = Object.keys(DELEGABLE_WRITE_ROUTES);
    expect(modules.length).toBeGreaterThan(0);

    for (const rel of modules) {
      expect(
        handlerDirectAuditWrites(rel),
        `${rel} writes an audit row without the helper`,
      ).toEqual([]);
    }
  });
});

/* -------------------------------------------------------------------------- */
/* (f) the declared domain                                                    */
/* -------------------------------------------------------------------------- */

describe("(f) every delegable module declares the frozen section", () => {
  it("agrees with itself and with the frozen entry", () => {
    const scanned = routeModules();
    expect(scanned.length).toBeGreaterThan(ROUTE_MODULE_FLOOR);

    // The non-zero half, and the one that makes this leg mean anything. The
    // comparison below is per-module and would pass vacuously for a module the
    // matcher read nothing out of: `new Set()` versus a frozen domain fails,
    // but a matcher blinded across the board would fail every module rather
    // than none, so the honest evidence is the total. A second-argument
    // matcher that returned null everywhere drops this to zero.
    const resolved = scanned.reduce(
      (total, rel) => total + recordDomains(rel).size,
      0,
    );
    expect(resolved).toBeGreaterThan(50);

    for (const [rel, entry] of Object.entries(DELEGABLE_ROUTES)) {
      const declared = recordDomains(rel);
      // One section per module. A module whose arms disagree is the defect
      // that looks like nothing at runtime: a scoped delegate reads the wrong
      // section through the arm nobody checked.
      expect([...declared], `${rel} declares more than one section`).toEqual([
        entry.domain,
      ]);
    }
  });

  it("every frozen section is a member of the production vocabulary", () => {
    // Imported, not restated. A section renamed or removed in
    // `src/lib/sharing/scope.ts` fails here rather than leaving this file
    // internally consistent and no longer about the tree.
    expect(VALID_SCOPES.size).toBe(SHARE_DOMAINS.length + 1);

    for (const [rel, entry] of Object.entries(DELEGABLE_ROUTES)) {
      expect(VALID_SCOPES.has(entry.domain), `${rel}: ${entry.domain}`).toBe(
        true,
      );
    }
    for (const [rel, entry] of Object.entries(DELEGABLE_MANAGE_ROUTES)) {
      expect(VALID_SCOPES.has(entry.domain), `${rel}: ${entry.domain}`).toBe(
        true,
      );
    }
  });
});

/* -------------------------------------------------------------------------- */
/* (g) the MANAGE set                                                         */
/* -------------------------------------------------------------------------- */

describe("(g) the MANAGE route set is frozen", () => {
  it("equals the frozen manage list", () => {
    const scanned = routeModules();
    expect(scanned.length).toBeGreaterThan(ROUTE_MODULE_FLOOR);

    // The evidence the matcher works, kept from when this literal was empty:
    // the left-hand side below is produced by the SAME `recordNeeds` that
    // produces a large non-empty read set two legs up, so a blinded matcher
    // fails leg (e) loudly before this one can agree with itself.
    const readNeeds = scanned.filter((rel) => recordNeeds(rel).has("read"));
    expect(readNeeds.length).toBeGreaterThan(20);

    const managing = scanned.filter((rel) => recordNeeds(rel).has("manage"));
    expect(managing).toEqual(Object.keys(DELEGABLE_MANAGE_ROUTES).sort());
  });

  it("declares MANAGE on a verb handler, not somewhere in the file", () => {
    // The per-verb resolution the conditions below need, and its own non-zero
    // evidence: every frozen member must resolve at least one exported handler
    // declaring `"manage"`. A matcher that stopped finding handlers fails on
    // the first member rather than agreeing that nothing mutates.
    let total = 0;
    for (const rel of Object.keys(DELEGABLE_MANAGE_ROUTES)) {
      const verbs = resolverVerbsIn(rel, "manage");
      expect(
        verbs.length,
        `${rel} declares manage outside a handler`,
      ).toBeGreaterThan(0);
      total += verbs.length;
    }
    expect(total).toBeGreaterThan(Object.keys(DELEGABLE_MANAGE_ROUTES).length);
  });

  it("keeps the admitted mutation inventory complete and discoverable", () => {
    expect(ADMITTED_MUTATING_HANDLERS.length).toBeGreaterThan(0);
    expect(ADMITTED_MUTATING_HANDLERS.length).toBe(119);

    const expected = ADMITTED_MUTATING_HANDLERS.map(
      ({ handlerModule, action, level }) =>
        `${handlerModule}:${action}:${level}`,
    ).sort();
    const discovered = Object.keys(DELEGABLE_ROUTES)
      .flatMap((rel) =>
        ["write", "manage"].flatMap((need) =>
          resolverVerbsIn(rel, need)
            .filter((verb) => MUTATING_VERBS.has(verb))
            .map((verb) => `${rel}:${verb}:${need}`),
        ),
      )
      .sort();

    expect(discovered.length).toBeGreaterThan(0);
    expect(discovered).toEqual(expected);
  });

  it("reads each moved handler body where its route imports it from", () => {
    // The map above widens what the audit and tombstone legs read. An entry
    // naming a module the route no longer imports would widen it to code the
    // handler does not run, so every entry is held to the route's imports,
    // and every listed module has to carry an audit call of its own.
    const entries = Object.entries(HANDLER_BODY_MODULES);
    expect(entries.length).toBeGreaterThan(0);
    for (const [route, modules] of entries) {
      expect(DELEGABLE_ROUTES, route).toHaveProperty([route]);
      for (const body of modules) {
        const specifier = `@/${body.replace(/\.ts$/, "")}`;
        expect(read(route), `${route} does not import ${specifier}`).toContain(
          `"${specifier}"`,
        );
        expect(
          callsSymbol(body, "auditLog"),
          `${body} writes no audit row`,
        ).toBe(true);
      }
    }
  });

  it("is a subset of the delegable set", () => {
    // A module cannot manage a record it may not read. The read list is where
    // each file's argument lives, so a manage entry with no read entry would
    // be an admission with no recorded reason.
    for (const rel of Object.keys(DELEGABLE_MANAGE_ROUTES)) {
      expect(DELEGABLE_ROUTES, rel).toHaveProperty([rel]);
    }
  });

  it("every mutating manage module files its rows through auditLog", () => {
    // Inherited from the write leg's condition of admission, and it matters
    // more here: a MANAGE verb rewrites or removes record data, and `auditLog`
    // is the only writer that stamps `actorUserId`. A destruction filed
    // without an actor is indistinguishable from the owner having done it.
    //
    // Scoped to the modules whose MANAGE arm is a mutation, which the write
    // leg did not have to say because every member of that literal was one.
    // Twenty-seven members here are GETs — the generated and derived reads,
    // which open at MANAGE because they read the record whole, not because
    // they change it. Demanding an audit row from a read would either be
    // unsatisfiable or satisfied by writing a row per navigation, and the
    // second is worse than the first.
    const mutating = Object.keys(DELEGABLE_MANAGE_ROUTES).filter((rel) =>
      resolverVerbsIn(rel, "manage").some((verb) => MUTATING_VERBS.has(verb)),
    );
    expect(mutating.length).toBeGreaterThan(30);

    for (const rel of mutating) {
      expect(
        handlerCallsSymbol(rel, "auditLog"),
        `${rel} never calls auditLog`,
      ).toBe(true);
    }
  });

  it("no manage module reaches the audit table without the helper", () => {
    for (const rel of Object.keys(DELEGABLE_MANAGE_ROUTES)) {
      expect(
        handlerDirectAuditWrites(rel),
        `${rel} writes an audit row without the helper`,
      ).toEqual([]);
    }
  });

  it("every destructive manage arm is reconstructable or tombstoned", () => {
    // The rule the level ships under, in the part a machine can check: a verb
    // that removes rows either leaves them (a tombstone the owner can restore
    // or the sync feed can carry) or files what it destroyed. A module that
    // does neither is the failure this leg exists to catch — the hard delete
    // whose audit row is an id pointing at nothing.
    const destructive = Object.keys(DELEGABLE_MANAGE_ROUTES).filter((rel) =>
      resolverVerbsIn(rel, "manage").includes("DELETE"),
    );
    expect(destructive.length).toBeGreaterThan(10);

    for (const rel of destructive) {
      const entry = DELEGABLE_MANAGE_ROUTES[rel];
      const tombstones = handlerIdentifiers(rel).has("deletedAt");
      expect(
        tombstones ||
          entry.conditions.includes("C3") ||
          rel in MANAGE_RECONSTRUCTION_BY_HAND,
        `${rel} destroys rows without a tombstone and without C3`,
      ).toBe(true);
    }
  });

  it("the hand-shaped reconstructions still name what they carry", () => {
    // The exception map's own leg. Each member claims specific audit-detail
    // keys do the reconstructing; if those keys leave the handler the excuse
    // goes with them, and this fails rather than the module quietly becoming
    // an id-only delete under a reason line that says otherwise.
    const members = Object.entries(MANAGE_RECONSTRUCTION_BY_HAND);
    expect(members.length).toBeGreaterThan(0);

    for (const [rel, { keys, why }] of members) {
      expect(why.trim().length, `${rel} has no reason`).toBeGreaterThan(0);
      expect(DELEGABLE_MANAGE_ROUTES, rel).toHaveProperty([rel]);
      const carried = handlerAuditDetailKeys(rel);
      expect(carried.length, `${rel} files no audit details`).toBeGreaterThan(
        0,
      );
      const satisfied = carried.some((names) =>
        keys.every((key) => names.includes(key)),
      );
      expect(satisfied, `${rel} no longer files ${keys.join(", ")}`).toBe(true);
    }
  });

  it("C3 modules name what they destroyed", () => {
    // The condition as code: a hard delete files the model, the id, a human
    // label and the date, through the shared helper — and the `details`
    // literal at the call site still names the row's own id, so the reviewer
    // reading the handler sees what the row is about without opening the
    // helper.
    const members = manageModulesWith("C3");
    expect(members.length).toBeGreaterThan(0);

    for (const rel of members) {
      if (rel in MANAGE_RECONSTRUCTION_BY_HAND) continue;
      expect(
        handlerCallsSymbol(rel, "destroyedDetails"),
        `${rel} carries C3 and never calls destroyedDetails`,
      ).toBe(true);
      const named = handlerAuditDetailKeys(rel).some((keys) =>
        keys.some((key) => /(^id$|Id$)/.test(key)),
      );
      expect(named, `${rel} files no id on any audit details literal`).toBe(
        true,
      );
    }
  });

  it("C4 modules name what they overwrote", () => {
    const members = manageModulesWith("C4");
    expect(members.length).toBeGreaterThan(10);

    for (const rel of members) {
      expect(
        handlerCallsSymbol(rel, "overwriteDetails"),
        `${rel} carries C4 and never calls overwriteDetails`,
      ).toBe(true);
    }
  });

  it("C1 modules burn the actor's rate allowance, never the record's", () => {
    // The frozen precedent from `medications/compliance`, asserted on the
    // bucket key itself rather than on the presence of `actor` anywhere in
    // the file. Both halves matter: the key must name the actor, and no key
    // in the module may still name the record — a module that keys one bucket
    // correctly and leaves a second on `user.id` lets a manager lock the
    // owner out through the one nobody looked at.
    const members = manageModulesWith("C1");
    expect(members.length).toBeGreaterThan(10);

    for (const rel of members) {
      const keys = rateLimitKeysIn(rel);
      expect(
        keys.length,
        `${rel} carries C1 and rate-limits nothing`,
      ).toBeGreaterThan(0);
      for (const key of keys) {
        expect(key, `${rel} keys a bucket on the record`).toContain("actor.id");
        expect(key, `${rel} keys a bucket on the record`).not.toContain(
          "user.id",
        );
      }
    }
  });

  it("C5 keeps its read-path suppression and queue authority boundary", () => {
    // The C5 request-path check still prevents work before an old status or
    // narrative caller reaches the queue. The queue now repeats that refusal
    // with a bounded authority envelope, so an invalidation path or injected
    // payload cannot turn a delegated record mutation into provider egress.
    expect(manageModulesWith("C5").length).toBe(10);

    const miss = functionSource(
      "lib/insights/status-cache.ts",
      "resolveReadOnlyStatusMiss",
    );
    expect(miss.length).toBeGreaterThan(0);
    expect(miss).toContain("delegatedGenerationSuppressed");

    expect(
      callsSymbol(
        "app/api/insights/narrative/route.ts",
        "delegatedGenerationSuppressed",
      ),
    ).toBe(true);

    // …and the fact it reads has to be stamped. The resolver is where the
    // owner row is in hand, so it is the only place that can decide it.
    const resolver = functionSource(
      guardModuleOf("resolveSwitchedRecord"),
      "resolveSwitchedRecord",
    );
    expect(resolver.length).toBeGreaterThan(0);
    expect(resolver).toContain("setDelegatedGenerationSuppressed");
    expect(resolver).toContain("setProviderWorkAuthority");
  });

  it("provider work validates every admission and dispatch boundary", () => {
    // Status invalidation is a mutation-only path outside the status-cache
    // miss. It must use the same shared admission point, not send directly.
    expect(
      callsSymbol(
        "lib/insights/status-invalidation.ts",
        "enqueueStatusGeneration",
      ),
    ).toBe(true);

    const statusAdmission = functionSource(
      "lib/jobs/insight-status-generate-shared.ts",
      "enqueueStatusGeneration",
    );
    expect(statusAdmission.length).toBeGreaterThan(0);
    expect(statusAdmission).toContain("providerWorkAuthorityForRecord");
    expect(statusAdmission).toContain("mayEnqueueProviderWork");
    expect(statusAdmission).toContain("authority");

    const statusDispatch = functionSource(
      "lib/jobs/insight-status-generate.ts",
      "runInsightStatusGenerate",
    );
    expect(statusDispatch.length).toBeGreaterThan(0);
    expect(statusDispatch).toContain("mayDispatchProviderWork");
    expect(statusDispatch).toContain("withProviderWorkAuthority");

    const narrativeDispatch = functionSource(
      "lib/jobs/period-narrative-warm.ts",
      "warmOneNarrative",
    );
    expect(narrativeDispatch.length).toBeGreaterThan(0);
    expect(narrativeDispatch).toContain("mayDispatchProviderWork");
    expect(narrativeDispatch).toContain("withProviderWorkAuthority");

    // A shared comprehensive read asks for provider presence on every read.
    // It asks the presence probe, never the resolver: a read builds no client
    // and refreshes no token. Credential policy belongs inside every resolver
    // and presence helper so a delegate or managed system job cannot select a
    // personal BYOK key or custom base URL first.
    // The route hands its body to the overview modules, so the leg reads the
    // route and every one of them: the probe is called among them, and no
    // resolver is called by any.
    const comprehensiveModules = [
      "app/api/insights/comprehensive/route.ts",
      ...walkSourceFiles(join(SRC, "lib/insights/comprehensive-overview"), {
        floor: 5,
      }).map((f) => `lib/insights/comprehensive-overview/${f}`),
    ];
    expect(read(comprehensiveModules[0])).toContain(
      '"@/lib/insights/comprehensive-overview/overview"',
    );
    expect(
      comprehensiveModules.some((m) => callsSymbol(m, "probeProviderPresence")),
    ).toBe(true);
    for (const m of comprehensiveModules) {
      for (const name of ["resolveProviderChain", "probeProviderChain"]) {
        expect(callsSymbol(m, name), `${m} calls ${name}`).toBe(false);
      }
    }
    for (const name of ["resolveProviderChain", "probeProviderChain"]) {
      const resolver = functionSource("lib/ai/provider.ts", name);
      expect(resolver.length, `${name} not found`).toBeGreaterThan(0);
      expect(resolver, `${name} ignores sharing authority`).toContain(
        "providerCredentialPolicy",
      );
    }
    // The presence helpers answer through the one probe, which applies the
    // policy above; a helper that read credentials itself would be a second
    // definition of presence with its own chance to skip the policy.
    for (const name of [
      "hasAnyConfiguredProvider",
      "resolveProviderAvailability",
      "probeProviderPresence",
    ]) {
      const helper = functionSource("lib/ai/provider.ts", name);
      expect(helper.length, `${name} not found`).toBeGreaterThan(0);
      expect(helper, `${name} bypasses the presence probe`).toMatch(
        /probeProvider(?:Chain|Presence)\(/,
      );
      expect(helper, `${name} reads credentials itself`).not.toContain(
        "prisma.",
      );
    }
  });

  it("import completion retains bounded record and actor attribution", () => {
    const admission = functionSource(
      "lib/medications/intake-import-admission.ts",
      "admitIntakeImportJob",
    );
    expect(admission.length).toBeGreaterThan(0);
    expect(admission).toContain("recordUserId");
    expect(admission).toContain("actorUserId");

    const completion = functionSource(
      "lib/jobs/medication-intake-import.ts",
      "processNextChunk",
    );
    expect(completion.length).toBeGreaterThan(0);
    expect(completion).toContain('auditLog("medication.intake.import"');
    expect(completion).toContain("client: tx");
    expect(completion).toContain("recordUserId: row.recordUserId");
    expect(completion).toContain("actorUserId: row.actorUserId");
    expect(completion).toContain("jobId: row.id");
    expect(completion).not.toContain("tx.auditLog.create");
  });

  it("the remaining conditions are carried where they were argued", () => {
    // C2, C6, C7, C8 and C9 are one or two modules each, so they are asserted
    // by name rather than by a family rule. Each expectation is the shape of
    // the condition, not a spelling of it: the locale the screener resolves,
    // the refusal the mood create carries, the two facts a schedule
    // replacement files, the provenance a moved dose keeps, and the job id
    // that joins an import to the person who started it.
    const screener = "app/api/mental-health/assessments/route.ts";
    expect(manageModulesWith("C2")).toEqual([screener]);
    expect(read(screener)).toContain("actor.locale");

    const mood = "app/api/mood-entries/route.ts";
    expect(manageModulesWith("C6")).toEqual([mood]);
    expect(read(mood)).toContain("mood.create.external_id_not_delegable");

    const medication = "app/api/medications/[id]/route.ts";
    expect(manageModulesWith("C7")).toEqual([medication]);
    const cadence = handlerAuditDetailKeys(medication).some(
      (keys) =>
        keys.includes("replacedCadence") &&
        keys.includes("tombstonedSlotCount"),
    );
    expect(cadence, "the schedule replacement files no cadence").toBe(true);

    const dose = "app/api/medications/[id]/intake/[eventId]/route.ts";
    expect(manageModulesWith("C8")).toEqual([dose]);
    // The hardcoded provenance this condition removed. A re-created row that
    // stamps `WEB` says a human typed a dose that arrived from a device.
    expect(handlerText(dose)).not.toContain('createSource: "WEB"');
    expect(handlerText(dose)).toContain("createSource: event.source");

    expect(manageModulesWith("C9")).toEqual([
      "app/api/medications/[id]/intake/import/route.ts",
      "app/api/medications/intake/dose-history-import/route.ts",
    ]);
    for (const rel of manageModulesWith("C9")) {
      const joined = handlerAuditDetailKeys(rel).some((keys) =>
        keys.includes("jobId"),
      );
      expect(joined, `${rel} enqueues work no audit row names`).toBe(true);
    }
  });

  it("every frozen condition tag is one the file defines", () => {
    // The membership assertion the domain column already has, for the other
    // review-sensitive column. A tag nobody checks is a condition nobody
    // implemented, so the tag set and the legs above have to move together.
    const checked: ConditionTag[] = [
      "C1",
      "C2",
      "C3",
      "C4",
      "C5",
      "C6",
      "C7",
      "C8",
      "C9",
    ];
    let tagged = 0;
    for (const [rel, entry] of Object.entries(DELEGABLE_MANAGE_ROUTES)) {
      for (const tag of entry.conditions) {
        expect(checked, `${rel}: ${tag}`).toContain(tag);
        tagged += 1;
      }
    }
    // Non-zero evidence: the tags are the admission, so an empty condition
    // column across seventy entries is a transcription that dropped them.
    expect(tagged).toBeGreaterThan(40);
  });
});

/* -------------------------------------------------------------------------- */
/* (h) the guardian set                                                       */
/* -------------------------------------------------------------------------- */

describe("(h) the guardian route set is frozen", () => {
  it("equals the frozen guardian list", () => {
    const scanned = routeModules();
    expect(scanned.length).toBeGreaterThan(ROUTE_MODULE_FLOOR);

    // Positive control for this leg's own matcher, the same one leg (a) uses
    // and for the same reason twice over: the literal is empty, so "no route
    // names the resolver" and "the matcher names nothing" are one sentence
    // until something the matcher CAN find is named. The guard module that
    // declares the symbol is the guaranteed positive.
    const guardianModule = guardModuleOf(GUARDIAN_RESOLVER);
    expect(modulesNaming([guardianModule], GUARDIAN_RESOLVER)).toEqual([
      guardianModule,
    ]);

    expect(modulesNaming(scanned, GUARDIAN_RESOLVER)).toEqual(
      Object.keys(GUARDIAN_ROUTES).sort(),
    );
  });

  it("the marker is what the resolver gates on", () => {
    // The anchor, in the shape leg (d) anchors the Bearer surfaces: the
    // guardian list means "these routes are gated on the managed-profile
    // marker", and that sentence is only true while the resolver reads the
    // marker. A resolver that stopped reading it would leave every leg here
    // passing and the identity fence gone — an invited adult's MANAGE grant
    // would reach the settings of a record its owner still runs.
    const guardian = functionSource(
      guardModuleOf(GUARDIAN_RESOLVER),
      GUARDIAN_RESOLVER,
    );
    // Non-zero proof, twice: the slice found a function, and it is the one it
    // claims to be. A renamed resolver must fail here rather than assert
    // against an empty string.
    expect(guardian.length).toBeGreaterThan(0);
    expect(guardian).toContain(GUARDIAN_RESOLVER);
    expect(guardian).toContain("managedProfileAt");

    // …and the record resolver must NOT read it on the read, write and
    // manage paths. The two resolvers differ in exactly this fact, so a marker
    // check that drifted into the delegable path would make the fence
    // meaningless while every list still agreed. #1403 — the one exception is
    // the `"guardian"` need, whose admission lives in its own function and is
    // reached from exactly one branch; leg (j) reads that function.
    const record = functionSource(
      guardModuleOf(RECORD_RESOLVER),
      RECORD_RESOLVER,
    );
    expect(record.length).toBeGreaterThan(0);
    expect(record).not.toContain("managedProfileAt");
    expect(record.match(/admitGuardianNeed\(/g)).toHaveLength(1);
    expect(record).toMatch(
      /if \(need === "guardian"\) \{[^}]*admitGuardianNeed\(domain\)/,
    );
  });
});

/* -------------------------------------------------------------------------- */
/* (j) the guardian-need set                                                  */
/* -------------------------------------------------------------------------- */

describe("(j) the guardian-need route set is frozen", () => {
  it("equals the frozen guardian-need list", () => {
    const scanned = routeModules();
    expect(scanned.length).toBeGreaterThan(ROUTE_MODULE_FLOOR);

    // The evidence the matcher works: `recordNeeds` is the same function that
    // produces the large read set leg (g) measures, so a blinded matcher fails
    // there loudly before this one can agree with itself.
    expect(
      scanned.filter((rel) => recordNeeds(rel).has("read")).length,
    ).toBeGreaterThan(20);

    const guarding = scanned.filter((rel) => recordNeeds(rel).has("guardian"));
    expect(guarding.length).toBeGreaterThan(0);
    expect(guarding).toEqual(Object.keys(DELEGABLE_GUARDIAN_ROUTES).sort());
  });

  it("is a subset of the delegable set, every member in a frozen section", () => {
    for (const rel of Object.keys(DELEGABLE_GUARDIAN_ROUTES)) {
      expect(DELEGABLE_ROUTES, rel).toHaveProperty([rel]);
    }
  });

  it("declares guardian on a verb handler, and every mutating one audits", () => {
    let mutating = 0;
    for (const rel of Object.keys(DELEGABLE_GUARDIAN_ROUTES)) {
      const verbs = resolverVerbsIn(rel, "guardian");
      expect(
        verbs.length,
        `${rel} declares guardian outside a handler`,
      ).toBeGreaterThan(0);
      if (verbs.some((verb) => MUTATING_VERBS.has(verb))) {
        mutating += 1;
        expect(
          handlerCallsSymbol(rel, "auditLog"),
          `${rel} never calls auditLog`,
        ).toBe(true);
        expect(
          handlerDirectAuditWrites(rel),
          `${rel} writes an audit row without the helper`,
        ).toEqual([]);
      }
    }
    // Non-zero: the leg above is about the mutating members — the upload,
    // edit/delete, restore, bulk, the AI actions, the fact edit and confirm.
    expect(mutating).toBeGreaterThanOrEqual(4);
  });

  it("the guardian need gates on the grant level and the marker", () => {
    // The anchor, as leg (h) anchors the guardian resolver: the literal means
    // "a managed profile's guardian and nobody else", and that is only true
    // while the admission reads both the MANAGE level and the marker.
    const admission = functionSource(
      guardModuleOf(RECORD_RESOLVER),
      "admitGuardianNeed",
    );
    expect(admission.length).toBeGreaterThan(0);
    expect(admission).toContain('grantAllows(grant, "manage")');
    expect(admission).toContain("managedProfileAt");
    expect(admission).toContain("grantCoversDomain(grant, domain)");
  });
});

/* -------------------------------------------------------------------------- */
/* (i) the delegated replay boundary                                           */
/* -------------------------------------------------------------------------- */

describe("(i) delegated replay is re-authorized", () => {
  // v1.38.11 — the grant is no longer consulted at replay time; it is folded
  // into the cell key BEFORE any cell is read or claimed (`delegatedGrantFacet`),
  // so a replaced or narrowed grant cannot reach a cell filled under the wider
  // one. The invariant this pins moved accordingly: the grant lookup names the
  // right pair, it happens before `findCached`, and a missing grant leaves the
  // wrapper without touching a cell.
  it("resolves the current grant into the cell key before any cell is read", () => {
    const facet = functionSource("lib/idempotency.ts", "delegatedGrantFacet");
    expect(facet.length).toBeGreaterThan(0);
    expect(facet).toContain("findActiveGrant");
    expect(facet).toContain("grantorId: recordUserId");
    expect(facet).toContain("granteeId: actorUserId");
    expect(facet).toContain("grant.id");
    expect(facet).toContain("grant.access");
    expect(facet).toContain("scopeJson");

    const wrapper = functionSource("lib/idempotency.ts", "withIdempotency");
    expect(wrapper.length).toBeGreaterThan(0);
    expect(wrapper).toContain("claimedRecord === undefined");
    const authorization = wrapper.indexOf("delegatedGrantFacet(");
    const noGrant = wrapper.indexOf("grantFacet === null");
    const cacheRead = wrapper.indexOf("findCached(ctx)");
    const replayReturn = wrapper.indexOf("return cached.response");
    expect(authorization).toBeGreaterThan(-1);
    expect(noGrant).toBeGreaterThan(authorization);
    expect(cacheRead).toBeGreaterThan(noGrant);
    expect(replayReturn).toBeGreaterThan(cacheRead);
  });
});

/* -------------------------------------------------------------------------- */
/* The counter-test: quiet on the innocent tree                               */
/* -------------------------------------------------------------------------- */

/* -------------------------------------------------------------------------- */
/* (k) a MANAGE read never sits on a page a lower grant opens                 */
/* -------------------------------------------------------------------------- */

/**
 * The class behind the dashboard's empty cards: `GET /api/insights/presence`
 * declared MANAGE while the dashboard that reads it opens to every grant over
 * the whole record. Below MANAGE the refusal is `sharing.access.denied`, the
 * grant-loss code, so the client either asks and evicts its visitor or stops
 * asking and shows cards with nothing behind them. Neither is a fix; the read
 * has to declare the level of the page it sits on.
 *
 * So for every route module whose GET declares `"manage"`, this walks the
 * client source from each file naming the route's URL (string and template
 * literals, not comments) up the import graph (static, re-exported and
 * dynamic imports) to the `page.tsx` / `layout.tsx` files that mount it, and
 * asks the browser's own page gate (`isSharedRecordPathOpen`) whether a
 * delegate below MANAGE opens that page. One that does is an offender.
 *
 * A MANAGE read that must stay on such a page anyway names its reason here.
 */
const MANAGE_READS_ON_OPEN_PAGES: Record<string, string> = {
  "app/api/insights/biomarker-assessment/route.ts":
    "Model-written text, and a miss enqueues a generation. The lab detail asks only when the `statusText` capability is available, and a delegate's provider credential policy is `deny`, so the capability is unavailable to every viewer this route refuses.",
  "app/api/insights/metric-status/route.ts":
    "Model-written text behind the same `useInsightStatus` hook and the same `statusText` gate as the biomarker assessment; reached from the lab detail only through that hook's module.",
};

/** Delegates below MANAGE: the whole record, and each section on its own. */
const BELOW_MANAGE_VIEWERS: readonly RecordViewer[] = [
  {
    inSharedRecord: true,
    recordKind: "shared",
    level: "write",
    sections: null,
  },
  ...SHARE_DOMAINS.map((domain): RecordViewer => ({
    inSharedRecord: true,
    recordKind: "shared",
    level: "write",
    sections: [domain],
  })),
];

let clientFilesCache: string[] | null = null;

/** Client source: everything but the request handlers and the tests. */
function clientSourceFiles(): string[] {
  clientFilesCache ??= sourceFiles().filter(
    (rel) => !rel.startsWith("app/api/") && !rel.endsWith("/route.ts"),
  );
  return clientFilesCache;
}

let importersCache: Map<string, Set<string>> | null = null;

/** Resolve an `@/` or relative specifier to a client source file, or null. */
function resolveSpecifier(
  from: string,
  spec: string,
  known: ReadonlySet<string>,
): string | null {
  let base: string;
  if (spec.startsWith("@/")) base = spec.slice(2);
  else if (spec.startsWith(".")) {
    const parts = from.split("/").slice(0, -1);
    for (const seg of spec.split("/")) {
      if (seg === "..") parts.pop();
      else if (seg !== ".") parts.push(seg);
    }
    base = parts.join("/");
  } else return null;
  for (const candidate of [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    `${base}/index.ts`,
    `${base}/index.tsx`,
  ]) {
    if (known.has(candidate)) return candidate;
  }
  return null;
}

/** file -> the files that import it, from `ts.preProcessFile` (comment-aware). */
function importers(): Map<string, Set<string>> {
  if (importersCache) return importersCache;
  const files = clientSourceFiles();
  const known = new Set(files);
  const graph = new Map<string, Set<string>>();
  for (const rel of files) {
    const info = ts.preProcessFile(read(rel), true, true);
    for (const ref of info.importedFiles) {
      const target = resolveSpecifier(rel, ref.fileName, known);
      if (target === null) continue;
      if (!graph.has(target)) graph.set(target, new Set());
      graph.get(target)!.add(rel);
    }
  }
  importersCache = graph;
  return graph;
}

/**
 * The names a barrel re-exports from `target` (`export { A, B as C } from`),
 * or null when it does not name them (an import, or `export *`). A barrel
 * such as `chart-runtime` re-exports every chart, so a page that loads it for
 * one chart does not mount the others; the walk follows the barrel only to the
 * importers that name what it re-exports.
 */
function reexportedFrom(barrel: string, target: string): string[] | null {
  // Most files re-export nothing; the walk asks for every edge it follows.
  if (!/export\s*(?:type\s*)?\{[^}]*\}\s*from/.test(read(barrel))) return null;
  const known = new Set(clientSourceFiles());
  const names: string[] = [];
  const pattern = /export\s*(?:type\s*)?\{([^}]*)\}\s*from\s*["']([^"']+)["']/g;
  for (const match of read(barrel).matchAll(pattern)) {
    if (resolveSpecifier(barrel, match[2], known) !== target) continue;
    for (const item of match[1].split(",")) {
      const name = item
        .trim()
        .split(/\s+as\s+/)
        .pop()
        ?.trim();
      if (name) names.push(name.replace(/^type\s+/, ""));
    }
  }
  return names.length > 0 ? names : null;
}

const literalCache = new Map<string, string[]>();

/**
 * The URL literals a module passes on: a template's holes read as `X`.
 * A literal that is a property key or an element of a list is a name for the
 * route (the OpenAPI registry, the proxy's bypass list), not a request.
 */
function apiLiteralsIn(rel: string): string[] {
  const cached = literalCache.get(rel);
  if (cached) return cached;
  const text = read(rel);
  const found: string[] = [];
  if (text.includes("/api/")) {
    const parsed = ts.createSourceFile(
      rel,
      text,
      ts.ScriptTarget.Latest,
      true,
      rel.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
    );
    const isName = (node: ts.Node): boolean =>
      ts.isArrayLiteralExpression(node.parent) ||
      (ts.isPropertyAssignment(node.parent) && node.parent.name === node) ||
      ts.isLiteralTypeNode(node.parent);
    const walk = (node: ts.Node): void => {
      if (
        (ts.isStringLiteral(node) ||
          ts.isNoSubstitutionTemplateLiteral(node)) &&
        !isName(node)
      ) {
        found.push(node.text);
      } else if (ts.isTemplateExpression(node) && !isName(node)) {
        found.push(
          node.head.text +
            node.templateSpans.map((span) => `X${span.literal.text}`).join(""),
        );
      }
      node.forEachChild(walk);
    };
    walk(parsed);
  }
  const literals = found.filter((literal) => literal.startsWith("/api/"));
  literalCache.set(rel, literals);
  return literals;
}

/** `app/api/a/[id]/route.ts` -> a matcher for `/api/a/<anything>[?…]`. */
function routeUrlPattern(rel: string): RegExp {
  const path = rel.slice("app".length, -"/route.ts".length);
  const body = path
    .split("/")
    .map((seg) =>
      /^\[.+\]$/.test(seg) ? "[^/?]+" : seg.replace(/[.*+?^${}()|\\]/g, "\\$&"),
    )
    .join("/");
  return new RegExp(`^${body}(\\?.*)?$`);
}

/** `app/(g)/a/[id]/page.tsx` -> `/a/x`, the browser path the page serves. */
function pagePathOf(rel: string): string | null {
  const match = /^app\/(?:(.*)\/)?(page|layout)\.tsx$/.exec(rel);
  if (!match) return null;
  const segments = (match[1] ?? "")
    .split("/")
    .filter((seg) => seg !== "" && !/^\(.+\)$/.test(seg))
    .map((seg) => (/^\[.+\]$/.test(seg) ? "x" : seg));
  return `/${segments.join("/")}`;
}

/** The browser paths of every page or layout that mounts a file naming the URL. */
function pagesReaching(routeRel: string): string[] {
  const pattern = routeUrlPattern(routeRel);
  const callers = clientSourceFiles().filter((rel) =>
    apiLiteralsIn(rel).some((literal) => pattern.test(literal)),
  );
  const graph = importers();
  // A state is a file plus, when it was reached as a barrel, the names the
  // next importer must use to mount what the walk came from.
  const seen = new Set<string>(callers);
  const queue: [string, string[] | null][] = callers.map((rel) => [rel, null]);
  while (queue.length > 0) {
    const [rel, names] = queue.pop()!;
    for (const parent of graph.get(rel) ?? []) {
      if (
        names !== null &&
        !names.some((name) => new RegExp(`\\b${name}\\b`).test(read(parent)))
      ) {
        continue;
      }
      if (seen.has(parent)) continue;
      seen.add(parent);
      queue.push([parent, reexportedFrom(parent, rel)]);
    }
  }
  return [...seen]
    .map(pagePathOf)
    .filter((path): path is string => path !== null)
    .sort();
}

function manageReads(): string[] {
  return routeModules().filter((rel) =>
    resolverVerbsIn(rel, "manage").includes("GET"),
  );
}

describe(
  "(k) a MANAGE read never sits on a page a lower grant opens",
  {
    timeout: 60_000,
  },
  () => {
    it("the walk reaches the pages it should", () => {
      // Non-zero evidence for every step. The presence route is read by the
      // dashboard, so its walk must arrive at `/`; the MANAGE reads as a set
      // must arrive at Insights pages; and the population must not be empty.
      expect(pagesReaching("app/api/insights/presence/route.ts")).toContain(
        "/",
      );
      expect(pagesReaching("app/api/insights/glp1-plateau/route.ts")).toContain(
        "/medications/x",
      );
      const reads = manageReads();
      expect(reads.length).toBeGreaterThan(20);
      const reached = reads.flatMap(pagesReaching);
      expect(reached.some((path) => path.startsWith("/insights"))).toBe(true);
    });

    it("no page a delegate below MANAGE opens reaches a MANAGE read", () => {
      const offenders: string[] = [];
      for (const rel of manageReads()) {
        if (rel in MANAGE_READS_ON_OPEN_PAGES) continue;
        for (const path of pagesReaching(rel)) {
          const open = BELOW_MANAGE_VIEWERS.some((viewer) =>
            isSharedRecordPathOpen(path, viewer),
          );
          if (open) offenders.push(`${rel} <- ${path}`);
        }
      }
      expect(
        offenders,
        'A read on a page a lower grant opens declares the level of that page: requireRecordAuth("read", …), and the client asks only where the rule admits the viewer.',
      ).toEqual([]);
    });

    it("every exemption is still a MANAGE read and carries a reason", () => {
      const reads = new Set(manageReads());
      for (const [rel, reason] of Object.entries(MANAGE_READS_ON_OPEN_PAGES)) {
        expect(reads.has(rel), rel).toBe(true);
        expect(reason.trim().length, rel).toBeGreaterThan(0);
      }
    });

    it("the client asks where the route admits, by the route's own rule", () => {
      const declared = (rel: string): RecordRouteRule => {
        const call = callSites(rel).find((c) => c.name === RECORD_RESOLVER);
        expect(call, rel).toBeDefined();
        return {
          guard: "record",
          level: call!.firstArg as "read" | "write" | "manage",
          scope: call!.secondArg as ShareScope,
        };
      };
      expect(declared("app/api/insights/presence/route.ts")).toEqual(
        PRESENCE_RULE,
      );
      expect(declared("app/api/insights/glp1-plateau/route.ts")).toEqual(
        GLP1_PLATEAU_RULE,
      );
    });
  },
);

describe("the guard is quiet on the tree it was written against", () => {
  it("the bare-requireAuth population is scanned and produces no findings", () => {
    const scanned = routeModules();

    // The routes that resolve auth the ordinary way. They are the bulk of the
    // tree and the thing this guard must not shout at. Iterating them is what
    // makes "no findings" a measurement rather than a hope: 344 modules read,
    // parsed where the substring appears, and none of them names a resolver.
    const bare = modulesNaming(scanned, "requireAuth").filter(
      (rel) =>
        !(rel in DELEGABLE_ROUTES) &&
        !(rel in ACTOR_ROUTES) &&
        !(rel in GUARDIAN_ROUTES),
    );
    expect(bare.length).toBeGreaterThan(BARE_REQUIRE_AUTH_FLOOR);

    for (const rel of bare) {
      expect(namesSymbol(rel, RECORD_RESOLVER), rel).toBe(false);
      expect(namesSymbol(rel, ACTOR_RESOLVER), rel).toBe(false);
      expect(namesSymbol(rel, GUARDIAN_RESOLVER), rel).toBe(false);
    }
  });
});

/* -------------------------------------------------------------------------- */
/* A record's standing link has a guardian path                               */
/* -------------------------------------------------------------------------- */

/**
 * The class behind the emergency card, the care calendar feed and the report
 * schedule shipping as actor routes: a new surface that hands out something
 * standing for a record (a calendar feed, a link a stranger scans) was
 * declared "the caller's own" without asking whether a managed profile, which
 * has nobody who signs in, could ever get one. The cycle feed had already
 * answered it (`requireGuardianAuth`).
 *
 * So every route module that mints a URL credential (`mint…Token(`) for a
 * record resolves through the guardian resolver. A future one that means to
 * serve only the caller's own account names its reason here.
 */
const OWN_ACCOUNT_TOKEN_MINTS: Record<string, string> = {};

describe("a route that mints a standing link for a record", () => {
  it("resolves through the guardian resolver", () => {
    const minting = routeModules().filter((rel) =>
      /\bmint[A-Z]\w*Token\s*\(/.test(readSourceText(join(SRC, rel))),
    );
    // The cycle feed, its rotation, the care feed and the emergency card link.
    expect(minting.length).toBeGreaterThanOrEqual(4);
    const offenders = minting.filter(
      (rel) =>
        !(rel in OWN_ACCOUNT_TOKEN_MINTS) &&
        !(rel in GUARDIAN_ROUTES && namesSymbol(rel, GUARDIAN_RESOLVER)),
    );
    expect(
      offenders,
      "A record's standing link is the owner's or a managed profile's guardian's: resolve through requireGuardianAuth and list the route in GUARDIAN_ROUTES.",
    ).toEqual([]);
  });
});
