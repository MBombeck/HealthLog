import { describe, it, expect } from "vitest";
import { locales, type Locale } from "@/lib/i18n/config";
import {
  resolveDeterministicAssessment,
  buildScoreSignal,
  isAssessableDerivedScore,
  ASSESSABLE_DERIVED_SCORES,
} from "@/lib/insights/derived/derived-assessment";
import type { Derived } from "@/lib/insights/derived/types";
import type { ReadinessValue } from "@/lib/insights/derived/readiness";
import type { SleepScoreValue } from "@/lib/insights/derived/sleep-score";
import type { WellnessScoreValue } from "@/lib/insights/derived/wellness-scores";

const NOW = new Date("2026-06-05T12:00:00Z");

function okDerived<T>(value: T): Derived<T> {
  return {
    status: "ok",
    value,
    coverage: {
      requiredInputs: 1,
      presentInputs: 1,
      historyDays: 30,
      missing: [],
    },
    confidence: { score: 90, band: "high" },
    provenance: {
      inputs: ["X"],
      source: "DAY",
      windowDays: 30,
      computedAt: NOW.toISOString(),
    },
  };
}

const insufficient: Derived<unknown> = {
  status: "insufficient",
  coverage: {
    requiredInputs: 1,
    presentInputs: 0,
    historyDays: 0,
    missing: ["X"],
  },
  provenance: {
    inputs: ["X"],
    source: "none",
    windowDays: 0,
    computedAt: NOW.toISOString(),
  },
  reason: "no_score_in_window",
};

const readiness: ReadinessValue = {
  score: 64,
  band: "yellow",
  asOfDay: "2026-06-02",
  fresh: true,
  components: [
    { key: "rhr", value: 40, weight: 0.3 },
    { key: "hrv", value: 80, weight: 0.3 },
    { key: "sleep", value: 70, weight: 0.25 },
    { key: "respiratory", value: null, weight: 0 },
    { key: "mood", value: 60, weight: 0.15 },
  ],
};

const sleepScore: SleepScoreValue = {
  score: 82,
  band: "green",
  night: "2026-06-04",
  fresh: true,
  asleepMinutes: 440,
  inBedMinutes: 470,
  subScores: [
    { key: "sufficiency", value: 95, weight: 0.3 },
    { key: "efficiency", value: 90, weight: 0.25 },
    { key: "consistency", value: 70, weight: 0.2 },
    { key: "timing", value: 80, weight: 0.1 },
    { key: "composition", value: 88, weight: 0.15 },
  ],
  windowNights: 20,
  rhythmNights: 20,
  rhythmMinNights: 3,
  series: [78, 82],
};

const recovery: WellnessScoreValue = {
  score: 55,
  band: "yellow",
  trendDelta: -8,
  daysInWindow: 12,
  asOf: NOW.toISOString(),
  asOfDay: NOW.toISOString().slice(0, 10),
  fresh: true,
  series: [60, 58, 55],
  origin: "computed",
  deviceSource: null,
};

describe("assessable derived scores", () => {
  it("is exactly the five iOS ids", () => {
    expect([...ASSESSABLE_DERIVED_SCORES].sort()).toEqual([
      "READINESS",
      "RECOVERY_SCORE",
      "SLEEP_SCORE",
      "STRAIN_SCORE",
      "STRESS_SCORE",
    ]);
    expect(isAssessableDerivedScore("READINESS")).toBe(true);
    expect(isAssessableDerivedScore("BMI")).toBe(false);
  });
});

