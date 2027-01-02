/**
 * A token that may only write gets nothing back that it did not send.
 *
 * Every route such a token reaches is listed here with the reason its answer
 * holds nothing stored. A new route, or a new scope, fails until somebody has
 * looked at what it answers when the row was there before: a duplicate, a
 * retry or an update is where a note or a corrected value came back.
 */
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import {
  readSource,
  readSourceText,
  stripComments,
  walkSourceFiles,
} from "./helpers/source-files";

const SRC = join(process.cwd(), "src");

const files = walkSourceFiles(SRC, { floor: 3000 })
  .filter((rel) => !rel.startsWith("generated/") && !rel.includes("__tests__"))
  .sort();
const code = (rel: string) => stripComments(readSourceText(join(SRC, rel)));

/** The scopes that read by design. Every other scope is write-only. */
const READING_SCOPES = ["FHIR_READ_SCOPE"];

const WRITE_ONLY_SCOPES = [
  "DOCUMENTS_WRITE_SCOPE",
  "ENVIRONMENT_HOME_ACTIVATE_SCOPE",
  "HEALTH_CONNECT_WRITE_SCOPE",
  "MEASUREMENTS_WRITE_SCOPE",
  "WORKOUTS_WRITE_SCOPE",
];

/** Route to what it answers such a token. */
const ANSWERS: Record<string, string> = {
  "app/api/custom-metrics/[id]/entries/route.ts":
    "always a new entry, so the row is what was sent",
  "app/api/documents/inbound/route.ts":
    "a receipt (id, duplicate), never the stored document",
  "app/api/documents/inbound/source/route.ts":
    "whether a source key the caller names was sent before",
  "app/api/environment/homes/active/route.ts":
    "the home the caller named and when it became active; for one already active that is the stored time, an exception that tells no more than the switch",
  "app/api/health-connect/batch/route.ts": "a status per record",
  "app/api/health-connect/state/route.ts":
    "the sync state of the paired phone and the time of the newest reading per type, so it knows where to go on; no value",
  "app/api/ingest/medication/route.ts":
    "ingestAnswer; a retry names the planned time the dose is on now, so also one the person moved it to",
  "app/api/ingest/openscale/route.ts":
    "counts of what the message held, the same whether the record had it; a refusal names the openScale users the message named, or the one the token was set up for",
  "app/api/measurements/batch/route.ts": "a status per entry",
  "app/api/measurements/route.ts":
    "a new row; a named sleep stage stored before through writeOnlyAnswer",
  "app/api/nutrients/batch/route.ts": "a status per entry",
  "app/api/nutrition/meals/batch/route.ts":
    "a status and an id per meal, and state, a hash over the stored amounts",
  "app/api/workouts/batch/route.ts": "a status per workout",
};

/** The text between the parentheses of every call to one of `names`. */
function callArgs(src: string, names: readonly string[]): string[] {
  const calls = new RegExp(
    `(?<!function\\s)\\b(?:${names.join("|")})\\s*\\(`,
    "g",
  );
  return [...src.matchAll(calls)].map((call) => {
    const open = call.index + call[0].length;
    let depth = 1;
    let end = open;
    while (end < src.length && depth > 0) {
      if (src[end] === "(") depth++;
      if (src[end] === ")") depth--;
      end++;
    }
    return src.slice(open, end - 1);
  });
}

/** Every scope a file hands to an auth guard: a constant or plain text. */
function scopesIn(src: string): string[] {
  return callArgs(src, ["requireAuth", "requireRecordAuth"]).flatMap((args) => [
    ...(args.match(/\b[A-Z][A-Z_]*_SCOPE\b|\bSCOPE_[A-Z_]+\b/g) ?? []),
    ...(args.match(/["'`][a-z][\w-]*:[^\s"'`]+["'`]/g) ?? []),
  ]);
}

const writeOnly = (src: string) =>
  scopesIn(src).some((scope) => !READING_SCOPES.includes(scope));

/** Functions under `lib/` that name a write-only scope for their callers. */
const HELPERS = files
  .filter((rel) => rel.startsWith("lib/") && writeOnly(code(rel)))
  .flatMap((rel) =>
    [...code(rel).matchAll(/export (?:async )?(?:function|const) (\w+)/g)].map(
      (m) => m[1],
    ),
  );

describe("the answer to a write-only token", () => {
  it("knows every scope there is", () => {
    const named = files.flatMap((rel) => scopesIn(code(rel)));
    expect([...new Set(named)].sort()).toEqual(
      [...READING_SCOPES, ...WRITE_ONLY_SCOPES].sort(),
    );
  });

  it("is reviewed for every route such a token reaches", () => {
    // Non-zero proof for the arm that follows a scope through a helper.
    expect(HELPERS).toContain("requirePairedDevice");
    const reached = files.filter((rel) => {
      if (!/^app\/api\/.*route\.ts$/.test(rel)) return false;
      // The routes that mint such a token take a session.
      if (rel.startsWith("app/api/tokens/")) return false;
      const src = code(rel);
      return (
        writeOnly(src) ||
        callArgs(src, HELPERS).length > 0 ||
        // A route that looks its token up itself.
        /\bapiToken\s*\.\s*findUnique\s*\(\s*\{\s*where:\s*\{\s*tokenHash\b/.test(
          src,
        )
      );
    });
    expect(reached).toEqual(Object.keys(ANSWERS).sort());
  });

  it("sees a scope written as text, and every scope of a call", () => {
    expect(
      scopesIn(
        'await requireAuth("labs:write", { also: [A_WRITE_SCOPE, FHIR_READ_SCOPE] });',
      ).sort(),
    ).toEqual(['"labs:write"', "A_WRITE_SCOPE", "FHIR_READ_SCOPE"]);
  });

  it("goes through the helpers where a stored row could come back", () => {
    const ingest = stripComments(
      readSource(
        "src/app/api/ingest/medication/route.ts",
        "alreadyTakenAnswer(",
      ),
    );
    const answers = [...ingest.matchAll(/\bapiSuccess\s*\(\s*(\w*)/g)];
    expect(answers.length).toBeGreaterThan(0);
    expect(answers.map((m) => m[1])).toEqual(answers.map(() => "ingestAnswer"));
    expect(
      stripComments(
        readSource(
          "src/lib/measurements/create/create-sleep-stage.ts",
          "createNamedSleepStage(",
        ),
      ),
    ).toMatch(/\bwriteOnlyAnswer\s*\(/);
  });
});
