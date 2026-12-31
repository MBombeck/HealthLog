/**
 * Every channel the correlation scan can put into a sentence has a name in
 * every language. A missing key falls back to English in all of them, and
 * only a reader of that language sees it.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { ENVIRONMENT_FIELDS } from "@/lib/environment/fields";
import { locales } from "@/lib/i18n/config";
import { getServerTranslator } from "@/lib/i18n/server-translator";
import { NEWER_NUTRIENT_CODES, NUTRIENT_CODES } from "@/lib/nutrients/catalog";
import { shiftDateKey } from "@/lib/tz/format";

import {
  DISCOVERY_BEHAVIOURS,
  DISCOVERY_OUTCOMES,
  EXTENDED_CHANNEL_KEYS,
  MOVEMENT_AWAY_CHANNEL_KEY,
  MOVEMENT_DISTANCE_CHANNEL_KEY,
  publishedChannelName,
} from "../correlation-channels";
import {
  discoverCorrelations,
  type NamedSeries,
} from "../correlation-discovery";

const CHANNELS = [
  ...new Set<string>([
    ...DISCOVERY_BEHAVIOURS,
    ...DISCOVERY_OUTCOMES,
    ...EXTENDED_CHANNEL_KEYS,
    ...ENVIRONMENT_FIELDS.map((field) => field.key),
    MOVEMENT_AWAY_CHANNEL_KEY,
    MOVEMENT_DISTANCE_CHANNEL_KEY,
  ]),
];

interface Bundle {
  insights: {
    correlation: { channel: Record<string, string>; channelNutrient: string };
  };
  nutrients: { names: Record<string, string> };
}
/** The file itself: the translator would answer a gap in English. */
const bundle = (locale: string) =>
  JSON.parse(
    readFileSync(join(process.cwd(), "messages", `${locale}.json`), "utf8"),
  ) as Bundle;

/** The name a pair should carry, read from the file, case aside. */
function publishedIn(locale: string, key: string): string {
  const { insights, nutrients } = bundle(locale);
  const code = key.replace("NUTRIENT:", "");
  return code === key
    ? insights.correlation.channel[key]
    : insights.correlation.channelNutrient.replace(
        "{nutrient}",
        nutrients.names[code],
      );
}

describe("correlation channel names", () => {
  it.each([...locales])("names every channel in %s", (locale) => {
    const { insights, nutrients } = bundle(locale);
    expect(CHANNELS.length).toBeGreaterThan(35);
    expect(CHANNELS.filter((k) => !insights.correlation.channel[k])).toEqual(
      [],
    );
    expect(NUTRIENT_CODES.filter((c) => !nutrients.names[c])).toEqual([]);
  });

  it.each([...locales])(
    "publishes the nutrients apps cannot name in %s, and no other",
    (locale) => {
      const { t } = getServerTranslator(locale);
      for (const code of NUTRIENT_CODES) {
        const key = `NUTRIENT:${code}`;
        const newer = (NEWER_NUTRIENT_CODES as readonly string[]).includes(
          code,
        );
        // Running text drops a label's capital (`correlation-sentences.test.ts`
        // has the words), so the names are compared without their case.
        expect(publishedChannelName(key, t, locale)?.toLowerCase(), key).toBe(
          newer ? publishedIn(locale, key).toLowerCase() : undefined,
        );
      }
    },
  );

  it.each([
    "SCREEN_TIME",
    "SCREEN_TIME_EVENING",
    "MOVEMENT_AWAY",
    "MOVEMENT_DISTANCE",
    ...NEWER_NUTRIENT_CODES.map((code) => `NUTRIENT:${code}`),
  ])("publishes the translated name of %s with the pair", (key) => {
    const noise = (i: number) => Math.sin(i * 12.9898) * 43758.5453;
    const value = (i: number) => noise(i) - Math.floor(noise(i));
    const day = (i: number) => shiftDateKey("2026-01-01", i);
    const days = Array.from({ length: 90 }, (_, i) => i);
    const series: NamedSeries[] = [
      {
        key,
        role: "behaviour",
        points: days.map((i) => ({ day: day(i), value: value(i) })),
      },
      {
        key: "SLEEP_DURATION",
        role: "outcome",
        points: days.map((i) => ({ day: day(i + 1), value: -value(i) })),
      },
    ];
    const [pair] = discoverCorrelations(series, { locale: "de" }).discovered;
    const name = publishedIn("de", key).toLowerCase();
    expect(pair?.behaviourLabel?.toLowerCase()).toBe(name);
    expect(pair?.interpretation).toContain(pair?.behaviourLabel);
    expect(pair?.interpretation).toBe(
      `${pair?.finding} Ein Muster, keine Ursache.`,
    );
    expect(pair?.outcomeLabel).toBeUndefined();
  });
});