describe("resolveDeterministicAssessment", () => {
  it("returns null for a non-assessable metric", () => {
    expect(
      resolveDeterministicAssessment(
        "BMI",
        okDerived({ score: 50, band: "green" }),
        "en",
        NOW,
      ),
    ).toBeNull();
  });

  it("returns null when status !== ok (the locked contract)", () => {
    expect(
      resolveDeterministicAssessment("READINESS", insufficient, "en", NOW),
    ).toBeNull();
  });

  it("always fills a non-empty deterministic text for an ok score", () => {
    const a = resolveDeterministicAssessment(
      "READINESS",
      okDerived(readiness),
      "en",
      NOW,
    );
    expect(a).not.toBeNull();
    expect(a!.source).toBe("deterministic");
    expect(a!.text.length).toBeGreaterThan(0);
    expect(a!.updatedAt).toBe(NOW.toISOString());
  });

  it("names the score and the weakest contributors for a yellow readiness (en)", () => {
    const a = resolveDeterministicAssessment(
      "READINESS",
      okDerived(readiness),
      "en",
      NOW,
    );
    expect(a!.text).toContain("64 out of 100");
    // rhr (40) is the lowest present contributor → mentioned.
    expect(a!.text.toLowerCase()).toContain("resting heart rate");
    // never references the null (respiratory) contributor.
    expect(a!.text.toLowerCase()).not.toContain("respiratory");
  });

  it("affirms the strongest contributor for a green sleep score (de)", () => {
    const a = resolveDeterministicAssessment(
      "SLEEP_SCORE",
      okDerived(sleepScore),
      "de",
      NOW,
    );
    expect(a!.text).toContain("82 von 100");
    expect(a!.text).toContain("im guten Bereich");
    // sufficiency (95) is the strongest → affirmed for a green band.
    expect(a!.text).toContain("Schlafmenge");
  });

  it("appends a grounded next step when the weakest contributor is addressable (en)", () => {
    // sleep (30) is the lowest present contributor → a behaviourally
    // addressable driver, so the assessment closes with a doable pointer.
    const sleepWeak: ReadinessValue = {
      score: 58,
      band: "yellow",
      asOfDay: "2026-06-02",
      fresh: true,
      components: [
        { key: "rhr", value: 80, weight: 0.3 },
        { key: "hrv", value: 75, weight: 0.3 },
        { key: "sleep", value: 30, weight: 0.25 },
        { key: "mood", value: 70, weight: 0.15 },
      ],
    };
    const a = resolveDeterministicAssessment(
      "READINESS",
      okDerived(sleepWeak),
      "en",
      NOW,
    );
    expect(a!.text).toContain("Held back most by");
    expect(a!.text).toContain("An earlier night would lift this most.");
  });

  it("does NOT manufacture a step when the weakest contributor is physiology-only (en)", () => {
    // rhr (40) is the lowest in the base readiness fixture → no pointer.
    const a = resolveDeterministicAssessment(
      "READINESS",
      okDerived(readiness),
      "en",
      NOW,
    );
    expect(a!.text).not.toContain("An earlier night");
    expect(a!.text).not.toContain("most effective lever");
  });

  it("says nothing about a readiness that does not rest on today", () => {
    expect(
      resolveDeterministicAssessment(
        "READINESS",
        okDerived({ ...readiness, fresh: false, asOfDay: "2026-06-01" }),
        "de",
        NOW,
      ),
    ).toBeNull();
  });

  it("calls a heavy stress day high, never low", () => {
    const heavy: WellnessScoreValue = { ...recovery, score: 80, band: "red" };
    const de = resolveDeterministicAssessment(
      "STRESS_SCORE",
      okDerived(heavy),
      "de",
      NOW,
    );
    expect(de!.text).toContain("Stressscore: heute 80 von 100, hoch.");
    expect(de!.text).not.toContain("niedrigen Bereich");
    const en = resolveDeterministicAssessment(
      "STRAIN_SCORE",
      okDerived(heavy),
      "en",
      NOW,
    );
    expect(en!.text).toContain("80 out of 100 today, high");
    expect(en!.text).not.toContain("low side");
  });

  it("uses the trend for a contributor-less recovery score (en)", () => {
    const a = resolveDeterministicAssessment(
      "RECOVERY_SCORE",
      okDerived(recovery),
      "en",
      NOW,
    );
    expect(a!.text).toContain("55 out of 100");
    // The word carries the direction, so the number carries no sign.
    expect(a!.text).toContain("That is 8 points lower");
    expect(a!.text).not.toMatch(/[−-]\s?\d/);
  });
});

