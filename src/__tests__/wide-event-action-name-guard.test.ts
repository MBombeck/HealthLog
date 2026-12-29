/**
 * A wide event's `action.name` is `<surface>.<noun>.<verb>`, one name per
 * kind of event, so a dashboard grouped by it holds still. A status note's
 * cache key (`insights.metric:MAX_HEART_RATE-status.de`) is per metric and
 * per language: used as the name it split every grouping into one row per
 * key, and it overwrote the name of the job or route the event belonged to.
 * The key travels as `meta.cache_action`, one spelling, so a query finds it
 * whichever helper wrote it.
 *
 * A name is a string literal. The files below build one from a closed set
 * (a route family, an import kind, a caller's own literal); a new computed
 * name has to earn a line here.
 */
import { describe, expect, it } from "vitest";
import { join } from "node:path";
import { scanSourceMatches } from "./helpers/source-files";

const SRC = join(process.cwd(), "src");
const shipped = (rel: string) =>
  !rel.startsWith("generated/") &&
  !rel.includes("__tests__") &&
  !/\.test\.tsx?$/.test(rel);

const COMPUTED_NAMES: Readonly<Record<string, string>> = {
  "app/api/coach/reminder-suggestions/route.ts": "accept or dismiss",
  "app/api/encounters/[id]/links/route.ts": "link or unlink",
  "app/api/labs/[id]/links/route.ts": "link or unlink",
  "app/api/medications/[id]/links/route.ts": "link or unlink",
  "app/api/vaccinations/[id]/links/route.ts": "link or unlink",
  "lib/insights/score-row.ts": "the nightly job's literal name",
  "app/api/record-settings/[family]/route.ts": "the record family segment",
  "lib/optimistic-lock.ts": "the caller's literal conflict name",
  "lib/insights/comprehensive-support.ts": "the generation outcome enum",
  "lib/workouts/batch-ingest/ingest.ts": "the batch route's audit action",
  "lib/ai/wire-refusal.ts": "the refusal's literal event name",
  "lib/ai/coach/turn/provenance.ts": "the provenance outcome literal",
  "lib/api/body.ts": "the route's literal parse-failure name",
  "lib/documents/ocr-read.ts": "the surface's literal event names",
  "lib/sync/external-id-delete.ts": "the record domain",
  "lib/jobs/record-file-import-worker.ts": "the import kind",
  "lib/jobs/data-arrival.ts": "the arrival kind",
  "lib/import/staged-upload.ts": "the upload spec's literal",
  "lib/import/file-import/upload.ts": "the import kind",
  "lib/import/record-import-route.ts": "the import route's literal",
  "lib/managed-profiles/claim-gate.ts": "the claim surface",
  "lib/notifications/test-delivery-failure.ts": "the notification channel",
  "lib/push-relay/operator-switch.ts": "the switch outcome literal",
  "lib/arrivals/emit-shared.ts": "the arrival kind",
  "lib/mcp/tool-failure.ts": "tool, resource or prompt",
};

let names: ReturnType<typeof scanSourceMatches> | undefined;
function actionNames() {
  return (names ??= scanSourceMatches(SRC, /action:\s*\{\s*name:\s*[^}]+\}/g, {
    fileFloor: 3000,
    matchFloor: 1000,
    stripComments: true,
    include: shipped,
  }));
}

describe("wide-event action names", () => {
  it("never names an event after a cache key", () => {
    const keyed = actionNames()
      .filter((m) => /\bcache(?:Action|Key)\b/.test(m.text))
      .map((m) => `${m.file}:${m.line} ${m.text}`);
    expect(keyed).toEqual([]);
  });

  it("computes a name only where the set is closed", () => {
    // A ternary between two literals is still a literal name.
    const computed = actionNames().filter((m) => {
      const expr = /name:\s*([^,}]*)/.exec(m.text)?.[1] ?? "";
      return expr.includes("`") || !/["']/.test(expr);
    });
    const unlisted = computed
      .filter((m) => !(m.file in COMPUTED_NAMES))
      .map((m) => `${m.file}:${m.line} ${m.text}`);
    expect(unlisted).toEqual([]);
    const stale = Object.keys(COMPUTED_NAMES).filter(
      (file) => !computed.some((m) => m.file === file),
    );
    expect(stale).toEqual([]);
  });

  it("carries the status note's key as meta.cache_action only", () => {
    const metas = scanSourceMatches(SRC, /meta:\s*\{[^}]*\}/g, {
      fileFloor: 3000,
      matchFloor: 500,
      stripComments: true,
      include: shipped,
    });
    const camel = metas
      .filter((m) => /(?:\{|,)\s*cacheAction\s*[,:}]/.test(m.text))
      .map((m) => `${m.file}:${m.line}`);
    expect(camel).toEqual([]);
  });
});
