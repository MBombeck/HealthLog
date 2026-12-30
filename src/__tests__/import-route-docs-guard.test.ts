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
 *
 * The type table is held to the code too: the CSV import takes the unit only
 * as it is spelled in `unit-map.ts`, and the table once told readers to write
 * `count` for steps and left out a third of the types.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  measurementTypeEnum,
  ROUTE_OWNED_MEASUREMENT_TYPES,
} from "@/lib/validations/measurement";
import { getUnitForType } from "@/lib/measurements/unit-map";
import {
  readSource,
  readSourceFolder,
  walkSourceFiles,
} from "./helpers/source-files";

const IMPORT_DIR = join(process.cwd(), "src", "app", "api", "import");

const importers = walkSourceFiles(IMPORT_DIR, { floor: 10 })
  .map((rel) => /^([^/]+)\/route\.ts$/.exec(rel)?.[1])
  .filter((name): name is string => name !== undefined)
  .sort();

const docs = readSourceFolder("docs/integrations", {
  floor: 10,
  extensions: [".md"],
})
  .map(([, text]) => text)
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

describe("the measurement type table", () => {
  it("lists every type an import takes, with the unit to write", () => {
    const page = readSource("docs/integrations/data-import.md", [
      "### `MeasurementType` values",
      "### Worked example",
    ]);
    const start = page.indexOf("### `MeasurementType` values");
    const table = page.slice(start, page.indexOf("### Worked example", start));
    const listed = [...table.matchAll(/^\| `([A-Z0-9_]+)` +\| `([^`]+)`/gm)]
      .map(([, type, unit]) => `${type} ${unit}`)
      .sort();
    const taken = measurementTypeEnum.options
      .filter((type) => !ROUTE_OWNED_MEASUREMENT_TYPES.has(type))
      .map((type) => `${type} ${getUnitForType(type)}`)
      .sort();
    expect(listed).toEqual(taken);
  });
});