// v1.22 — the deterministic fallback now closes with a band-conditioned
// "what it means for today" read (a closed table; no number introduced), so the
// provider-less + demo score cards carry the forward interpretation too.
describe("band → meaning enrichment (deterministic fallback)", () => {
  it("appends the forward read for a yellow readiness (en)", () => {
    const a = resolveDeterministicAssessment(
      "READINESS",
      okDerived(readiness),
      "en",
      NOW,
    );
    expect(a!.text).toContain("usual load");
  });

  it("appends the forward read for a green sleep score (en)", () => {
    const a = resolveDeterministicAssessment(
      "SLEEP_SCORE",
      okDerived(sleepScore),
      "en",
      NOW,
    );
    expect(a!.text.toLowerCase()).toContain("carry you well");
  });

  // v1.28.40 — the band-meaning read now OPENS the assessment (verdict-first)
  // instead of closing it, so the score card leads with meaning, e.g.
  // "A middling day … — your readiness is 64/100 …".
  it("leads with the band-meaning verdict BEFORE the score standing (en)", () => {
    const a = resolveDeterministicAssessment(
      "READINESS",
      okDerived(readiness),
      "en",
      NOW,
    );
    // Yellow readiness meaning ("… usual load …") precedes the "64 out of 100".
    expect(a!.text.indexOf("usual load")).toBeGreaterThanOrEqual(0);
    expect(a!.text.indexOf("usual load")).toBeLessThan(
      a!.text.indexOf("out of 100"),
    );
  });

  it("names BOTH a carry (green) AND the forward read (de)", () => {
    const a = resolveDeterministicAssessment(
      "SLEEP_SCORE",
      okDerived(sleepScore),
      "de",
      NOW,
    );
    // green branch names the strongest contributor as the carry …
    expect(a!.text).toContain("Getragen vor allem von");
    // … and the closed band-meaning table appends the forward read.
    expect(a!.text).toContain("durch den Tag tragen");
  });
});

describe("the reader's language", () => {
  it.each([
    ["es", "Es 1 punto menos", "Son 8 puntos menos"],
    ["pt-BR", "É 1 ponto abaixo", "São 8 pontos abaixo"],
    ["it", "È 1 punto in meno", "Sono 8 punti in meno"],
  ] as const)("%s: bends the verb with the points", (locale, one, many) => {
    const text = (trendDelta: number) =>
      resolveDeterministicAssessment(
        "RECOVERY_SCORE",
        okDerived({ ...recovery, trendDelta }),
        locale,
        NOW,
      )!.text;
    expect(text(-1)).toContain(one);
    expect(text(-8)).toContain(many);
  });

  const cases = [
    ["READINESS", readiness],
    ["READINESS", { ...readiness, band: "green" }],
    ["SLEEP_SCORE", sleepScore],
    ["SLEEP_SCORE", { ...sleepScore, band: "red" }],
    ["RECOVERY_SCORE", recovery],
    ["STRAIN_SCORE", { ...recovery, trendDelta: 5, band: "red" }],
    ["STRESS_SCORE", { ...recovery, trendDelta: 0, band: "green" }],
  ] as const;

  it.each(locales.filter((locale) => locale !== "en"))(
    "%s: words every sentence of every score",
    (locale) => {
      for (const [metric, value] of cases) {
        const text = (l: Locale) =>
          resolveDeterministicAssessment(metric, okDerived(value), l, NOW)!
            .text;
        expect(text(locale)).not.toMatch(
          /serverText|insights\.|measurements\./,
        );
        const english = text("en").split(/(?<=\.) /);
        for (const sentence of text(locale).split(/(?<=\.) /)) {
          expect(english).not.toContain(sentence);
        }
      }
    },
  );

  it("names the readiness as its page does", () => {
    const de = resolveDeterministicAssessment(
      "READINESS",
      okDerived(readiness),
      "de",
      NOW,
    )!.text;
    expect(de).toContain("Bereitschaft: heute 64 von 100");
    expect(de).not.toContain("Tagesform");
  });
});

