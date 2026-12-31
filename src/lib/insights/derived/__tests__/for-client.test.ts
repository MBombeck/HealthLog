/**
 * What an app that cannot name the parts 1.51 added gets, and what everybody
 * else gets. The last block holds the vocabulary: a new part or nutrient code
 * is a word shipped apps print raw, so adding one means deciding who gets it.
 */
import { describe, expect, it } from "vitest";

import {
  derivedForClient,
  NEWER_SCORE_PARTS,
  scoreDetailForClient,
  type ScoreClient,
} from "@/lib/insights/derived/for-client";
import {
  blendReadinessComponents,
  READINESS_DAMPER_KEYS,
  READINESS_WEIGHTS,
} from "@/lib/insights/derived/readiness";
import { scoreMethod } from "@/lib/insights/score-detail/method";
import { scorePartLabelKey } from "@/lib/insights/score-detail/part-labels";
import {
  SCORE_DETAIL_IDS,
  type ScoreDetail,
} from "@/lib/insights/score-detail/types";
import { getServerTranslator } from "@/lib/i18n/server-translator";
import { NEWER_NUTRIENT_CODES, NUTRIENT_CODES } from "@/lib/nutrients/catalog";

const { t } = getServerTranslator("de");
const older: ScoreClient = { newerParts: false, t };
const current: ScoreClient = { newerParts: true, t };

const { score, components: blended } = blendReadinessComponents({
  rhr: 80,
  hrv: 70,
  sleep: 90,
  respiratory: null,
  mood: 60,
  load: 40,
  sleepDebt: 50,
});
const components = [
  ...blended,
  { key: "temperature" as const, value: 90, weight: 0 },
  { key: "spo2" as const, value: null, weight: 0 },
];

function answer() {
  return {
    value: { score, components },
    coverage: {
      requiredInputs: 7,
      presentInputs: 6,
      historyDays: 30,
      missing: ["respiratory", "load"],
    },
    provenance: {
      inputs: ["RESTING_HEART_RATE", "TRAINING_LOAD", "SLEEP_DEBT"],
      source: "live" as const,
      windowDays: 30,
      computedAt: "2026-12-24T08:00:00+01:00",
    },
  };
}

type Part = { key: string; weight: number; label?: string | null };
const partsOf = (a: { value: unknown }) =>
  (a.value as { components: Part[] }).components;

describe("derivedForClient", () => {
  it("keeps the server's usual-range mark off the wire", () => {
    const marked = answer();
    marked.value.components = marked.value.components.map((c) => ({
      ...c,
      withinUsual: true as const,
    }));
    for (const part of partsOf(
      derivedForClient("READINESS", marked, current),
    )) {
      expect(part).not.toHaveProperty("withinUsual");
    }
  });

  it.each(["READINESS", "RECOVERY_SCORE"])(
    "gives an older app only the %s parts it can name",
    (metric) => {
      const out = derivedForClient(metric, answer(), older);
      expect(partsOf(out).map((p) => p.key)).toEqual([
        "rhr",
        "hrv",
        "sleep",
        "respiratory",
        "mood",
      ]);
      expect(out.coverage.missing).toEqual(["respiratory"]);
      expect(out.provenance.inputs).toEqual(["RESTING_HEART_RATE"]);
    },
  );

  it("keeps the score, the counts and the true weights for an older app", () => {
    const out = derivedForClient("READINESS", answer(), older);
    expect((out.value as { score: number }).score).toBe(score);
    expect(out.coverage.requiredInputs).toBe(7);
    expect(out.coverage.presentInputs).toBe(6);
    const shown = partsOf(out);
    for (const part of shown) {
      expect(part.weight).toBe(
        components.find((c) => c.key === part.key)!.weight,
      );
    }
    const sum = shown.reduce((total, part) => total + part.weight, 0);
    expect(sum).toBeLessThan(1);
    expect(sum).toBeCloseTo(0.75 / 0.9);
  });

  it("gives a client that names the parts all of them, with their names", () => {
    const out = derivedForClient("READINESS", answer(), current);
    expect(partsOf(out)).toHaveLength(9);
    for (const part of partsOf(out)) {
      expect(part.label, part.key).toBeTruthy();
      expect(part.label, part.key).not.toBe(part.key);
      expect(part.label, part.key).not.toContain("insights.");
    }
    expect(out.coverage.missing).toEqual(["respiratory", "load"]);
  });

  it("names the sleep score's sub-scores for every client", () => {
    const keys = [
      "sufficiency",
      "efficiency",
      "consistency",
      "timing",
      "composition",
    ];
    const asleep = {
      ...answer(),
      value: {
        score: 80,
        subScores: keys.map((key) => ({ key, value: 80, weight: 0.2 })),
      },
    };
    const out = derivedForClient("SLEEP_SCORE", asleep, older);
    const { subScores } = out.value as unknown as { subScores: Part[] };
    expect(subScores.map((s) => s.key)).toEqual(keys);
    for (const s of subScores) {
      expect(s.label, s.key).toBeTruthy();
      expect(s.label, s.key).not.toBe(s.key);
    }
  });

  it("leaves every other metric and an answer without parts alone", () => {
    const other = answer();
    expect(derivedForClient("STRESS_SCORE", other, older)).toBe(other);
    const none = { ...answer(), value: null };
    expect(derivedForClient("RECOVERY_SCORE", none, older).value).toBeNull();
  });
});

