/**
 * Every sentence the correlation scan can say, built with every name it can
 * put into one, in every language.
 *
 * The names stand in one grammatical frame per language, so one template that
 * asks for another case or number breaks dozens of sentences at once and no
 * English reader sees it. What a machine can tell is asserted here; the rest
 * is for reading: `CORRELATION_SENTENCES_OUT=<file>` writes the list, every
 * name once in each place it can stand.
 */
import { writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { ENVIRONMENT_FIELDS } from "@/lib/environment/fields";
import { locales, type Locale } from "@/lib/i18n/config";
import { getServerTranslator } from "@/lib/i18n/server-translator";
import { NUTRIENT_CODES } from "@/lib/nutrients/catalog";

import {
  DISCOVERY_BEHAVIOURS,
  DISCOVERY_OUTCOMES,
  EXTENDED_CHANNEL_KEYS,
  EXTENDED_OUTCOME_TYPES,
  INDOOR_CLIMATE_TYPES,
  MOVEMENT_AWAY_CHANNEL_KEY,
  MOVEMENT_DISTANCE_CHANNEL_KEY,
} from "../correlation-channels";
import { LAB_OUTCOME_TARGETS } from "../correlation-discovery";
import {
  channelInSentence,
  labSentence,
  pairSentences,
} from "../correlation-sentences";

interface Channel {
  key: string;
  label?: string;
}
const channels = (keys: readonly string[]): Channel[] =>
  [...new Set(keys)].map((key) => ({ key }));

const OWN: Channel[] = [
  { key: "CUSTOM_METRIC:a", label: "Kaffee" },
  { key: "SYMPTOM:b", label: "Migräne" },
];
const RATED: Channel[] = channels(["FACTOR:factor_work", "FACTOR:own_thing"]);
const CLIMATE = channels(INDOOR_CLIMATE_TYPES);
const EXPOSURE = channels(ENVIRONMENT_FIELDS.map((field) => field.key));
const FIXED = channels([
  ...DISCOVERY_BEHAVIOURS,
  ...DISCOVERY_OUTCOMES,
  ...EXTENDED_CHANNEL_KEYS.filter(
    (key) => !(INDOOR_CLIMATE_TYPES as readonly string[]).includes(key),
  ),
  MOVEMENT_AWAY_CHANNEL_KEY,
  MOVEMENT_DISTANCE_CHANNEL_KEY,
]);
const NUTRIENTS = channels(NUTRIENT_CODES.map((code) => `NUTRIENT:${code}`));

const KINDS = [
  { lagDays: 1, behaviours: [...FIXED, ...NUTRIENTS, ...RATED, ...OWN] },
  { lagDays: 0, behaviours: EXPOSURE },
  { lagDays: 0, behaviours: CLIMATE, phrasing: "overnight" as const },
];
const OUTCOMES = [
  ...channels([...DISCOVERY_OUTCOMES, ...EXTENDED_OUTCOME_TYPES]),
  ...RATED,
  ...OWN,
];
const TIERS = ["high", "moderate", "faint"] as const;

function sentences(
  locale: Locale,
  kind: (typeof KINDS)[number],
  behaviour: Channel,
  outcome: Channel,
  tier: (typeof TIERS)[number],
  r: number,
) {
  const { t } = getServerTranslator(locale);
  return pairSentences(
    {
      behaviour: behaviour.key,
      behaviourLabel: behaviour.label,
      outcome: outcome.key,
      outcomeLabel: outcome.label,
      r,
      tier,
      lagDays: kind.lagDays,
      phrasing: kind.phrasing,
    },
    t,
    locale,
  );
}

/** What no finished sentence contains, whatever the language. */
const BROKEN =
  /[{}]|undefined|insights\.|nutrients\.|[A-Z]{2,}_[A-Z]|NUTRIENT:|FACTOR:|CUSTOM_METRIC|SYMPTOM:| {2}|„„|««|수치 수치/;

describe.each([...locales])("the sentences in %s", (locale) => {
  const { t } = getServerTranslator(locale);
  const caution = t("insights.correlation.caution");

  it("are whole in every combination of names, tier and direction", () => {
    const broken: string[] = [];
    let built = 0;
    for (const kind of KINDS)
      for (const behaviour of kind.behaviours)
        for (const outcome of OUTCOMES)
          for (const tier of TIERS)
            for (const r of [0.5, -0.5]) {
              const { finding, interpretation } = sentences(
                locale,
                kind,
                behaviour,
                outcome,
                tier,
                r,
              );
              built += 1;
              if (
                BROKEN.test(interpretation) ||
                !/[.。]$/.test(finding) ||
                finding.includes(caution) ||
                !interpretation.startsWith(finding) ||
                interpretation.split(caution).length !== 2
              )
                broken.push(interpretation);
            }
    expect(built).toBeGreaterThan(7_000);
    expect(broken.slice(0, 5)).toEqual([]);
  });

  it("word each kind, tier and direction differently", () => {
    for (const kind of KINDS) {
      const [behaviour] = kind.behaviours;
      const all = TIERS.flatMap((tier) =>
        [0.5, -0.5].map(
          (r) =>
            sentences(locale, kind, behaviour, OUTCOMES[0], tier, r).finding,
        ),
      );
      expect(new Set(all).size).toBe(6);
    }
  });

  it("set a name the person gave in quotation marks", () => {
    for (const own of [...OWN, ...RATED]) {
      const { finding } = sentences(
        locale,
        KINDS[0],
        own,
        OUTCOMES[0],
        "high",
        1,
      );
      const name =
        own.label ??
        channelInSentence(own.key, undefined, t, locale).replace(
          /^.*?[„“”‘’«»](.*?)[„“”‘’«»].*$/,
          "$1",
        );
      const at = finding.indexOf(name.replace(/, .*$/, ""));
      expect(finding.slice(Math.max(0, at - 2), at), finding).toMatch(/[„“‘«]/);
    }
  });

  it("carry a lab value's own name and an outcome of the catalogue", () => {
    for (const outcome of LAB_OUTCOME_TARGETS)
      for (const tier of TIERS)
        for (const r of [0.5, -0.5]) {
          const text = labSentence(
            { lab: "LAB:Ferritin", outcome, r, tier },
            t,
            locale,
          );
          expect(text).toContain("Ferritin");
          expect(text).not.toMatch(BROKEN);
        }
  });
});

const out = process.env.CORRELATION_SENTENCES_OUT;
it.runIf(out)("writes them down to be read", () => {
  const lines: string[] = [];
  for (const locale of locales) {
    const { t } = getServerTranslator(locale);
    const say = (
      ...args: Parameters<typeof sentences> extends [Locale, ...infer Rest]
        ? Rest
        : never
    ) => lines.push(`- ${sentences(locale, ...args).finding}`);
    lines.push("", `===== ${locale} =====`, t("insights.correlation.caution"));
    lines.push("", "Kinds, tiers, directions");
    for (const kind of KINDS)
      for (const tier of TIERS)
        for (const r of [0.5, -0.5])
          say(kind, kind.behaviours[0], OUTCOMES[0], tier, r);
    lines.push("", "Every name in the first place");
    for (const kind of KINDS)
      for (const behaviour of kind.behaviours)
        say(kind, behaviour, OUTCOMES[0], "high", 0.5);
    lines.push("", "Every name in the second place, every tier");
    for (const outcome of OUTCOMES)
      for (const tier of TIERS) say(KINDS[0], FIXED[0], outcome, tier, -0.5);
    lines.push("", "Lab values");
    for (const outcome of LAB_OUTCOME_TARGETS)
      for (const tier of ["high", "faint"] as const)
        lines.push(
          `- ${labSentence({ lab: "LAB:Ferritin", outcome, r: 0.5, tier }, t, locale)}`,
        );
  }
  writeFileSync(out as string, `${lines.join("\n").trim()}\n`);
});
