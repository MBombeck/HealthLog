/**
 * Structural guards for the answers the MCP surface gives about the record.
 *
 *  1. A writer that files a mood under a day takes the zone as given or
 *     resolves the account's. An optional zone with a fallback let the one
 *     caller that left it out store every entry under the fallback's day.
 *  2. No MCP file cuts a day out of an ISO text. The UTC-day lint rule sees
 *     `toISOString().slice(0, 10)` and not a slice of a finished string, which
 *     is how a linked visit came to be dated by its UTC day.
 *  3. Every MCP read that selects a medication's name says whether it is being
 *     taken (`medication-status.ts`), or filters to the active ones.
 *
 * The limit: the matchers read source text. A zone defaulted under another
 * spelling, or a day built by hand from date parts, is not seen here. The
 * third rule is held per file, so a further read in a file that already
 * resolves a status (`resources.ts`) is not seen either.
 */
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import {
  readSourceText,
  scanSourceMatches,
  stripComments,
} from "./helpers/source-files";

const SRC = join(__dirname, "..");
const files = (pattern: RegExp, include: (rel: string) => boolean) => [
  ...new Set(
    scanSourceMatches(SRC, pattern, {
      fileFloor: 1,
      matchFloor: 1,
      stripComments: true,
      include: (rel) => !rel.includes("__tests__") && include(rel),
    }).map((m) => m.file),
  ),
];
const source = (file: string) =>
  stripComments(readSourceText(join(SRC, file)), file);

describe("MCP answers match the record", () => {
  it("no mood writer falls back to a zone its caller left out", () => {
    const writers = files(/\bmoodDateKey\s*\(/g, (rel) =>
      rel.startsWith("lib/"),
    ).filter((file) =>
      /\bmoodEntry\s*\.\s*(?:create|upsert)/.test(source(file)),
    );
    expect(writers).toEqual(
      expect.arrayContaining([
        "lib/mcp/writes.ts",
        "lib/mood/create-from-telegram.ts",
      ]),
    );
    const defaulted = writers.filter((file) =>
      /\b(?:input|args|options)\s*\.\s*(?:tz|timezone|timeZone)\s*(?:\?\?|\|\|)/.test(
        source(file),
      ),
    );
    expect(defaulted).toEqual([]);
  });

  it("no MCP file cuts a day out of an ISO text", () => {
    const all = files(/\bimport\b/g, (rel) => rel.startsWith("lib/mcp/"));
    expect(all.length).toBeGreaterThan(40);
    const cut = all.filter((file) =>
      /\.\s*(?:slice|substring)\s*\(\s*0\s*,\s*10\s*\)/.test(source(file)),
    );
    expect(cut).toEqual([]);
  });

  it("every MCP file that reads medications by name resolves their status", () => {
    const readers = files(
      /\bprisma\s*\.\s*medication\s*\.\s*find(?:Many|First)\s*\(/g,
      (rel) => rel.startsWith("lib/mcp/"),
    );
    expect(readers.length).toBeGreaterThanOrEqual(4);
    const silent = readers.filter(
      (file) =>
        !/\b(?:medicationStatusAt|isMedicationActiveAt)\s*\(/.test(
          source(file),
        ),
    );
    expect(silent).toEqual([]);
  });
});
