/**
 * Every write that deletes a reminder outright locks the visits that name it
 * first (`src/lib/encounters/visit-lock.ts`): the foreign key updates those
 * visits after the reminder is held, and an edit of a visit holds the two the
 * other way round. Before the rule the two waited for each other and one
 * person got a 500.
 *
 * Its limit: it finds the Prisma delegate and the purge register, not a raw
 * `DELETE FROM "measurement_reminders"` elsewhere, which is matched by name.
 * What happens at the database is in `tests/integration/encounter-questions.test.ts`.
 */
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  readSourceText,
  stripComments,
  walkSourceFiles,
} from "./helpers/source-files";

const SRC = join(process.cwd(), "src");
const DELETES =
  /measurementReminder\s*\.\s*delete(Many)?\(|DELETE FROM "measurement_reminders"/;

/** Every file that deletes one, and the file that takes the visits first. */
const LOCKED_BY: Record<string, string> = {
  "app/api/measurement-reminders/[id]/route.ts":
    "app/api/measurement-reminders/[id]/route.ts",
  // Part of a restore, whose transaction opens with `lockAccountReadings`.
  "lib/export/reminders-backup.ts": "lib/export/restore-lock.ts",
};

/** Deletes that reach the table without naming it. */
const INDIRECT = [
  "lib/jobs/soft-delete-retention.ts",
  "lib/account-deletion/lifecycle.ts",
];

const code = (file: string) => stripComments(readSourceText(join(SRC, file)));

describe("deleting a reminder", () => {
  it("happens only in the files named here", () => {
    const found = walkSourceFiles(SRC, { floor: 3000 }).filter(
      (file) =>
        !file.startsWith("generated/") &&
        !file.includes("__tests__") &&
        DELETES.test(code(file)),
    );
    expect(found.length).toBeGreaterThanOrEqual(2);
    expect(found.sort()).toEqual(Object.keys(LOCKED_BY).sort());
  });

  it.each([...new Set([...Object.values(LOCKED_BY), ...INDIRECT])])(
    "%s takes the visits first",
    (file) => {
      expect(code(file)).toMatch(
        /\b(lockVisitsOfReminders|lockAccountVisits)\(tx,/,
      );
    },
  );
});
