import { describe, expect, it } from "vitest";

/**
 * A lab unit a person reads goes through `labUnitDisplay` (or `labUnitLabel`
 * / `withLabUnit`, which call it), so `10^6/µL` reads `10⁶/µL`. The stored
 * string keeps the caret for the API, the backups and FHIR. Grep-shaped: it
 * reads the sources of the lab components and flags a unit placed in text or
 * a translation slot without the helper.
 */
import { readSourceFolder } from "./helpers/source-files";

const components = readSourceFolder("src/components", {
  floor: 200,
  extensions: [".tsx", ".ts"],
  include: (rel) => !rel.includes("__tests__"),
});
// The lab pages, and every other component that reads a lab result.
const labComponents = components.filter(
  ([rel, text]) =>
    rel.endsWith(".tsx") &&
    (rel.startsWith("labs/") || /\bLabResult\w*\b/.test(text)),
);

/** A raw unit as a JSX child: `>{unit}`, `{row.unit}` on its own. */
const BARE_CHILD = /(?:>|^\s*)\{\s*[\w.?]*[uU]nit\s*\}/;
/** A raw unit in a translation slot: `unit: row.unit,` / `targetUnit: x.unit`. */
const RAW_SLOT =
  /\b(?:unit|targetUnit|sourceUnit)\s*:\s*(?![\w]*[lL]abUnit|[\w]*Display|withLabUnit)[\w.?]*[uU]nit\b\s*[,}]/;

/**
 * A raw unit in a template string: `${value} ${row.unit}`. A bare `${unit}`
 * is a prop, which the caller hands over already displayed.
 */
const RAW_TEMPLATE = /\$\{\s*\w+\??\.[\w.?]*[uU]nit\s*\}/;

function offences(files: ReadonlyArray<readonly [string, string]>): string[] {
  return files.flatMap(([rel, text]) =>
    text
      .split("\n")
      .map((line, i) =>
        BARE_CHILD.test(line) || RAW_SLOT.test(line) || RAW_TEMPLATE.test(line)
          ? `${rel}:${i + 1}  ${line.trim()}`
          : "",
      )
      .filter(Boolean),
  );
}

describe("lab unit display guard", () => {
  it("scans the lab components and the pages that list lab results", () => {
    expect(labComponents.length).toBeGreaterThan(10);
    expect(labComponents.map(([rel]) => rel)).toContain(
      "health-cards/health-card-page.tsx",
    );
  });

  it("renders no lab unit in a component without the helper", () => {
    expect(offences(labComponents)).toEqual([]);
  });

  it("keeps the bare text helper out of every component", () => {
    expect(
      components
        .filter(([, text]) => /labUnitText\b/.test(text))
        .map(([r]) => r),
    ).toEqual([]);
  });

  it("matches what it is meant to flag", () => {
    expect(BARE_CHILD.test("  <span>{reading.unit}</span>")).toBe(true);
    expect(RAW_SLOT.test("  unit: source.unit,")).toBe(true);
    expect(RAW_SLOT.test("  unit: labUnitDisplay(source.unit),")).toBe(false);
    expect(RAW_TEMPLATE.test("`${labNumber(r.value)} ${r.unit}`")).toBe(true);
  });
});
