/**
 * A switch or a figure is called what the page behind it is called, in every
 * language: whoever switches a module on looks for the page under that name.
 * Names that belong to a concept are held by `glossary.json`; these two are
 * the page titles themselves.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { locales } from "@/lib/i18n/config";

const SAME_NAME: ReadonlyArray<[label: string, page: string]> = [
  ["modules.environment.label", "settings.sections.environment.title"],
  ["modules.nutrients.label", "insights.navNutrients"],
  [
    "insights.workouts.detail.statsTrainingLoad",
    "insights.workouts.load.title",
  ],
];

function text(bundle: unknown, key: string): unknown {
  return key
    .split(".")
    .reduce<unknown>(
      (node, part) => (node as Record<string, unknown> | undefined)?.[part],
      bundle,
    );
}

describe.each(locales)("%s", (locale) => {
  const bundle: unknown = JSON.parse(
    readFileSync(join(process.cwd(), "messages", `${locale}.json`), "utf8"),
  );
  it.each(SAME_NAME)("%s is called like %s", (label, page) => {
    expect(text(bundle, page)).toBeTypeOf("string");
    expect(text(bundle, label)).toBe(text(bundle, page));
  });
});
