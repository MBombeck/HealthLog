import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * The previous image cannot read a row that holds an enum value it does not
 * know: one such row can fail a whole list, or every request of an account.
 * The way back in `docs/ops/deploy.md` therefore names every value a release
 * adds. The list there is written by hand; this reads the migrations.
 */

/** The last migration of v1.50.3; move it on with the next release's notes. */
const LAST_RELEASED = "0586";
const NOTES = "### v1.51.0 notes";

const ROOT = process.cwd();

function addedValues(): string[] {
  const dir = join(ROOT, "prisma/migrations");
  return readdirSync(dir)
    .filter((name) => /^\d{4}_/.test(name) && name.slice(0, 4) > LAST_RELEASED)
    .flatMap((name) => {
      const sql = readFileSync(join(dir, name, "migration.sql"), "utf8")
        .split("\n")
        .filter((line) => !line.trimStart().startsWith("--"))
        .join("\n");
      return [
        ...sql.matchAll(
          /ADD\s+VALUE\s+(?:IF\s+NOT\s+EXISTS\s+)?'([A-Z0-9_]+)'/g,
        ),
      ].map((m) => m[1]!);
    });
}

describe("the way back names every enum value the release adds", () => {
  it("lists them in the notes of the release", () => {
    const values = addedValues();
    expect(values.length).toBeGreaterThan(15);
    const deploy = readFileSync(join(ROOT, "docs/ops/deploy.md"), "utf8");
    const from = deploy.indexOf(NOTES);
    expect(from).toBeGreaterThan(-1);
    const notes = deploy.slice(from, deploy.indexOf("\n### ", from + 1));
    const words = new Set(notes.match(/[A-Z][A-Z0-9_]+/g));
    expect(values.filter((value) => !words.has(value))).toEqual([]);
  });
});
