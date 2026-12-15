/**
 * A file import resolves the zone the person chose once, through
 * `importZone` (`src/lib/import/import-zone.ts`), and reads and writes in the
 * result. The Daylio import read a row's time in the chosen zone and filed
 * its day in the account's, so an entry near midnight landed on another day
 * than the check showed.
 *
 * Every read of a chosen zone (`query.timezone`, or a `timezone` field of an
 * import query) under the import code has to be the argument of `importZone`.
 * The matcher tolerates whitespace and line breaks and the guard asserts it
 * found the importers, so an empty match set fails.
 */
import { describe, expect, it } from "vitest";
import { globSync, readFileSync } from "node:fs";
import { join, sep } from "node:path";

const ROOT = process.cwd();

function importSources(): Array<{ file: string; text: string }> {
  return ["src/lib/import/**/*.ts", "src/app/api/import/**/*.ts"]
    .flatMap((pattern) => globSync(pattern, { cwd: ROOT }))
    .filter((file) => !file.includes(`${sep}__tests__${sep}`))
    .filter((file) => !file.endsWith(".test.ts"))
    .map((file) => ({
      file: file.split(sep).join("/"),
      text: readFileSync(join(ROOT, file), "utf8"),
    }));
}

describe("the import zone", () => {
  it("is resolved through importZone wherever a chosen zone is read", () => {
    const resolving = new Set<string>();
    const stray: string[] = [];
    for (const { file, text } of importSources()) {
      for (const m of text.matchAll(/\bquery\s*\.\s*timezone\b/g)) {
        const before = text.slice(Math.max(0, m.index - 40), m.index);
        if (/importZone\(\s*$/.test(before)) resolving.add(file);
        else stray.push(`${file}:${text.slice(0, m.index).split("\n").length}`);
      }
    }
    expect(stray).toEqual([]);
    expect([...resolving].sort()).toEqual([
      "src/lib/import/daylio-csv.ts",
      "src/lib/import/labs-csv.ts",
      "src/lib/import/medications-csv.ts",
    ]);
  });

  it("is the zone a Daylio entry is filed under", () => {
    const text = readFileSync(
      join(ROOT, "src/lib/import/daylio-csv.ts"),
      "utf8",
    );
    // The writer takes the import's zone, never the account's.
    expect(text).toMatch(/moodDateKey\(\s*row\.instant\s*,\s*zone\s*\)/);
    expect(text).toMatch(/\btz\s*:\s*zone\b/);
    expect(text).not.toMatch(/moodDateKey\([^)]*\btz\b/);
  });
});
