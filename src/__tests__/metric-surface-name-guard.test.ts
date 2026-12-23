/**
 * No surface calls one metric by another metric's name.
 *
 * `measurements.type*` holds each metric's name (glossary guard, rule 9). The
 * metric pages, their tabs, the Coach and the reminder form carry label keys
 * of their own, and in Italian and Korean the page of the fat-free mass was
 * headed with the name of the lean body mass: the reader was on the wrong
 * page by its title, and a connected assistant asked by that title resolved
 * the other metric. A surface may shorten a name; it may not borrow one.
 */
import { describe, expect, it } from "vitest";

import { locales } from "@/lib/i18n/config";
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
  ];
}

describe("metric names on the surfaces", () => {
  it.each(locales)("%s borrows no other metric's name", (locale) => {
    const bundle = allMessages[locale];
    const nameOf = new Map(
      TYPES.map((type) => [
        type,
        resolveKey(bundle, MEASUREMENT_TYPE_LABEL_KEYS[type]),
      ]),
    );
    let checked = 0;
    const borrowed: string[] = [];
    for (const type of TYPES) {
      for (const key of surfaceKeys(type)) {
        const label = resolveKey(bundle, key);
        if (label === undefined) continue;
        checked += 1;
        if (label === nameOf.get(type)) continue;
        const owner = TYPES.find(
          (other) => other !== type && nameOf.get(other) === label,
        );
        if (owner) borrowed.push(`${key} = "${label}" is ${owner}`);
      }
    }
    expect(checked).toBeGreaterThan(100);
    expect(borrowed).toEqual([]);
  });
});