function detail(metric: ScoreDetail["metric"]): ScoreDetail {
  return {
    metric,
    day: "2026-12-24",
    today: "2026-12-24",
    score,
    band: "yellow",
    coverage: { present: 6, required: 7 },
    comparison: { mean30: 70 },
    withheld: [],
    components:
      metric === "READINESS"
        ? components.map((c) => ({
            ...c,
            observed: null,
            usual: null,
            valuesRoute: null,
          }))
        : [],
    days: [],
    method: scoreMethod(metric),
  };
}

describe("scoreDetailForClient", () => {
  it("holds the newer readiness rows back in the parts and in the method", () => {
    const out = scoreDetailForClient(detail("READINESS"), older);
    const keys = ["rhr", "hrv", "sleep", "respiratory", "mood"];
    expect(out.components.map((c) => c.key)).toEqual(keys);
    expect(out.method.inputs.map((i) => i.key).sort()).toEqual(
      [...keys].sort(),
    );
    expect(out.method.references.map((r) => r.key)).toEqual(["hrv"]);
    // How many parts the score is made from stays true.
    expect(out.coverage).toEqual({ present: 6, required: 7 });
    expect(out.method.minimum).toEqual({ count: 2, of: 7 });
  });

  it("holds the strain input `effort` back", () => {
    const keys = (client: ScoreClient) =>
      scoreDetailForClient(detail("STRAIN_SCORE"), client).method.inputs.map(
        (i) => i.key,
      );
    expect(keys(older)).toEqual(["workouts", "resting_hr"]);
    expect(keys(current)).toEqual(["workouts", "effort", "resting_hr"]);
  });

  it("names every method input of every score", () => {
    for (const metric of SCORE_DETAIL_IDS) {
      const { method } = scoreDetailForClient(detail(metric), current);
      for (const input of method.inputs) {
        expect(input.label, `${metric} ${input.key}`).toBeTruthy();
      }
    }
  });
});

describe("the names shipped apps know", () => {
  it("every readiness part is one 1.50 served or one held back", () => {
    const parts = [...Object.keys(READINESS_WEIGHTS), ...READINESS_DAMPER_KEYS];
    const served150 = ["rhr", "hrv", "sleep", "respiratory", "mood"];
    expect(
      parts.filter(
        (k) => !(NEWER_SCORE_PARTS as readonly string[]).includes(k),
      ),
    ).toEqual(served150);
    for (const key of parts) {
      expect(scorePartLabelKey("READINESS", key), key).not.toBeNull();
    }
  });

  it("every nutrient code is one 1.50 served or one held back", () => {
    // 39 day-total codes and the two supplement codes.
    expect(NUTRIENT_CODES.length - NEWER_NUTRIENT_CODES.length).toBe(41);
  });
});
