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
import { NUTRIENT_CODES } from "@/lib/nutrients/catalog";
import { shiftDateKey } from "@/lib/tz/format";

import {
  DISCOVERY_BEHAVIOURS,
  DISCOVERY_OUTCOMES,
  EXTENDED_CHANNEL_KEYS,
  MOVEMENT_AWAY_CHANNEL_KEY,
  MOVEMENT_DISTANCE_CHANNEL_KEY,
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
  insights: { correlation: { channel: Record<string, string> } };
  nutrients: { names: Record<string, string> };
}
/** The file itself: the translator would answer a gap in English. */
const bundle = (locale: string) =>
  JSON.parse(
    readFileSync(join(process.cwd(), "messages", `${locale}.json`), "utf8"),
  ) as Bundle;

describe("correlation channel names", () => {
  it.each([...locales])("names every channel in %s", (locale) => {
    const { insights, nutrients } = bundle(locale);
    expect(CHANNELS.length).toBeGreaterThan(35);
    expect(CHANNELS.filter((k) => !insights.correlation.channel[k])).toEqual(
      [],
    );
    expect(NUTRIENT_CODES.filter((c) => !nutrients.names[c])).toEqual([]);
  });

  it.each(["SCREEN_TIME", "SCREEN_TIME_EVENING", "MOVEMENT_AWAY"])(
    "publishes the translated name of %s with the pair",
    (key) => {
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
      const name = bundle("de").insights.correlation.channel[key];
      expect(pair?.behaviourLabel).toBe(name);
      expect(pair?.interpretation).toContain(name);
      expect(pair?.outcomeLabel).toBeUndefined();
    },
  );
});
