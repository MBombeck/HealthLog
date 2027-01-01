/**
 * A plan counted from the last dose is placed through a recurrence context.
 * Built from the medication's latest take alone, it lets the daily dose of
 * another plan move the weekly one, which then never comes again. So a file
 * that builds one says where each plan stands (`rollingPlans`), or is listed
 * here with the reason why it cannot.
 */
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { readSourceText, walkSourceFiles } from "./helpers/source-files";

const SRC = join(process.cwd(), "src");
const read = (file: string) => readSourceText(join(SRC, file));

const PLACES_A_DOSE =
  /\b(?:buildRecurrenceContext|toRecurrenceCtx|computeNextDue|computeNextDueAt)\s*\(/;

const EXEMPT: Record<string, string> = {
  "lib/medications/scheduling/next-due.ts":
    "places what the caller's medication carries",
  "lib/medications/scheduling/take-before-move.ts":
    "places what the loaded medication carries, and counts such a plan by its interval",
  "lib/medications/scheduling/take-before-change.ts":
    "places the fixed days of a past plan, never one counted from a take",
  "lib/analytics/compliance/adapters.ts":
    "the card's own calculation adds the plans to the context it gets",
};

describe("a reader that places a dose knows the plans", () => {
  const files = walkSourceFiles(SRC, { floor: 3000 }).filter(
    (file) =>
      !file.startsWith("generated/") &&
      !file.includes("__tests__") &&
      PLACES_A_DOSE.test(read(file)),
  );

  it("finds the readers", () => {
    expect(files.length).toBeGreaterThan(8);
    for (const file of Object.keys(EXEMPT)) expect(files).toContain(file);
  });

  it("hands the plans on", () => {
    const without = files.filter(
      (file) => !EXEMPT[file] && !read(file).includes("rollingPlans"),
    );
    expect(without).toEqual([]);
  });
});
