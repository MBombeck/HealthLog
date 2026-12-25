/**
 * Every way a dose is written asks first whether the request was answered
 * before (`findKeyedIntake`, or `replacedKeys` for a whole file).
 *
 * The key on the row is not enough: a correction takes it off. The Telegram
 * webhook looked at the row alone, and a message delivered again after the
 * dose was corrected recorded it a second time. A file that inserts a dose or
 * calls one of the two shared writers is listed here with the file that asks,
 * or with the reason its write answers no request.
 */
import { describe, expect, it } from "vitest";

import {
  readSourceText,
  requireFloor,
  walkSourceFiles,
} from "./helpers/source-files";

const WRITES =
  /\b(?:applyCanonicalSlotWrite|createAdHocIntake)\(|\bmedicationIntakeEvent\s*\.(?:create|createMany|createManyAndReturn|upsert)\(/;
const ASKS = /\b(?:findKeyedIntake|replacedKeys)\(/;

/** Writer to the file that asks for it. */
const ASKED_IN: Record<string, string> = {
  "app/api/ingest/medication/route.ts": "app/api/ingest/medication/route.ts",
  "lib/telegram-dose-writes.ts": "lib/telegram-dose-writes.ts",
  "lib/medications/intake-bulk/entry-write.ts":
    "lib/medications/intake-bulk/entry.ts",
  "lib/medications/record-intake/write.ts":
    "lib/medications/record-intake/record-intake.ts",
  "lib/medications/update-intake-status/take.ts":
    "lib/medications/update-intake-status/update-intake-status.ts",
  "lib/medications/intake-import-converge.ts":
    "lib/medications/intake-import-converge.ts",
  "lib/jobs/medication-intake-import.ts":
    "lib/medications/intake-import-converge.ts",
};

const ANSWERS_NO_REQUEST: Record<string, string> = {
  "lib/medications/scheduling/slot-upsert.ts": "the shared slot writer",
  "lib/medications/ad-hoc-intake.ts": "the shared insert",
  "lib/medications/update-intake-event.ts":
    "an edit of a row by its id; its answer is kept with the request",
  "lib/medications/scheduling/project-today-intakes.ts": "open placeholders",
  "lib/jobs/reminder/medication-reminder-check.ts": "open placeholders",
  "lib/jobs/intake-auto-take.ts": "the server's own take",
  "lib/export/medications-restore.ts": "rows of a backup, keys included",
};

const writers = walkSourceFiles("src", { floor: 3000 }).filter(
  (file) =>
    !file.startsWith("generated/") &&
    !/(?:^|\/)__tests__\//.test(file) &&
    WRITES.test(readSourceText(`src/${file}`)),
);

describe("a dose request is recognised by its key on every way", () => {
  it("lists every file that writes a dose", () => {
    requireFloor("files that write a dose", writers, 14);
    expect(writers.toSorted()).toEqual(
      [...Object.keys(ASKED_IN), ...Object.keys(ANSWERS_NO_REQUEST)].toSorted(),
    );
  });

  it.each(Object.entries(ASKED_IN))("%s is asked for in %s", (_, asks) => {
    expect(readSourceText(`src/${asks}`)).toMatch(ASKS);
  });
});