describe("buildScoreSignal", () => {
  it("keeps a low part within its usual range among the contributors", () => {
    const marked = {
      ...readiness,
      components: readiness.components.map((c) =>
        c.key === "rhr" ? { ...c, withinUsual: true as const } : c,
      ),
    };
    expect(
      buildScoreSignal("READINESS", marked, "en")?.contributors,
    ).toContainEqual({ key: "rhr", value: 40, weight: 0.3 });
  });

  it("carries contributors for READINESS", () => {
    const signal = buildScoreSignal("READINESS", readiness, "en");
    expect(signal!.current).toBe(64);
    expect(signal!.contributors).toHaveLength(5);
    expect(signal!.metric).toBe("Readiness");
  });

  it("derives a signed delta from trendDelta for RECOVERY", () => {
    const signal = buildScoreSignal("RECOVERY_SCORE", recovery, "en");
    expect(signal!.current).toBe(55);
    expect(signal!.baseline).toBe(63); // 55 - (-8)
    expect(signal!.delta).toBe(-8);
    expect(signal!.direction).toBe("higher-better");
  });

  it("frames stress/strain as lower-better", () => {
    const strain = buildScoreSignal("STRAIN_SCORE", recovery, "en");
    expect(strain!.direction).toBe("lower-better");
  });
});

describe("what held readiness back", () => {
  // A middling day: pulse, HRV and breathing low but inside the usual range,
  // where most such days lie. HRV costs 13 points, pulse 8, mood 4.
  const usualRange = { withinUsual: true as const };
  const day: ReadinessValue = {
    ...readiness,
    components: [
      { key: "mood", value: 58, weight: 0.1 },
      { key: "respiratory", value: 28, weight: 0.1, ...usualRange },
      { key: "rhr", value: 60, weight: 0.2, ...usualRange },
      { key: "hrv", value: 48, weight: 0.25, ...usualRange },
      { key: "load", value: 81, weight: 0.08 },
    ],
  };

  it("names HRV and pulse, which cost the most, not mood", () => {
    const { text } = resolveDeterministicAssessment(
      "READINESS",
      okDerived(day),
      "en",
      NOW,
    )!;
    expect(text).toContain("Held back most by: HRV and Resting heart rate.");
    expect(text).not.toContain("Mood");
  });

  it("hands the model the parts in the same order", () => {
    expect(
      buildScoreSignal("READINESS", day, "en")!.contributors!.map((c) => c.key),
    ).toEqual(["hrv", "rhr", "respiratory", "mood", "load"]);
  });
});

describe("the readiness dampers", () => {
  const withDampers = (
    band: "green" | "yellow",
    temperature: number,
    spo2: number,
  ) =>
    resolveDeterministicAssessment(
      "READINESS",
      okDerived<ReadinessValue>({
        ...readiness,
        score: band === "green" ? 74 : 60,
        band,
        components: [
          ...readiness.components,
          { key: "temperature", value: temperature, weight: 0 },
          { key: "spo2", value: spo2, weight: 0 },
        ],
      }),
      "en",
      NOW,
    )!.text;

  it("never carry a score, which they can only lower", () => {
    // Both inside the person's band, then one just outside it.
    for (const text of [
      withDampers("green", 100, 100),
      withDampers("green", 95, 100),
    ]) {
      expect(text).toContain("Carried mostly by: HRV.");
    }
  });

  it("are named when they took points off", () => {
    // 8 points, more than any part but the resting pulse (18).
    expect(withDampers("yellow", 100, 20)).toMatch(
      /Held back most by: Resting heart rate and Blood oxygen/,
    );
  });
});
