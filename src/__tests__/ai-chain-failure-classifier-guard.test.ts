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
 *      `chainFailureCode`, which maps it), or is listed in `EXEMPT` with the
 *      reason it does not answer a request with a refusal reason.
 *   2. No file outside the classifier and the error's own definition reads
 *      the hops with `attempts.every(` / `attempts.some(` to decide a reason.
 *   3. Every read that answers a provider error with a run outcome (the lab
 *      scan, the document reads, the supplement label) passes it through
 *      `providerReadFailure`, which names the reason from the same
 *      classifier; before, an empty reply read as "try a clearer photo".
 *   4. The matchers find what they judge: non-zero counts.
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

/** Catches the chain error but answers no request with a refusal reason. */
const EXEMPT: Record<string, string> = {
  "lib/insights/chain-failure-facts.ts":
    "the nightly pass's facts (first provider, refused credential, nothing sent)",
  "lib/insights/briefing-failure-marker.ts":
    "writes the first hop's status and kind on the dated failure marker; its read side (`classifyBriefingFailure`) is a second rule, the card's settings-lever hint over stored first-hop facts, markers from older releases included",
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

  it("every file that catches it uses the shared classifier, or is exempt", () => {
    const missing = PRODUCTION.filter(
      ([rel, text]) =>
        catchers.includes(rel) &&
        !(rel in EXEMPT) &&
        !IMPORTS_CLASSIFIER.test(text),
    ).map(([rel]) => rel);
    expect(missing).toEqual([]);
  });

  it("the exempt list names files that still catch it", () => {
    expect(
      Object.keys(EXEMPT).filter((rel) => !catchers.includes(rel)),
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

describe("a read's provider error names its reason", () => {
  // A run body that answers a provider error: it records the error as
  // `reason: "provider_error"` and returns an `AiRunOutcome`.
  const readers = PRODUCTION.filter(
    ([, text]) =>
      /reason:\s*"provider_error"/.test(text) && /\bAiRunOutcome\b/.test(text),
  ).map(([rel]) => rel);

  it("finds the reads", () => {
    expect(readers.length).toBeGreaterThanOrEqual(6);
  });

  it("every one passes the error through providerReadFailure", () => {
    expect(
      PRODUCTION.filter(
        ([rel, text]) =>
          readers.includes(rel) && !/\bproviderReadFailure\s*\(/.test(text),
      ).map(([rel]) => rel),
    ).toEqual([]);
  });
});
