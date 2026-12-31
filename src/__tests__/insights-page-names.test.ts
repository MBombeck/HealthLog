/**
 * An Insights page has one name: the heading on the page reads what its tab,
 * the browser title, the arrangement and the search read
 * (`insightsPageTitleKey`), in every language.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import {
  INSIGHTS_EXTRA_PAGES,
  insightsPageTitleKey,
} from "@/components/insights/insights-page-title";
import { locales } from "@/lib/i18n/config";
import { SUB_PAGE_SLUGS } from "@/lib/insights/sub-page-metric";

import { readSource } from "./helpers/source-files";

const ROOT = join(__dirname, "../..");

/** The heading keys a page passes to the shell, or to the metric page. */
function headingKeys(slug: string): string[] {
  const folder = `src/app/insights/${slug}`;
  const source = ["page.tsx", "page-client.tsx"]
    .map((file) => `${folder}/${file}`)
    .filter((path) => existsSync(join(ROOT, path)))
    .map((path) => readSource(path, "export"))
    .join("\n");
  return [
    ...[
      ...source.matchAll(
        /<(?:SubPageShell|PageHeader)\s+title=\{t\("([\w.-]+)"\)\}/g,
      ),
    ].map((m) => m[1]),
    ...[...source.matchAll(/i18nPrefix="([\w.-]+)"/g)].map(
      (m) => `${m[1]}.title`,
    ),
  ];
}

function text(locale: string, key: string): unknown {
  const bundle: unknown = JSON.parse(
    readSource(`messages/${locale}.json`, `"${key.split(".").at(-1)}"`),
  );
  return key
    .split(".")
    .reduce<unknown>(
      (node, part) => (node as Record<string, unknown> | undefined)?.[part],
      bundle,
    );
}

const slugs = [...SUB_PAGE_SLUGS, ...INSIGHTS_EXTRA_PAGES.map((p) => p.slug)];

describe("an Insights page and its tab share one name", () => {
  it.each(slugs)("%s", (slug) => {
    const name = insightsPageTitleKey(`/insights/${slug}`);
    const headings = headingKeys(slug);
    expect(name).not.toBeNull();
    expect(headings, "no heading found on the page").not.toHaveLength(0);
    for (const heading of new Set(headings)) {
      for (const locale of locales) {
        expect(text(locale, heading), `${locale}: ${heading}`).toBe(
          text(locale, name ?? ""),
        );
      }
    }
  });
});
