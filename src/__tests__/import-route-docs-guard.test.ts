/**
 * Every import route is named in the import docs.
 *
 * `docs/integrations/data-import.md` lists the ways data comes in and links
 * the pages that document the larger ones. An importer added without a line
 * there (the Daylio import shipped that way) is a route nobody can find. This
 * guard walks `src/app/api/import/` and asserts that each importer's path,
 * `/api/import/<name>`, appears in `data-import.md` or one of the pages under
 * `docs/integrations/`. Status and fetch sub-routes belong to their importer
 * and are not walked.
 *
 * Watched red: with the Daylio line removed from `data-import.md`, the
 * `daylio-csv` case fails.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = join(__dirname, "..", "..");
const IMPORT_DIR = join(ROOT, "src", "app", "api", "import");
const DOCS_DIR = join(ROOT, "docs", "integrations");

const importers = readdirSync(IMPORT_DIR, { withFileTypes: true })
  .filter((e) => e.isDirectory())
  .map((e) => e.name)
  .filter((name) => existsSync(join(IMPORT_DIR, name, "route.ts")))
  .sort();

const docs = readdirSync(DOCS_DIR)
  .filter((f) => f.endsWith(".md"))
  .map((f) => readFileSync(join(DOCS_DIR, f), "utf8"))
  .join("\n");

describe("import routes are documented", () => {
  it("finds the importers", () => {
    expect(importers.length).toBeGreaterThan(5);
    expect(existsSync(join(IMPORT_DIR, "route.ts"))).toBe(true);
  });

  it("names the JSON import", () => {
    expect(docs).toMatch(/`POST \/api\/import`/);
  });

  it.each(importers)("names /api/import/%s", (name) => {
    const path = new RegExp(`/api/import/${name}(?![\\w-])`);
    expect(docs).toMatch(path);
  });
});
