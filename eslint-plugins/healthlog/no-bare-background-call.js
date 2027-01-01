/**
 * @fileoverview ESLint rule — server work a caller does not wait for starts
 * through `fireAndForget`, never as a bare promise.
 *
 * A bare start (`void work()`, `work().catch(() => {})`, `queueMicrotask`)
 * runs on after the request or test that started it. The test suite cannot
 * await it (`settleBackgroundTasks()` sees only registered work), so its
 * statements land in the next test's window; a nightly shuffled run failed
 * on exactly that. It also runs inside the request's context, so an
 * `annotate({ action })` from it renames the request's wide event, and a
 * rejection swallowed by `.catch(() => {})` leaves no trace.
 *
 * `fireAndForget(() => work(), { action })` (src/lib/logging/fire-and-forget)
 * fixes all three: it starts the work detached (`runDetached`), registers it
 * for the test suite, and records a rejection under its action label.
 *
 * Flagged, in server files under src/lib and src/app:
 *   - `void <call>` anywhere: as a statement, as the body of an arrow handed
 *     to `setTimeout`, `setInterval` or `forEach`, inside `&&` or `? :`,
 *   - a statement `<call>.then(…)`, `.catch(…)` or `.finally(…)`: a promise
 *     started and dropped in the same breath,
 *   - `queueMicrotask(…)` and `setImmediate(…)`,
 *   - `trackBackgroundTask(x)` whose handle is not a `.catch(…)` or a
 *     two-handler `.then(…)`: the registry expects a handle that cannot
 *     reject, and an uncaught one becomes an unhandled rejection,
 *   - a bare call statement (`work();`, a forgotten `await`) whose callee is
 *     known to return a promise: an `async` function of the same module, an
 *     `async` export of an `@/…` or relative module it imports, or a query on
 *     `prisma` / `tx` (a Prisma query does not even run until awaited),
 *   - an `async` callback handed to `setTimeout`, `setInterval` or
 *     `setImmediate`: the timer drops the promise it returns.
 *
 * Without type information the bare-call check sees only those callees; a
 * promise from anywhere else (a method of an injected client, a function
 * passed in) still passes. Typed linting (`no-floating-promises`) would close
 * that, and costs more memory than the lint job has on this tree.
 *
 * A handler attached to a promise the code holds (`read.catch(…)` on a
 * memoised read, `operation.then(…)` inside a timeout race) is bookkeeping on
 * work that is awaited elsewhere, not a start, so a chain whose root is a
 * name rather than a call is not flagged.
 *
 * Not flagged either: files that open with "use client" and the browser-only
 * folders in CLIENT_PATHS (the browser has neither a wide event nor the test
 * registry), tests, and the logging module that implements the helpers.
 * ALLOWED_SITES lists the single places where a bare call is the point,
 * keyed `<file>::<callee name>`; each entry says why.
 */

"use strict";

/** `<file>::<callee name>` for a bare start that is deliberate, and why. */
const ALLOWED_SITES = {
  // Releasing a resource the caller is done with: nothing to await or log.
  "src/lib/ai/codex-model-catalog.ts::cancel":
    "drops the body of a failed response the caller will not read",
  "src/lib/ai/local-client.ts::cancel":
    "releases a stream reader once the stream loop has ended",
  "src/lib/http/read-capped.ts::cancel":
    "releases a body past its cap; for a copy it settles only after the original",
  "src/lib/idempotency.ts::cancel":
    "releases a tee branch; its cancel settles only after the handler ran",
  "src/lib/import/health-connect/remote-fetch.ts::cancel":
    "drops the body of a response the download refuses",
  "src/lib/labs/ocr-upload.ts::cancel":
    "cancels the reader of an upload that ran past its size cap",
  "src/lib/safe-fetch.ts::cancel":
    "drops the body of a redirect response before following it",
  "src/lib/cache/cross-process.ts::end":
    "closes a notification client the listener is abandoning before it reconnects",
  "src/lib/emergency-card/wallet-pass/push-local.ts::shutdown":
    "closes an APNs provider the caller is replacing or dropping",
  "src/lib/notifications/senders/apns.ts::shutdown":
    "closes the APNs providers when the cache is cleared",
  "src/lib/safe-fetch-dispatcher.ts::destroy":
    "closes dispatchers the caller is replacing",
  "src/lib/jobs/reminder-worker.ts::startReminderWorker":
    "the worker process entry: a failed start must exit the process",
  "src/lib/jobs/reminder-worker.ts::preloadHandlers":
    "warms the handler imports at worker boot, outside any request or test",
  "src/lib/export/response-stream.ts::produce":
    "feeds the response body; the reader drives it, so awaiting it from a test that never reads the stream would hang",
  "src/lib/insights/with-timeout.ts::start":
    "the chain settles the promise the function returns, which the caller awaits",
  "src/lib/measurements/import-apple-health-export.ts::drain":
    "completes a stream write through its callback; the stream awaits it",
  "src/lib/jobs/reminder/worker-lifecycle.ts::race":
    "exits the process once the drain or the deadline settles",
  "src/lib/medications/compliance-payload.ts::flush":
    "the micro-batch flush settles promises its callers each await",
  "src/lib/medications/compliance-payload.ts::setImmediate":
    "closes a micro-batch whose callers each await their own promise",
};

