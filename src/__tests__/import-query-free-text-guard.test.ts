/**
 * An import's address carries how to read the file, never what the person
 * wrote. The Daylio import sent its mood names and its activity mapping
 * ("therapy" to a tag) as JSON in the query, where every reverse proxy and
 * CDN writes it to an access log; they travel in the form beside the file now.
 *
 * Every query an import route parses is listed here, and each of its
 * parameters is closed: an enum, a number (a column index) or the IANA zone,
 * which is checked against the zone list. A string parameter without a closed
 * set fails, and so does a new route that reads its query without a schema
 * listed here.
 */
import { describe, expect, it } from "vitest";
import { globSync, readFileSync } from "node:fs";
import { join, sep } from "node:path";
import { z } from "zod/v4";

import {
  csvImportQuerySchema,
  daylioCsvQuerySchema,
  labsCsvQuerySchema,
  medicationsCsvQuerySchema,
} from "@/lib/validations/record-import";

const ROOT = process.cwd();

const QUERIES = {
  csvImportQuerySchema,
  daylioCsvQuerySchema,
  labsCsvQuerySchema,
  medicationsCsvQuerySchema,
};

/** Parameters that are strings by nature but take only checked values. */
const CHECKED_STRINGS = new Set(["timezone"]);

/** The files that read an import's query, and the schema each one hands it. */
const QUERY_READERS = [
  "src/app/api/import/csv/route.ts",
  "src/lib/import/record-import-route.ts",
];

describe("import queries", () => {
  it("carry no free text", () => {
    const open: string[] = [];
    for (const [name, schema] of Object.entries(QUERIES)) {
      const json = z.toJSONSchema(schema, {
        io: "input",
        unrepresentable: "any",
      }) as { properties?: Record<string, Record<string, unknown>> };
      const props = Object.entries(json.properties ?? {});
      expect(props.length, name).toBeGreaterThan(0);
      for (const [key, prop] of props) {
        const closed =
          Array.isArray(prop.enum) ||
          prop.type === "number" ||
          prop.type === "integer" ||
          CHECKED_STRINGS.has(key);
        if (!closed) open.push(`${name}.${key}`);
      }
    }
    expect(open).toEqual([]);
  });

  it("are read only through the listed schemas", () => {
    const readers = ["src/app/api/import/**/*.ts", "src/lib/import/**/*.ts"]
      .flatMap((pattern) => globSync(pattern, { cwd: ROOT }))
      .filter((file) => !file.includes(`${sep}__tests__${sep}`))
      .filter((file) =>
        /\.searchParams\b(?!\s*\.\s*set\b)/.test(
          readFileSync(join(ROOT, file), "utf8"),
        ),
      )
      .map((file) => file.split(sep).join("/"))
      .sort();
    expect(readers).toEqual(QUERY_READERS);
    const routes = globSync("src/app/api/import/**/route.ts", { cwd: ROOT })
      .map((file) => readFileSync(join(ROOT, file), "utf8"))
      .join("\n");
    for (const name of Object.keys(QUERIES)) {
      expect(routes, name).toMatch(new RegExp(`\\b${name}\\b`));
    }
  });

  it("leave the Daylio maps to the form", () => {
    const card = readFileSync(
      join(ROOT, "src/components/settings/import-panel/daylio-import-card.tsx"),
      "utf8",
    );
    expect(card).not.toMatch(/params\s*\.\s*set\(\s*["'](moods|tags)["']/);
    expect(card).toMatch(/form\s*\.\s*set\(\s*["']moods["']/);
    expect(card).toMatch(/form\s*\.\s*set\(\s*["']tags["']/);
  });
});
