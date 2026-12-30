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

function renderWith(
  discovered: DiscoveredCorrelation[],
  pairsTested = discovered.length,
) {
  const pairs = pairsOf(discovered, ["MOOD"]);
  return renderToStaticMarkup(
    <I18nProvider initialLocale="en">
      <DiscoveredRelations pairs={pairs} pairsTested={pairsTested} />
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
        <DiscoveredRelations pairs={[]} pairsTested={0} />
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
    // The n/r/q detail reads inline as a muted caption, so the stat string is present in the
    // static markup.
    expect(html).toContain('data-slot="mood-explainer-detail"');
    expect(html).toContain("40 paired days");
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

  it("filters to mood pairs and reads the full-family caveat inline", () => {
    const html = renderWith(
      [
        pair({ behaviour: "TIME_IN_DAYLIGHT", outcome: "MOOD" }),
        pair({ behaviour: "ACTIVITY_STEPS", outcome: "WEIGHT" }), // non-mood
      ],
      12,
    );
    expect((html.match(/data-slot="discovered-pair"/g) ?? []).length).toBe(1);
    // The false-discovery footer reads inline as a muted caption,
    // so both the caption slot and its text are present in the static markup.
    expect(
      (html.match(/data-slot="mood-explainer-detail"/g) ?? []).length,
    ).toBeGreaterThanOrEqual(1);
    expect(html).toContain("day-to-day pairs tested");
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
