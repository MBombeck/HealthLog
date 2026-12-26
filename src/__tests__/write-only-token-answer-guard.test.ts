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
    "the home the caller named and when it became active",
  "app/api/health-connect/batch/route.ts": "a status per record",
  "app/api/health-connect/state/route.ts":
    "the sync state of the paired phone, no reading",
  "app/api/ingest/medication/route.ts": "ingestAnswer",
  "app/api/measurements/batch/route.ts": "a status per entry",
  "app/api/measurements/route.ts":
    "a new row; a named sleep stage stored before through writeOnlyAnswer",
  "app/api/nutrients/batch/route.ts": "a status per entry",
  "app/api/nutrition/meals/batch/route.ts": "a status and an id per meal",
  "app/api/workouts/batch/route.ts": "a status per workout",
};

const AUTHENTICATES =
  /\b(?:requireAuth|requireRecordAuth|requirePairedDevice)\s*\(/;

describe("the answer to a write-only token", () => {
  it("knows every scope there is", () => {
    const named = files.flatMap((rel) =>
      [
        ...code(rel).matchAll(
          /\brequire(?:Record)?Auth\s*\([^;]*?\b([A-Z_]+_SCOPE)\b/g,
        ),
      ].map((m) => m[1]),
    );
    expect([...new Set(named)].sort()).toEqual(
      [...READING_SCOPES, ...WRITE_ONLY_SCOPES].sort(),
    );
  });

  it("is reviewed for every route such a token reaches", () => {
    const scope = new RegExp(`\\b(?:${WRITE_ONLY_SCOPES.join("|")})\\b`);
    const reached = files.filter((rel) => {
      if (!/^app\/api\/.*route\.ts$/.test(rel)) return false;
      // The routes that mint such a token take a session.
      if (rel.startsWith("app/api/tokens/")) return false;
      const src = code(rel);
      return (
        (AUTHENTICATES.test(src) &&
          (scope.test(src) || /\brequirePairedDevice\s*\(/.test(src))) ||
        // A route that looks its token up itself.
        /\bapiToken\s*\.\s*findUnique\s*\(\s*\{\s*where:\s*\{\s*tokenHash\b/.test(
          src,
        )
      );
    });
    expect(reached).toEqual(Object.keys(ANSWERS).sort());
  });

  it("goes through the helpers where a stored row could come back", () => {
    const ingest = code("app/api/ingest/medication/route.ts");
    const answers = [...ingest.matchAll(/\bapiSuccess\s*\(\s*(\w*)/g)];
    expect(answers.length).toBeGreaterThan(0);
    expect(answers.map((m) => m[1])).toEqual(answers.map(() => "ingestAnswer"));
    expect(code("lib/measurements/create/create-sleep-stage.ts")).toMatch(
      /\bwriteOnlyAnswer\s*\(/,
    );
  });
});