const ENFORCED_PATHS = ["src/lib/", "src/app/"];

const EXEMPT_PATHS = [
  // Implements fireAndForget, runDetached and the registry.
  "src/lib/logging/",
  // Runs in its own child process, with no wide event and no test registry.
  "src/lib/documents/pdf-child.mjs",
];

/** Browser-only folders whose modules carry no "use client" directive. */
const CLIENT_PATHS = ["src/lib/pwa/", "src/lib/queries/"];

const fs = require("node:fs");
const path = require("node:path");

/** Per module path: the names it exports as `async` functions. */
const asyncExportCache = new Map();

function asyncExportsOf(file) {
  if (asyncExportCache.has(file)) return asyncExportCache.get(file);
  const names = new Set();
  let text = "";
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    asyncExportCache.set(file, names);
    return names;
  }
  for (const m of text.matchAll(
    /export\s+async\s+function\s*\*?\s*([A-Za-z_$][\w$]*)/g,
  )) {
    names.add(m[1]);
  }
  for (const m of text.matchAll(
    /export\s+const\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*async\b/g,
  )) {
    names.add(m[1]);
  }
  asyncExportCache.set(file, names);
  return names;
}

/** `@/x/y` or `./y` from `fromFile` to a source file on disk, if one exists. */
function resolveModule(spec, fromFile) {
  let base;
  if (spec.startsWith("@/")) {
    const srcAt = fromFile.lastIndexOf("/src/");
    if (srcAt < 0) return null;
    base = path.join(fromFile.slice(0, srcAt + 5), spec.slice(2));
  } else if (spec.startsWith(".")) {
    base = path.resolve(path.dirname(fromFile), spec);
  } else {
    return null;
  }
  for (const candidate of [
    `${base}.ts`,
    `${base}.tsx`,
    path.join(base, "index.ts"),
  ]) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

function isAsyncFunction(node) {
  return (
    !!node &&
    (node.type === "ArrowFunctionExpression" ||
      node.type === "FunctionExpression" ||
      node.type === "FunctionDeclaration") &&
    node.async === true
  );
}

function toPosix(filename) {
  return filename.replace(/\\/g, "/");
}

function isTestFile(posix) {
  return (
    /\.(test|spec)\.[cm]?[jt]sx?$/.test(posix) ||
    posix.includes("/__tests__/") ||
    posix.includes("/__mocks__/")
  );
}

function isClientModule(ast) {
  for (const node of ast.body) {
    if (node.type !== "ExpressionStatement" || !node.directive) break;
    if (node.directive === "use client") return true;
  }
  return false;
}

/** The name a call is made through: `f()` → f, `a.b.f()` → f. */
function calleeName(callee) {
  if (callee.type === "Identifier") return callee.name;
  if (callee.type === "MemberExpression" && !callee.computed) {
    return callee.property.type === "Identifier" ? callee.property.name : null;
  }
  return null;
}

/** Walk `a().then().catch()` back to the call that started the chain. */
function rootCall(node) {
  let current = node;
  while (
    current.type === "CallExpression" &&
    current.callee.type === "MemberExpression" &&
    ["then", "catch", "finally"].includes(calleeName(current.callee)) &&
    current.callee.object.type === "CallExpression"
  ) {
    current = current.callee.object;
  }
  return current;
}

/**
 * False for a chain hung on a promise the code already holds: the root of
 * `held.then(…).catch(…)` is the member call on a name, not a fresh call.
 */
function startsWork(call) {
  const root = rootCall(call);
  const callee = root.callee;
  return !(
    callee.type === "MemberExpression" &&
    ["then", "catch", "finally"].includes(calleeName(callee)) &&
    callee.object.type !== "CallExpression"
  );
}

function unwrap(node) {
  let current = node;
  while (
    current.type === "TSAsExpression" ||
    current.type === "TSNonNullExpression" ||
    current.type === "ChainExpression"
  ) {
    current = current.expression;
  }
  return current;
}

/** @type {import("eslint").Rule.RuleModule} */
const noBareBackgroundCall = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Server work nobody awaits starts through fireAndForget, not as a bare promise.",
    },
    schema: [],
    messages: {
      bare: "Bare background start `{{name}}`: the test suite cannot await it and a failure leaves no trace. Start it with fireAndForget(() => …, { action }) from @/lib/logging/fire-and-forget, or await it.",
    },
  },
  create(context) {
    const filename = toPosix(context.filename ?? context.getFilename?.() ?? "");
    if (!ENFORCED_PATHS.some((p) => filename.includes(p))) return {};
    if (EXEMPT_PATHS.some((p) => filename.includes(p))) return {};
    if (CLIENT_PATHS.some((p) => filename.includes(p))) return {};
    if (isTestFile(filename)) return {};
    const sourceCode = context.sourceCode ?? context.getSourceCode();
    if (isClientModule(sourceCode.ast)) return {};

    const site = filename.slice(filename.indexOf("src/"));

    // Names in this module that are known to return a promise.
    const asyncNames = new Set();
    for (const node of sourceCode.ast.body) {
      const decl =
        node.type === "ExportNamedDeclaration" && node.declaration
          ? node.declaration
          : node;
      if (decl.type === "FunctionDeclaration" && decl.async && decl.id) {
        asyncNames.add(decl.id.name);
      }
      if (decl.type === "VariableDeclaration") {
        for (const d of decl.declarations) {
          if (d.id.type === "Identifier" && isAsyncFunction(d.init)) {
            asyncNames.add(d.id.name);
          }
        }
      }
      if (
        node.type === "ImportDeclaration" &&
        node.importKind !== "type" &&
        typeof node.source.value === "string"
      ) {
        const resolved = resolveModule(node.source.value, filename);
        if (!resolved) continue;
        const exported = asyncExportsOf(resolved);
        for (const spec of node.specifiers) {
          if (spec.type !== "ImportSpecifier" || spec.importKind === "type") {
            continue;
          }
          const imported =
            spec.imported.type === "Identifier"
              ? spec.imported.name
              : spec.imported.value;
          if (exported.has(imported)) asyncNames.add(spec.local.name);
        }
      }
    }

    /** True when a bare call to this callee drops a promise. */
    function returnsPromise(callee) {
      if (callee.type === "Identifier") return asyncNames.has(callee.name);
      if (callee.type !== "MemberExpression") return false;
      let root = callee;
      while (root.type === "MemberExpression") root = root.object;
      return (
        root.type === "Identifier" &&
        (root.name === "prisma" || root.name === "tx") &&
        callee.object.type === "MemberExpression"
      );
    }

    function report(statement, name) {
      if (
        Object.prototype.hasOwnProperty.call(ALLOWED_SITES, `${site}::${name}`)
      ) {
        return;
      }
      context.report({ node: statement, messageId: "bare", data: { name } });
    }

    function check(statement, call) {
      const root = rootCall(call);
      report(statement, calleeName(root.callee) ?? "<expression>");
    }

    return {
      UnaryExpression(node) {
        if (node.operator !== "void") return;
        const argument = unwrap(node.argument);
        if (argument.type === "CallExpression" && startsWork(argument)) {
          check(node, argument);
        }
      },
      CallExpression(node) {
        const called = calleeName(node.callee);
        if (
          node.callee.type === "Identifier" &&
          ["setTimeout", "setInterval", "setImmediate"].includes(called) &&
          isAsyncFunction(node.arguments[0] && unwrap(node.arguments[0]))
        ) {
          report(node, called);
          return;
        }
        if (called !== "trackBackgroundTask") return;
        const handle = node.arguments[0] && unwrap(node.arguments[0]);
        const settled =
          handle &&
          handle.type === "CallExpression" &&
          handle.callee.type === "MemberExpression" &&
          (calleeName(handle.callee) === "catch" ||
            (calleeName(handle.callee) === "then" &&
              handle.arguments.length >= 2));
        if (!settled) report(node, "trackBackgroundTask");
      },
      ExpressionStatement(node) {
        const expression = unwrap(node.expression);
        if (expression.type !== "CallExpression") return;
        const name = calleeName(expression.callee);
        if (name === "queueMicrotask" || name === "setImmediate") {
          report(node, name);
          return;
        }
        if (
          !["then", "catch", "finally"].includes(name) &&
          returnsPromise(expression.callee)
        ) {
          report(node, name ?? "<expression>");
          return;
        }
        if (
          expression.callee.type === "MemberExpression" &&
          ["then", "catch", "finally"].includes(name) &&
          rootCall(expression).type === "CallExpression" &&
          startsWork(rootCall(expression))
        ) {
          check(node, expression);
        }
      },
    };
  },
};

noBareBackgroundCall.ALLOWED_SITES = ALLOWED_SITES;
module.exports = noBareBackgroundCall;
