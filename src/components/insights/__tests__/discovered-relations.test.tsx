import { describe, it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

import { ENVIRONMENT_FIELDS } from "@/lib/environment/fields";
import { locales } from "@/lib/i18n/config";
import { I18nProvider } from "@/lib/i18n/context";
import { getServerTranslator } from "@/lib/i18n/server-translator";
import {
  DISCOVERY_BEHAVIOURS,
  DISCOVERY_OUTCOMES,
  EXTENDED_CHANNEL_KEYS,
  MOVEMENT_AWAY_CHANNEL_KEY,
  MOVEMENT_DISTANCE_CHANNEL_KEY,
} from "@/lib/insights/correlation-channels";
import {
  DiscoveredRelations,
  moodChannelName,
  pairsOf,
} from "../discovered-relations";
import type { DiscoveredCorrelation } from "@/lib/queries/use-correlation-discovery";

/**
 * The discovered-relations surface is a header-less pure renderer inside the
 * card that shows it, "What stands out" on the mood page. The card owns
 * the correlation-discovery fetch and passes in the mood pairs; this test
 * exercises the renderer directly with `pairsOf` doing the mood filtering
 * the card performs.
 */

function renderWith(discovered: DiscoveredCorrelation[], statistics = false) {
  const pairs = pairsOf(discovered, ["MOOD"]);
  return renderToStaticMarkup(
    <I18nProvider initialLocale="en">
      <DiscoveredRelations pairs={pairs} statistics={statistics} />
    </I18nProvider>,
  );
}

function pair(over: Partial<DiscoveredCorrelation>): DiscoveredCorrelation {
  return {
    behaviour: "TIME_IN_DAYLIGHT",
    outcome: "MOOD",
    n: 40,
    r: 0.5,
    pValue: 0.001,
    qValue: 0.02,
    interpretation: "",
    lagDays: 1,
    ...over,
  };
}

describe("<DiscoveredRelations>", () => {
  it("renders nothing with no pairs", () => {
    const html = renderToStaticMarkup(
      <I18nProvider initialLocale="en">
        <DiscoveredRelations pairs={[]} />
      </I18nProvider>,
    );
    expect(html).toBe("");
  });

  it("renders nothing when no discovered pair involves mood", () => {
    const html = renderWith([
      pair({ behaviour: "ACTIVITY_STEPS", outcome: "SLEEP_DURATION" }),
    ]);
    expect(html).toBe("");
  });

  it("phrases a behaviour → next-day mood pair (mood as outcome)", () => {
    const html = renderWith([
      pair({ behaviour: "TIME_IN_DAYLIGHT", outcome: "MOOD", r: 0.5 }),
    ]);
    expect(html).toContain('data-slot="discovered-relations"');
    expect(html).toContain('data-mood-role="outcome"');
    expect(html).toContain('data-direction="up"');
    // factor label resolves to the localized measurement name
    expect(html).toContain("Time in Daylight");
    expect(html).toContain("higher next-day mood");
  });

  it("says how many days a pair rests on, and the figures only where asked", () => {
    const plain = renderWith([pair({})]);
    expect(plain).toContain("40 days");
    expect(plain).not.toMatch(/paired|r = |q = /);
    const full = renderWith([pair({})], true);
    expect(full).toContain("40 paired days, r = 0.50, q = 0.020");
  });

  it("phrases a mood → next-day outcome pair", () => {
    const html = renderWith([
      pair({ behaviour: "MOOD", outcome: "SLEEP_DURATION", r: -0.4 }),
    ]);
    expect(html).toContain('data-mood-role="behaviour"');
    expect(html).toContain('data-direction="down"');
    expect(html).toContain("Sleep");
    expect(html).toContain("lower next-day");
  });

  it("names screen time, and keeps its own name for a channel the server names too", () => {
    const html = renderWith([
      pair({ behaviour: "SCREEN_TIME_EVENING" }),
      pair({ behaviour: "MOVEMENT_AWAY", behaviourLabel: "from the server" }),
      pair({
        behaviour: "NUTRIENT:trans_fat",
        behaviourLabel: "from the server",
      }),
      pair({ behaviour: "CUSTOM_METRIC:x", behaviourLabel: "Cold showers" }),
    ]);
    expect(html).toContain("Screen time after 21:00");
    expect(html).toContain("Time away from home");
    expect(html).toContain("Trans fat");
    expect(html).toContain("Cold showers");
    expect(html).not.toMatch(/SCREEN_TIME|from the server/);
  });

  it("filters to mood pairs", () => {
    const html = renderWith([
      pair({ behaviour: "TIME_IN_DAYLIGHT", outcome: "MOOD" }),
      pair({ behaviour: "ACTIVITY_STEPS", outcome: "WEIGHT" }),
    ]);
    expect(html.match(/data-slot="discovered-pair"/g)).toHaveLength(1);
  });
});

describe("moodChannelName", () => {
  const channels = [
    ...new Set<string>([
      ...DISCOVERY_BEHAVIOURS,
      ...DISCOVERY_OUTCOMES,
      ...EXTENDED_CHANNEL_KEYS,
      ...ENVIRONMENT_FIELDS.map((field) => field.key),
      MOVEMENT_AWAY_CHANNEL_KEY,
      MOVEMENT_DISTANCE_CHANNEL_KEY,
    ]),
  ].filter((key) => key !== "MOOD");

  it.each(locales)("names every channel in %s", (locale) => {
    const { t } = getServerTranslator(locale);
    expect(channels.length).toBeGreaterThan(20);
    for (const channel of channels) {
      const name = moodChannelName(channel, undefined, t);
      expect(name, channel).not.toMatch(/[A-Z]{2,}_[A-Z]|^[a-z]+\.[a-z]+/i);
    }
  });

  it("words a rated factor the server did not name", () => {
    const { t } = getServerTranslator("en");
    expect(moodChannelName("FACTOR:WORK_STRESS", undefined, t)).toBe(
      "Work stress",
    );
    expect(moodChannelName("FACTOR:x", "Work", t)).toBe("Work");
  });
});
