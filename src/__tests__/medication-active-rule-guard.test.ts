import { describe, expect, it } from "vitest";

import { readSourceFolder } from "./helpers/source-files";

/**
 * #1952 — whether a medication counts as active is one rule
 * (`src/lib/medications/medication-active.ts`): the switch on AND the course
 * not over. The switch alone (`active: true`) still reads a course whose end
 * date has passed as active, so a reader that filters on it alone has to be
 * one the list below names.
 *
 * Three checks:
 *   1. A medication read that filters on `active: true` sits in a file that
 *      asks the rule (`isMedicationActiveAt` or `medicationActiveWhere`), or
 *      is in `SWITCH_ONLY`. A new reader fails here until it asks the rule
 *      or is listed with a reason in review.
 *   2. Nothing but the rule's own module compares `courseStatusAt(...)` with
 *      "ENDED" to decide it.
 *   3. Every reader of pause eras on the day surfaces (day view, day index,
 *      visit preparation, timeline) and the doctor report clamps a pause to
 *      its course (`pauseEraSpan` / `pauseEraInCourse`).
 *
 * Matchers are whitespace-tolerant and each asserts a non-zero match count,
 * so an empty match set fails instead of passing.
 */

/** The balanced `(...)` or `{...}` that opens at `start`. */
function balanced(src: string, start: number): string {
  const open = src[start];
  const close = open === "(" ? ")" : "}";
  let depth = 0;
  for (let i = start; i < src.length; i++) {
    if (src[i] === open) depth++;
    else if (src[i] === close && --depth === 0) return src.slice(start, i + 1);
  }
  return src.slice(start);
}

