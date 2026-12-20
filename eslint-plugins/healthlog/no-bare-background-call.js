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
 *   - `void <call>` as a statement,
 *   - a statement `<call>.then(…)`, `.catch(…)` or `.finally(…)`: a promise
 *     started and dropped in the same breath,
 *   - `queueMicrotask(…)` and `setImmediate(…)`.
 *
 * A handler attached to a promise the code holds (`read.catch(…)` on a
 * memoised read, `operation.then(…)` inside a timeout race) is bookkeeping on
 * work that is awaited elsewhere, not a start, so a chain whose root is a
 * name rather than a call is not flagged.
 *
 * Not flagged either: files that open with "use client" and the browser-only
 * folders in CLIENT_PATHS (the browser has neither a wide event nor the test
 * registry), tests, and the logging module that implements the helpers.
 * ALLOWED lists method names that release a resource rather than start work,
 * ALLOWED_SITES single places where a bare start is the point; each entry
 * says why.
 */

"use strict";

/** Method or function names a bare start may use, and why. */
const ALLOWED = {
  // A stream reader's cancel settles the reader, not a unit of work; the
  // caller has already finished with the stream.
  cancel: "settles a stream reader the caller is done with",
  // Closing a connection the caller is abandoning (cross-process cache
  // client): there is nothing to await or to log.
  end: "closes a connection the caller is abandoning",
  shutdown: "closes a provider the caller is replacing or dropping",
  destroy: "closes a dispatcher the caller is replacing or dropping",
};

/** `<file>::<callee name>` for a bare start that is deliberate, and why. */
const ALLOWED_SITES = {
  "src/lib/jobs/reminder-worker.ts::startReminderWorker":
    "the worker process entry: a failed start must exit the process",
  "src/lib/jobs/reminder-worker.ts::preloadHandlers":
    "warms the handler imports at worker boot, outside any request or test",
  "src/lib/export/response-stream.ts::<expression>":
    "feeds the response body; the reader drives it, so awaiting it from a test that never reads the stream would hang",
  "src/lib/insights/with-timeout.ts::start":
    "the chain settles the promise the function returns, which the caller awaits",
  "src/lib/measurements/import-apple-health-export.ts::drain":
    "completes a stream write through its callback; the stream awaits it",
  "src/lib/jobs/reminder/worker-lifecycle.ts::race":
    "exits the process once the drain or the deadline settles",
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

    function report(statement, name) {
      if (Object.prototype.hasOwnProperty.call(ALLOWED, name)) return;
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
      ExpressionStatement(node) {
        const expression = unwrap(node.expression);
        if (
          expression.type === "UnaryExpression" &&
          expression.operator === "void"
        ) {
          const argument = unwrap(expression.argument);
          if (argument.type === "CallExpression" && startsWork(argument)) {
            check(node, argument);
          }
          return;
        }
        if (expression.type !== "CallExpression") return;
        const name = calleeName(expression.callee);
        if (name === "queueMicrotask" || name === "setImmediate") {
          report(node, name);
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

noBareBackgroundCall.ALLOWED = ALLOWED;
noBareBackgroundCall.ALLOWED_SITES = ALLOWED_SITES;
module.exports = noBareBackgroundCall;
