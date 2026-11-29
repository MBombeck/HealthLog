/**
 * The brand mark is ink (1.50): the in-app `Logo`, the favicon and the web
 * app manifest carry no purple. The two hex values are the dark and light
 * purple the mark had before; a copy of the mark that brings either back
 * would put the old colour on one surface while the others are ink.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

const ROOT = join(__dirname, "..", "..");
const FILES = [
  "src/components/ui/logo.tsx",
  "public/favicon.svg",
  "public/manifest.json",
  "public/logo-readme.svg",
  "public/logo-readme-dark.svg",
];
const PURPLE = /#(?:bd93f9|644ac9)\b/i;

describe("brand mark is monochrome", () => {
  it.each(FILES)("%s holds no purple hex", (file) => {
    const text = readFileSync(join(ROOT, file), "utf8");
    expect(text.length).toBeGreaterThan(0);
    expect(text).not.toMatch(PURPLE);
  });

  it("the Logo draws in the ink token", () => {
    const text = readFileSync(join(ROOT, "src/components/ui/logo.tsx"), "utf8");
    expect(text.match(/var\(--primary\)/g)?.length).toBe(3);
    expect(text).not.toMatch(/var\(--brand\)/);
  });

  it("the favicon switches its ink with the colour scheme", () => {
    const text = readFileSync(join(ROOT, "public/favicon.svg"), "utf8");
    expect(text).toMatch(/#42403C/i);
    expect(text).toMatch(/@media \(prefers-color-scheme: dark\)[^}]*#EBEBF5/i);
  });
});
