import { describe, it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

import { I18nProvider } from "@/lib/i18n/context";
import {
  DiscoveredRelations,
  RELATIONS_ON_A_CARD,
} from "../discovered-relations";
import {
  pairsOf,
  type DiscoveredCorrelation,
} from "@/lib/queries/use-correlation-discovery";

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
    finding: "After days with more light, mood tended to be higher.",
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

  it("shows the server's finding for a pair with mood, in both directions", () => {
    const html = renderWith([
      pair({}),
      pair({ behaviour: "MOOD", outcome: "WEIGHT", finding: "Server words." }),
    ]);
    expect(html).toContain("After days with more light, mood tended to be");
    expect(html).toContain("Server words.");
  });

  it("says the caution once, however many findings it lists", () => {
    const many = ["WEIGHT", "SLEEP_DURATION", "HRV_RMSSD"].map((outcome) =>
      pair({ behaviour: "MOOD", outcome }),
    );
    expect(renderWith(many).match(/A pattern, not a cause\./g)).toHaveLength(1);
  });

  it("names the finding on every dismiss button", () => {
    const html = renderWith([pair({ patternId: "p1" })]);
    expect(html).toContain(
      'aria-label="Dismiss: After days with more light, mood tended to be higher."',
    );
  });

  it("says how many days a pair rests on, and the figures only where asked", () => {
    const plain = renderWith([pair({})]);
    expect(plain).toContain("40 days");
    expect(plain).not.toMatch(/paired|r = |q = /);
    const full = renderWith([pair({})], true);
    expect(full).toContain("40 paired days, r = 0.50, q = 0.020");
  });

  it("never prints a q-value of zero", () => {
    expect(renderWith([pair({ qValue: 0 })], true)).toContain("q &lt; 0.001");
    expect(renderWith([pair({ qValue: 0.001 })], true)).toContain("q = 0.001");
  });

  it("lists at most three on a card, and gives a dismissed one's place away", () => {
    const pairs = [
      "WEIGHT",
      "SLEEP_DURATION",
      "HRV_RMSSD",
      "BLOOD_GLUCOSE",
    ].map((outcome, i) =>
      pair({
        behaviour: "MOOD",
        outcome,
        finding: `Finding ${i}.`,
        patternId: `p${i}`,
        dismissed: i === 0,
      }),
    );
    const html = renderToStaticMarkup(
      <I18nProvider initialLocale="en">
        <DiscoveredRelations pairs={pairs} limit={RELATIONS_ON_A_CARD} />
      </I18nProvider>,
    );
    expect(html.match(/<li/g)).toHaveLength(3);
    expect(html).not.toContain("Finding 0.");
    expect(html).toContain("Finding 3.");
    // The page that lists them all still offers to show it again.
    expect(renderWith(pairs)).toContain('aria-label="Show again: Finding 0."');
  });

  it("filters to mood pairs", () => {
    const html = renderWith([
      pair({ behaviour: "TIME_IN_DAYLIGHT", outcome: "MOOD" }),
      pair({ behaviour: "ACTIVITY_STEPS", outcome: "WEIGHT" }),
    ]);
    expect(html.match(/data-slot="discovered-pair"/g)).toHaveLength(1);
  });
});