/** `text` without its `select: {...}` and `include: {...}` projections. */
function withoutProjections(text: string): string {
  let out = text;
  for (;;) {
    const m = /\b(?:select|include)\s*:\s*\{/.exec(out);
    if (!m) return out;
    const open = m.index + m[0].length - 1;
    out = out.slice(0, m.index) + out.slice(open + balanced(out, open).length);
  }
}

/** A medication query, a relation filter on one, or a named where constant. */
const MEDICATION_READ =
  /\bmedication\s*\.\s*(?:findMany|findFirst|findFirstOrThrow|count|groupBy|aggregate)\s*\(|\bmedication\s*:\s*\{|\bconst\s+\w*MEDICATION\w*\s*(?::[^=]+)?=\s*\{/g;
const SWITCH_FILTER = /\bactive\s*:\s*true\b/;
const ASKS_THE_RULE = /\b(?:isMedicationActiveAt|medicationActiveWhere)\s*\(/;

/**
 * Readers that filter on the switch alone, as of the rule landing. Each reads
 * a window or a dose, not "is it active now": the compliance and status
 * readers bound what they expect by the courses, and the dose readers take
 * the dose's resolved state, which never offers a dose of an ended course.
 * Shrink this list; never grow it without a reason in review.
 */
const SWITCH_ONLY = [
  "src/app/api/admin/notifications/reminder-check/route.ts",
  "src/app/api/insights/cards/route.ts",
  "src/app/api/insights/presence/route.ts",
  "src/lib/analytics/schedule-anchored-compliance.ts",
  "src/lib/doctor-report/collect-medications.ts",
  "src/lib/insights/blood-pressure-status.ts",
  "src/lib/insights/comprehensive-overview/medication-compliance.ts",
  "src/lib/insights/correlation-channel-series.ts",
  "src/lib/insights/derived/adherence-storyline.ts",
  "src/lib/insights/feature-medications.ts",
  "src/lib/insights/glp1-plateau.ts",
  "src/lib/insights/medication-compliance-status.ts",
  "src/lib/jobs/reminder/medication-reminder-check.ts",
  "src/lib/medications/dose-state/resolved-slots.ts",
  "src/lib/medications/scheduling/project-today-intakes.ts",
  "src/lib/navigation/nav-counts.ts",
  "src/lib/push-relay/activity-slot.ts",
  "src/lib/push-relay/capability.ts",
  "src/lib/targets/build-response.ts",
].sort();

/** The readers that answer "active now" and must ask the rule. */
const MUST_ASK_THE_RULE = [
  "src/app/api/ingest/medication/route.ts",
  "src/lib/dashboard/meds-today.ts",
  "src/lib/emergency-card/card-data.ts",
  "src/lib/jobs/medication-low-stock.ts",
  "src/lib/medications/scheduled-doses.ts",
  "src/lib/push-relay/live-activity.ts",
  "src/lib/telegram-dose-medications.ts",
];

const files = readSourceFolder("src", {
  floor: 1000,
  include: (rel) =>
    !rel.startsWith("generated/") &&
    !rel.includes("__tests__/") &&
    !/\.test\.tsx?$/.test(rel),
}).map(([rel, src]) => ({ rel: `src/${rel}`, src }));

describe("the one medication active rule", () => {
  it("is asked by every switch-filtered medication read or the read is listed", () => {
    let switchReads = 0;
    const unlisted: string[] = [];
    for (const { rel, src } of files) {
      let reads = 0;
      for (const m of src.matchAll(MEDICATION_READ)) {
        const body = balanced(src, m.index + m[0].length - 1);
        if (SWITCH_FILTER.test(withoutProjections(body))) reads++;
      }
      switchReads += reads;
      if (reads > 0 && !ASKS_THE_RULE.test(src)) unlisted.push(rel);
    }
    // The matcher must find the switch reads, or this check proves nothing.
    expect(switchReads).toBeGreaterThanOrEqual(20);
    expect(unlisted.sort()).toEqual(SWITCH_ONLY);
  });

  it("is asked by every reader that answers whether a medication is active now", () => {
    const missing = MUST_ASK_THE_RULE.filter((rel) => {
      const file = files.find((f) => f.rel === rel);
      return !file || !ASKS_THE_RULE.test(file.src);
    });
    expect(missing).toEqual([]);
  });

  it("is the only place that reads ENDED off courseStatusAt to decide it", () => {
    const ENDED_COMPARE = /courseStatusAt\s*\([^;]*?\)\s*[!=]==\s*"ENDED"/g;
    const hits = files.flatMap(({ rel, src }) =>
      [...src.matchAll(ENDED_COMPARE)].map(() => rel),
    );
    // Positive control: the rule's own pause clamp compares this way.
    expect(hits).toContain("src/lib/medications/medication-active.ts");
    expect(hits.filter((rel) => !rel.endsWith("medication-active.ts"))).toEqual(
      [],
    );
  });

  it("clamps a pause to its course wherever a day surface or the report reads one", () => {
    const PAUSE_READERS = [
      "src/lib/day/records.ts",
      "src/lib/day/day-index.ts",
      "src/lib/day/visit-preparation.ts",
      "src/lib/timeline/lanes.ts",
      "src/lib/doctor-report/collect-medications.ts",
    ];
    const CLAMP = /\bpauseEras?(?:Span|InCourse)\s*\(/;
    // Every day or timeline file that reads pause eras is in the list.
    const dayReaders = files
      .filter(
        ({ rel, src }) =>
          /^src\/lib\/(?:day|timeline)\//.test(rel) &&
          /\bmedicationPauseEra\s*\.\s*findMany\s*\(/.test(src),
      )
      .map(({ rel }) => rel);
    expect(dayReaders.length).toBeGreaterThanOrEqual(3);
    expect(dayReaders.filter((rel) => !PAUSE_READERS.includes(rel))).toEqual(
      [],
    );
    const unclamped = PAUSE_READERS.filter((rel) => {
      const file = files.find((f) => f.rel === rel);
      return !file || !CLAMP.test(file.src);
    });
    expect(unclamped).toEqual([]);
  });
});
