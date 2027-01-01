/**
 * Who reads the questions a person wrote down for a visit.
 *
 * The visit's reason and outcome reach the Coach under the `coach` capability
 * and a connected assistant through `get_visits`. The questions do neither, by
 * decision: they are what the person wants to say to a human. So the table and
 * the two arms that load it are named in a closed list of files, and a new
 * reader is a decision made here. The runtime half: a saved report selection
 * that carries the leaf loses it before the MCP report surfaces read anything.
 *
 * Its limit: it matches the delegate, the relation arms by name and the leaf
 * payload, not a raw SQL read under another spelling; the table's name is
 * matched for that.
 *
 * Mutation checks (each run, each seen red): spread
 * `ENCOUNTER_WITH_QUESTIONS_INCLUDE` into the visits snapshot of the Coach,
 * and drop `selectionWithout` from `mcp/resources.ts`.
 */
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { MCP_WITHHELD_LEAVES } from "@/lib/mcp/doctor-visit-summary";
import {
  selectionFromLeaves,
  selectionWithout,
} from "@/lib/report-selection/selection";

import { readSourceText, walkSourceFiles } from "./helpers/source-files";

const SRC = join(process.cwd(), "src");

const READS =
  /\bencounterQuestion\b|\bencounter_questions\b|ENCOUNTER_QUESTIONS_READ|ENCOUNTER_WITH_QUESTIONS_INCLUDE|ENCOUNTER_QUESTION_BACKUP_READ|\bvisitQuestions\b/;

/** Every file that may touch them, and why. */
const READERS: Record<string, string> = {
  "app/api/encounters/route.ts": "the visit list",
  "app/api/encounters/[id]/route.ts": "the visit",
  "app/api/encounters/[id]/questions/route.ts":
    "one more question, and the refusal of a deleted one; no read",
  "app/api/encounters/[id]/restore/route.ts": "the restored visit",
  "app/api/insights/presence/route.ts":
    "whether one is open, for the report picker; never the text",
  "components/clinician/visit-questions-section.tsx": "the share link",
  "components/settings/report-selection/report-scope-picker.tsx":
    "the picker row, from the presence answer",
  "lib/doctor-report-pdf/visit-questions-section.ts": "the PDF",
  "lib/doctor-report-types.ts": "the report payload's shape",
  "lib/doctor-report/collect.ts": "the report payload",
  "lib/doctor-report/visit-questions.ts": "the report's read",
  "lib/encounters/question-writes.ts": "the writes",
  "lib/encounters/questions.ts": "the one read shape",
  "lib/encounters/service.ts": "the visit include",
  "lib/export/backup-section-models.ts":
    "the name of the table, for a restore that leaves it alone; no read",
  "lib/export/visit-questions-backup.ts": "the backup, both ends",
  "lib/export/visits-backup.ts": "the backup's visit select",
  "lib/fhir/resources/visit-questions.ts": "the FHIR document",
  "lib/openapi/routes/insights/schemas.ts": "the presence schema",
  "lib/queries/use-insights-presence.ts": "the presence type",
  "lib/sync/tombstone-repost-response.ts":
    "the refusal's error code, by its name; no read",
};

const SOURCES = walkSourceFiles(SRC, {
  floor: 3000,
  extensions: [".ts", ".tsx"],
}).filter(
  (file) => !file.startsWith("generated/") && !file.includes("__tests__"),
);
const text = (file: string) => readSourceText(join(SRC, file));

describe("the readers of a visit's questions", () => {
  it("are the ones named here, and no model path is among them", () => {
    const found = SOURCES.filter((file) => READS.test(text(file))).sort();
    expect(found).toEqual(Object.keys(READERS).sort());
    expect(
      found.filter((file) => /^lib\/(ai|mcp|insights|daily)\//.test(file)),
    ).toEqual([]);
  });

  it("lose the report leaf on both MCP surfaces", () => {
    const saved = selectionFromLeaves(["VISITS", "VISIT_QUESTIONS"]);
    expect(selectionWithout(saved, MCP_WITHHELD_LEAVES).leaves).toEqual([
      "VISITS",
    ]);
    const callers = SOURCES.filter(
      (file) =>
        file.startsWith("lib/mcp/") &&
        text(file).includes("collectDoctorReportData("),
    );
    expect(callers.sort()).toEqual([
      "lib/mcp/prompts.ts",
      "lib/mcp/resources.ts",
    ]);
    for (const file of callers) {
      expect(text(file), file).toMatch(
        /selectionWithout\(\s*await resolveSavedSelection\(ctx\.userId\),\s*MCP_WITHHELD_LEAVES,?\s*\)/,
      );
    }
  });
});
