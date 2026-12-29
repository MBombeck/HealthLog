/**
 * What a phone writes to an account's readings takes the account's
 * measurement lock first (`underMeasurementLock`, `restore-lock.ts`), so a
 * restore or a wipe never deadlocks with it.
 *
 * `readings-delete-against-ingest.test.ts` proves the lock for each statement
 * that exists. This guard catches the next one: in the files that write a
 * phone's readings outside the reconciler, no statement goes to
 * `measurement` on the bare client; each runs on the transaction the lock
 * hands out.
 */
import { describe, expect, it } from "vitest";

import { readSourceText, stripComments } from "./helpers/source-files";

const PHONE_WRITERS = [
  "src/lib/import/health-connect/sink.ts",
  "src/lib/import/health-connect/value-updates.ts",
  "src/lib/health-connect/batch-deletes.ts",
  "src/lib/health-connect/batch-water.ts",
  "src/lib/screen-time/write.ts",
  "src/app/api/measurements/by-external-ids/route.ts",
  "src/lib/garmin/intraday.ts",
  "src/lib/measurements/batch-ingest/complete-duplicates.ts",
  "src/lib/measurements/relayed-copies.ts",
] as const;

const BARE_WRITE =
  /\b(?:prisma|db)\s*\.\s*measurement\s*\.\s*(?:create|update|upsert|delete)\w*\s*\(|\bprisma\s*\.\s*\$executeRaw|insertNewMeasurementRows\(\s*(?:this\.)?prisma\b/g;

describe("a phone's readings are written under the account's lock", () => {
  it.each(PHONE_WRITERS)("%s", (path) => {
    const code = stripComments(readSourceText(path), path);
    expect(code).toMatch(/\bunderMeasurementLock\(/);
    expect(code.match(BARE_WRITE) ?? []).toEqual([]);
  });

  it("the matcher sees a write on the bare client", () => {
    const planted = `await this.prisma.measurement.updateMany({ where });
      await prisma
        .measurement.create({ data });
      await insertNewMeasurementRows(this.prisma, rows);
      await tx.measurement.updateMany({ where });`;
    expect(planted.match(BARE_WRITE)).toHaveLength(3);
  });
});
