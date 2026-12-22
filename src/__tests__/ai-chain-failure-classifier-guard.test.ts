/**
 * Why a provider chain gave nothing usable is decided in one place:
 * `codeForProviderError` in `src/lib/ai/job-failure/classify.ts`.
 *
 * The class: each surface that caught an `AllProvidersFailedError` read the
 * hops on its own. The Coach named an empty reply, a reasoning-only reply
 * and a timeout; the briefing looked only at the status codes, so all three
 * (status 0 or none) read as "connection failed, check your AI settings";
 * the medication recognition answered every chain failure with one 503 the
 * client took for "no AI provider configured". So this file freezes:
 *
 *   1. Every production file that catches the chain error with `instanceof`
 *      imports the shared classifier (`codeForProviderError`, or the Coach's
 *      `chainFailureCode`, which maps it), or is listed in `FACTS_ONLY` with
 *      the reason it only records facts and tells the person nothing.
 *   2. No file outside the classifier and the error's own definition reads
 *      the hops with `attempts.every(` / `attempts.some(` to decide a reason.
 *   3. The matchers find what they judge: non-zero counts.
 */
import { describe, expect, it } from "vitest";

import { readSourceFolder, stripComments } from "./helpers/source-files";

const PRODUCTION = readSourceFolder("src", {
  floor: 2000,
  include: (rel) =>
    !rel.startsWith("generated/") &&
    !rel.includes("__tests__") &&
    !/\.test\.tsx?$/.test(rel),
}).map(([rel, text]) => [rel, stripComments(text)] as const);

const CLASSIFIER = "lib/ai/job-failure/classify.ts";

/** Catches the chain error, records facts, and shows the person nothing. */
const FACTS_ONLY: Record<string, string> = {
  "lib/insights/chain-failure-facts.ts":
    "the nightly pass's facts (first provider, refused credential, nothing sent)",
  "lib/insights/briefing-failure-marker.ts":
    "the first hop's status and kind on the dated failure marker",
  "lib/insights/comprehensive-steps.ts":
    "the background briefing, whose reason the job reporter records",
};

const IMPORTS_CLASSIFIER =
  /import\s*\{[^}]*\b(?:codeForProviderError|chainFailureCode)\b[^}]*\}\s*from\s*"(?:@\/lib\/ai\/job-failure\/classify|@\/lib\/ai\/coach\/turn\/errors|\.\/errors|\.\.\/errors)"/;

describe("one classifier names why a provider chain gave nothing", () => {
  const catchers = PRODUCTION.filter(([, text]) =>
    /\binstanceof\s+AllProvidersFailedError\b/.test(text),
  ).map(([rel]) => rel);

  it("finds the files that catch the chain error", () => {
    expect(catchers.length).toBeGreaterThanOrEqual(6);
  });

  it("every file that catches it uses the shared classifier, or only records facts", () => {
    const missing = PRODUCTION.filter(
      ([rel, text]) =>
        catchers.includes(rel) &&
        !(rel in FACTS_ONLY) &&
        !IMPORTS_CLASSIFIER.test(text),
    ).map(([rel]) => rel);
    expect(missing).toEqual([]);
  });

  it("the facts-only list names files that still catch it", () => {
    expect(
      Object.keys(FACTS_ONLY).filter((rel) => !catchers.includes(rel)),
    ).toEqual([]);
  });

  it("no file but the classifier and the error itself reads the hops to decide", () => {
    const readers = PRODUCTION.filter(([, text]) =>
      /\battempts\s*\.\s*(?:every|some)\s*\(/.test(text),
    ).map(([rel]) => rel);
    expect(readers).toContain("lib/ai/provider-runner.ts");
    expect(
      readers.filter(
        (rel) => rel !== CLASSIFIER && rel !== "lib/ai/provider-runner.ts",
      ),
    ).toEqual([]);
  });
});
