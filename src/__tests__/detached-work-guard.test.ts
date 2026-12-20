/**
 * Structural guard: work a request starts and does not wait for is started
 * through `runDetached`, so it cannot rename the request's wide event.
 *
 * Detached work runs inside the request's context. Before `runDetached`, an
 * `annotate({ action })` from it landed on the request's event whenever it
 * ran before the event was emitted: the measurement tail's status re-warm
 * logged a hand-entered reading as `insights.status.invalidate.skipped` on
 * some requests and as `measurement.create` on others.
 *
 * Two shapes start detached work. `fireAndForget` takes a function and
 * starts it detached itself (its signature makes a running promise a type
 * error). `trackBackgroundTask` registers a handle, so every call outside
 * the logging module has to build that handle with `runDetached`, unless the
 * file is listed below with the reason no request can be its caller.
 */
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

import {
  readSource,
  readSourceFolder,
  stripComments,
} from "./helpers/source-files";

const require = createRequire(import.meta.url);

/** Files whose detached work never starts inside a request, and why. */
const NO_REQUEST_CALLER: Record<string, string> = {
  "lib/db-session.ts":
    "the pool's connect hook pins the session time zone; it annotates nothing",
  "lib/pwa/query-persister.ts":
    "runs in the browser, where there is no wide event (and no async_hooks)",
  "lib/jobs/reminder/climb-backfill-at-boot.ts":
    "started once at worker boot, outside any request",
};

/** The argument text of every `trackBackgroundTask(...)` call in `code`. */
export function trackedHandles(code: string): string[] {
  const out: string[] = [];
  for (const m of code.matchAll(/\btrackBackgroundTask\s*\(/g)) {
    let i = m.index + m[0].length;
    let depth = 1;
    while (depth > 0 && i < code.length) {
      if (code[i] === "(") depth += 1;
      else if (code[i] === ")") depth -= 1;
      i += 1;
    }
    out.push(code.slice(m.index + m[0].length, i - 1));
  }
  return out;
}

const startsDetached = (handle: string) => /^\s*runDetached\s*\(/.test(handle);

describe("detached work cannot rename the request's event", () => {
  const files = readSourceFolder("src", {
    floor: 3000,
    include: (rel) =>
      !rel.startsWith("generated/") &&
      !rel.startsWith("lib/logging/") &&
      !rel.includes("__tests__/") &&
      !/\.test\.tsx?$/.test(rel),
  });
  const calls = files.flatMap(([rel, text]) =>
    trackedHandles(stripComments(text)).map((handle) => ({ rel, handle })),
  );

  it("finds the detached starts it polices", () => {
    expect(calls.length).toBeGreaterThanOrEqual(8);
    expect(calls.map((c) => c.rel)).toContain(
      "lib/rollups/after-measurement-mutation.ts",
    );
  });

  it("starts every request-path handle with runDetached", () => {
    const offenders = calls
      .filter((c) => !(c.rel in NO_REQUEST_CALLER))
      .filter((c) => !startsDetached(c.handle))
      .map((c) => `${c.rel}: ${c.handle.replace(/\s+/g, " ").slice(0, 80)}`);
    expect(offenders).toEqual([]);
  });

  it("lists no file that stopped starting detached work", () => {
    const callers = new Set(calls.map((c) => c.rel));
    expect(
      Object.keys(NO_REQUEST_CALLER).filter((rel) => !callers.has(rel)),
    ).toEqual([]);
  });

  it("the matcher reads a nested handle and tells the two shapes apart", () => {
    const [plain, detached] = trackedHandles(
      "trackBackgroundTask(work(a, b(c)).catch(() => {}));\n" +
        "trackBackgroundTask(runDetached(() => work()).catch(() => {}));",
    );
    expect(plain).toBe("work(a, b(c)).catch(() => {})");
    expect(startsDetached(plain)).toBe(false);
    expect(startsDetached(detached)).toBe(true);
  });
});

/**
 * Work a request or job starts and never awaits runs real statements after
 * the caller is done. Started bare, it is out of reach of
 * `settleBackgroundTasks()`, and the next test inherits its tail: the
 * dashboard summary budget read 30 against 28 depending on where a mood
 * recompute landed, and the second-factor grace notice's claim transaction
 * landed in the next request's `$transaction` spy window under a shuffled
 * order.
 *
 * The rule is structural: `healthlog/no-bare-background-call` refuses every
 * `void <call>`, dropped `<call>.then/.catch/.finally` chain, `queueMicrotask`
 * and `setImmediate` in server code under src/lib and src/app, so a start
 * goes through `fireAndForget` (or `trackBackgroundTask(runDetached(...))`).
 * Its exceptions sit in the rule file, each with its reason. This file pins
 * that the rule is on and that the helper it points to is in use.
 */
describe("background starts are registered", () => {
  const config = readSource(
    "eslint.config.mjs",
    "healthlog/no-bare-background-call",
  );
  const files = readSourceFolder("src", {
    floor: 3000,
    include: (rel) =>
      !rel.startsWith("generated/") &&
      !rel.includes("__tests__/") &&
      !/\.test\.tsx?$/.test(rel),
  });

  it("keeps the structural rule at error", () => {
    expect(config).toMatch(
      /["']healthlog\/no-bare-background-call["']\s*:\s*["']error["']/,
    );
  });

  it("finds the starts the rule sends to fireAndForget", () => {
    const starts = files.reduce(
      (n, [, text]) =>
        n +
        (stripComments(text).match(/\bfireAndForget\s*\(\s*\(/g) ?? []).length,
      0,
    );
    expect(starts).toBeGreaterThanOrEqual(150);
  });

  it("gives every exception of the rule a reason", () => {
    const rule =
      require("../../eslint-plugins/healthlog/no-bare-background-call.js") as {
        ALLOWED: Record<string, string>;
        ALLOWED_SITES: Record<string, string>;
      };
    const entries = [
      ...Object.entries(rule.ALLOWED),
      ...Object.entries(rule.ALLOWED_SITES),
    ];
    expect(entries.length).toBeGreaterThan(0);
    for (const [key, reason] of entries) {
      expect(reason.trim().length, key).toBeGreaterThan(20);
    }
  });
});
