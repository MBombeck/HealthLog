/**
 * No surface calls one metric by another metric's name.
 *
 * `measurements.type*` holds each metric's name (glossary guard, rule 9). The
 * metric pages, their tabs, the start page, the charts, the targets, the source
 * priority, the Coach and the reminder form carry label keys of their own, and in Italian and Korean the page of the fat-free mass was
 * headed with the name of the lean body mass: the reader was on the wrong
 * page by its title, and a connected assistant asked by that title resolved
 * the other metric. A surface may shorten a name; it may not borrow one.
 *
 * The same holds for the sentence that explains the metric on its page and for
 * the Withings plan list: both kept the old name when the title changed.
 */
import { describe, expect, it } from "vitest";

import { locales, type Locale } from "@/lib/i18n/config";
import { resolveKey } from "@/lib/i18n/resolve-key";
import { allMessages } from "@/lib/i18n/shared-resolve";
import { MEASUREMENT_TYPE_LABEL_KEYS } from "@/lib/measurements/type-label-keys";

const TYPES = Object.keys(MEASUREMENT_TYPE_LABEL_KEYS) as Array<
  keyof typeof MEASUREMENT_TYPE_LABEL_KEYS
>;

function camel(type: string): string {
  return type
    .toLowerCase()
    .replace(/_(\w)/g, (_, char: string) => char.toUpperCase());
}

/** The label keys other surfaces carry for a type, where they exist. */
function surfaceKeys(type: string): string[] {
  const slug = camel(type);
  const pascal = slug[0].toUpperCase() + slug.slice(1);
  return [
    `insights.${slug}.title`,
    `insights.${slug}.chartTitle`,
    `insights.nav${pascal}`,
    `insights.coach.metric.${type.toLowerCase()}`,
    `measurementReminders.types.${type}`,
    `settings.integrations.withings.plan.items.${slug}`,
    `dashboard.${slug}`,
    `dashboard.metric.title.${slug}`,
    `charts.${slug}`,
    // The pulse has one target, the band for the pulse at rest, and in every
    // language it says so.
    ...(type === "PULSE" ? [] : [`thresholds.metric${pascal}`]),
    `settings.sections.sources.metrics.${slug}`,
    `serverText.targetLabels.${slug}`,
  ];
}

/** A label as it reads in a list or at the start of a sentence. */
function bare(label: string): string {
  return label
    .toLowerCase()
    .replace(/^(?:l['’]|(?:la|le|les|el|il|lo|de|het|die|der|das|a|o) )/u, "");
}

/** What the metric is called in the lists and on its own page. */
function namesByType(locale: Locale): Map<string, Set<string>> {
  return new Map(
    TYPES.map((type) => [
      type,
      new Set(
        [MEASUREMENT_TYPE_LABEL_KEYS[type], `insights.${camel(type)}.title`]
          .map((key) => resolveKey(allMessages[locale], key))
          .filter((label) => label !== undefined)
          .map(bare),
      ),
    ]),
  );
}

describe("metric names on the surfaces", () => {
  it.each(locales)("%s borrows no other metric's name", (locale) => {
    const bundle = allMessages[locale];
    const names = namesByType(locale);
    let checked = 0;
    const borrowed: string[] = [];
    for (const type of TYPES) {
      for (const key of surfaceKeys(type)) {
        const label = resolveKey(bundle, key);
        if (label === undefined) continue;
        checked += 1;
        if (names.get(type)?.has(bare(label))) continue;
        const owner = TYPES.find((other) => names.get(other)?.has(bare(label)));
        if (owner) borrowed.push(`${key} = "${label}" is ${owner}`);
      }
    }
    expect(checked).toBeGreaterThan(100);
    expect(borrowed).toEqual([]);
  });

  it.each(locales)("%s explains no metric under another's name", (locale) => {
    const names = namesByType(locale);
    const all = [...names.values()].flatMap((own) => [...own]);
    /** The metric name the explanation opens with, the longest that fits. */
    const opener = new Map(
      TYPES.map((type) => {
        const body = bare(
          resolveKey(
            allMessages[locale],
            `insights.subPage.explainer.${camel(type)}Body`,
          ) ?? "",
        );
        const fits = all.filter((name) => body.startsWith(name));
        return [type, fits.sort((a, b) => b.length - a.length)[0]];
      }),
    );
    // A sentence may open with a neighbour it is measured against (the sleep)
    // or with the head of its own name (a temperature). It is a mix-up once the
    // neighbour's own explanation opens with one of its names: two pages then
    // define one thing.
    let named = 0;
    const mixedUp: string[] = [];
    for (const [type, name] of opener) {
      if (name === undefined) continue;
      if ([...(names.get(type) ?? [])].some((own) => own.startsWith(name))) {
        named += 1;
        continue;
      }
      const owner = TYPES.find(
        (other) =>
          names.get(other)?.has(name) &&
          names.get(other)?.has(opener.get(other) ?? ""),
      );
      if (owner) mixedUp.push(`${type} is explained as ${owner}`);
    }
    expect(named).toBeGreaterThan(5);
    expect(mixedUp).toEqual([]);
  });
});
