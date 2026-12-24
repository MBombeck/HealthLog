/**
 * What a person keeps from models under "What the Coach sees" never reaches
 * a prompt (`src/lib/ai/model-exclusions.ts`).
 *
 * Three holds:
 *   - the briefing's features: every field, typed as a full record, so a new
 *     field does not compile without saying which tokens its numbers carry;
 *   - the payload shapes the Coach and the status texts send (change points,
 *     trajectory, derived scores, correlations, signals of the day, series);
 *   - the inventory of every file that calls a model: each is either an exit
 *     that applies the rule, covered by one, or carries no measurement.
 */
import { describe, expect, it } from "vitest";

import {
  isExcludedFromModels,
  modelExclusionsFor,
  withoutExcludedData,
} from "@/lib/ai/model-exclusions";
import {
  applyInsightsExcludeFilter,
  briefingBlocksWithoutExcluded,
} from "@/lib/insights/exclude-filter";
import {
  FACTOR_CHANNEL_PREFIX,
  MEDICATION_COMPLIANCE_CHANNEL_KEY,
} from "@/lib/insights/correlation-channels";
import type { RawFeatures } from "@/lib/insights/features";
import {
  coachExcludeMetricEnum,
  type CoachExcludeMetric,
} from "@/lib/validations/coach-prefs";

import {
  readSourceText,
  requireFloor,
  stripComments,
  walkSourceFiles,
} from "./helpers/source-files";

type Token = CoachExcludeMetric;
const TOKENS = coachExcludeMetricEnum.options;

/**
 * Distinctive numbers, each registered under the tokens whose data it is.
 * A number carried by no token is registered under none and may stay.
 */
function numberRegistry() {
  const owners = new Map<number, readonly Token[]>();
  let next = 9001;
  const n = (...tokens: Token[]): number => {
    const value = next + 0.37;
    next += 1;
    owners.set(value, tokens);
    return value;
  };
  return { owners, n };
}

const { owners, n } = numberRegistry();

/**
 * One value per top-level field of the raw briefing payload. Typed as a full
 * record over `RawFeatures`, so a field added to the features does not
 * compile until it is listed here with the tokens its numbers belong to.
 */
const BRIEFING_FIXTURE: Record<keyof RawFeatures, unknown> = {
  weight: { latest: n("weight"), avg30: n("weight"), bmi: n("weight") },
  bloodPressure: {
    avgSys30: n("bp"),
    avgDia30: n("bp"),
    pulsePressure30: n("bp"),
  },
  pulse: { avg30: n("pulse"), latest: n("pulse") },
  bodyFat: { latest: n() },
  gripStrength: { latest: n() },
  waist: { latest: n() },
  pain: { avg30: n() },
  mood: { avg30: n("mood"), latest: n("mood") },
  sleep: [{ day: "2026-12-01", minutes: n("sleep") }],
  activity: { avgSteps30: n("steps") },
  ratePressureProduct: { rpp7: n("bp", "pulse"), rpp30: n("bp", "pulse") },
  bodyCompositionDivergence: {
    weightStable: true,
    bodyFatRising: false,
    flag: true,
  },
  moodAdherenceRisk: true,
  seasonalVariation: {
    winterAvgSys: n("bp"),
    summerAvgSys: n("bp"),
    delta: n("bp"),
    significance: "normal",
  },
  correlations: {
    weightVsSystolic: { r: n("weight", "bp") },
    weightVsDiastolic: { r: n("weight", "bp") },
    pulseVsSystolic: { r: n("pulse", "bp") },
    moodVsPulse: { r: n("mood", "pulse") },
    moodVsSystolic: { r: n("mood", "bp") },
    moodVsWeight: { r: n("mood", "weight") },
    sleepVsPulse: { r: n("sleep", "pulse") },
    sleepVsSystolic: { r: n("sleep", "bp") },
  },
  historicalComparison: {
    weight: { current7dAvg: n("weight"), change: n("weight") },
    systolic: { current7dAvg: n("bp"), change: n("bp") },
    diastolic: { current7dAvg: n("bp"), change: n("bp") },
    pulse: { current7dAvg: n("pulse"), change: n("pulse") },
  },
  medications: [
    {
      name: "A",
      dose: "5 mg",
      compliance30: n("medications", "compliance"),
      streak: n("medications", "compliance"),
    },
  ],
  context: {
    heightCm: n("anthropometrics"),
    ageYears: n("anthropometrics"),
    gender: "FEMALE",
    hasBpTargets: true,
    totalMeasurements: n(),
    dataSpanDays: n(),
  },
  signalsOfDay: [
    { metric: "bp", label: "Blood pressure", latest: n("bp") },
    { metric: "weight", label: "Weight", latest: n("weight") },
    { metric: "pulse", label: "Pulse", latest: n("pulse") },
    { metric: "mood", label: "Mood", latest: n("mood") },
    { metric: "sleep", label: "Sleep", latest: n("sleep") },
    { metric: "resting_hr", label: "Resting pulse", latest: n("resting_hr") },
  ],
  glucose: { avg30: n() },
  labs: { recent: [{ analyte: "LDL", value: n() }] },
  preventiveCare: { due: [] },
  workouts: { count30: n() },
  ecg: { count: n() },
  bucketedMeasurements: [
    { type: "WEIGHT", buckets: [{ mean: n("weight") }] },
    { type: "BLOOD_PRESSURE_SYS", buckets: [{ mean: n("bp") }] },
    { type: "PULSE", buckets: [{ mean: n("pulse") }] },
    { type: "HEART_RATE_VARIABILITY", buckets: [{ mean: n("hrv") }] },
    { type: "HRV_RMSSD", buckets: [{ mean: n("hrv") }] },
    { type: "RESTING_HEART_RATE", buckets: [{ mean: n("resting_hr") }] },
    { type: "SLEEP_DURATION", buckets: [{ mean: n("sleep") }] },
    { type: "SLEEP_DEEP", buckets: [{ mean: n("sleep") }] },
    { type: "ACTIVITY_STEPS", buckets: [{ mean: n("steps") }] },
    { type: "BODY_FAT", buckets: [{ mean: n() }] },
  ],
};

function leftovers(serialised: string, token: Token): number[] {
  return [...owners]
    .filter(([, tokens]) => tokens.includes(token))
    .map(([value]) => value)
    .filter((value) => serialised.includes(String(value)));
}

describe("the briefing features", () => {
  it.each(TOKENS)("%s: no number it owns reaches the payload", (token) => {
    const out = applyInsightsExcludeFilter(
      BRIEFING_FIXTURE as unknown as RawFeatures,
      [token],
    );
    expect(leftovers(JSON.stringify(out), token)).toEqual([]);
  });

  it("keeps what no token owns, and the context counts", () => {
    const out = applyInsightsExcludeFilter(
      BRIEFING_FIXTURE as unknown as RawFeatures,
      ["weight", "bp"],
    ) as unknown as Record<string, unknown>;
    const json = JSON.stringify(out);
    for (const [value, tokens] of owners) {
      if (tokens.length === 0) expect(json).toContain(String(value));
    }
    expect(out.context).toMatchObject({ heightCm: expect.any(Number) });
  });

  it("nulls the profile fields under anthropometrics", () => {
    const out = applyInsightsExcludeFilter(
      BRIEFING_FIXTURE as unknown as RawFeatures,
      ["anthropometrics"],
    );
    expect(out.context).toMatchObject({
      heightCm: null,
      ageYears: null,
      gender: null,
    });
  });

  it("filters the comparison, the plateau and the derived signals", () => {
    const blocks = briefingBlocksWithoutExcluded(
      {
        comparison: {
          baseline: "lastMonth",
          metrics: [
            { type: "weight", currentAvg: 81.3, unit: "kg" },
            { type: "bloodPressureSys", currentAvg: 131, unit: "mmHg" },
            { type: "steps", currentAvg: 8000, unit: "" },
          ],
        },
        plateau: { drug: "A", doseValue: 7.5, weightDeltaKg: 0.2 },
        derived: {
          signals: [{ metric: "READINESS", sourceMetric: "x", score: 61 }],
        },
      },
      ["weight", "sleep"],
    );
    expect(blocks.comparison?.metrics.map((m) => m.type)).toEqual([
      "bloodPressureSys",
      "steps",
    ]);
    expect(blocks.plateau).toBeNull();
    expect(blocks.derived).toBeNull();
  });
});

describe("the Coach and status payloads", () => {
  const snapshot = {
    scope: { window: "last30days", sources: ["bp", "weight"] },
    changepoints: [
      { metric: "WEIGHT", beforeMean: 84.1, afterMean: 81.9 },
      { metric: "BLOOD_PRESSURE_SYS", beforeMean: 138.2, afterMean: 129.4 },
      { metric: "RESTING_HEART_RATE", beforeMean: 61.5, afterMean: 58.6 },
    ],
    trajectory: {
      WEIGHT: { lastValue: 82.7, projectedEnd: 80.4 },
      PULSE: { lastValue: 66.1 },
    },
    derived: {
      READINESS: { value: 73.2 },
      COINCIDENT_DEVIATION: { value: 1.7 },
      VASCULAR_AGE_DELTA: { value: 3.3 },
    },
    correlations: {
      drivers: [
        { behaviour: "SLEEP_DURATION", outcome: "MOOD", r: 0.41 },
        { behaviour: "ACTIVITY_STEPS", outcome: "WEIGHT", r: -0.33 },
      ],
    },
    healthScore: { value: 77.7 },
  };

  it("takes the change point, trajectory, scores and pairs of weight", () => {
    const { value } = withoutExcludedData(
      snapshot,
      modelExclusionsFor(["weight"]),
    );
    const json = JSON.stringify(value);
    for (const figure of ["84.1", "81.9", "82.7", "80.4", "1.7", "-0.33"]) {
      expect(json).not.toContain(figure);
    }
    // The composite over every metric leaves with any exclusion.
    expect(json).not.toContain("77.7");
    // What weight does not feed stays.
    for (const figure of ["138.2", "66.1", "73.2", "0.41", "3.3"]) {
      expect(json).toContain(figure);
    }
  });

  it("takes readiness with the sleep it is built from", () => {
    const json = JSON.stringify(
      withoutExcludedData(snapshot, modelExclusionsFor(["sleep"])).value,
    );
    expect(json).not.toContain("73.2");
    expect(json).not.toContain("0.41");
  });

  it("leaves the payload untouched with nothing excluded", () => {
    const { value, dropped } = withoutExcludedData(
      snapshot,
      modelExclusionsFor([]),
    );
    expect(dropped).toBe(0);
    expect(value).toBe(snapshot);
  });

  it("names the subjects of the single-metric texts", () => {
    const ex = modelExclusionsFor(["bp", "sleep", "medications"]);
    for (const subject of [
      "blood-pressure",
      "blood_pressure",
      "bp",
      "metric:BLOOD_PRESSURE_DIA",
      "sleep_night",
      "derived-score:SLEEP_SCORE",
      "derived-score:READINESS",
      "compliance",
      "RECOVERY_SCORE",
    ]) {
      expect(isExcludedFromModels(subject, ex), subject).toBe(true);
    }
    for (const subject of ["weight", "metric:BODY_FAT", "labs_panel"]) {
      expect(isExcludedFromModels(subject, ex), subject).toBe(false);
    }
  });

  it("drops the correlation channels of an excluded token", () => {
    const pairs = [
      { behaviour: `${FACTOR_CHANNEL_PREFIX}work`, outcome: "BODY_FAT" },
      { behaviour: MEDICATION_COMPLIANCE_CHANNEL_KEY, outcome: "BODY_FAT" },
      { behaviour: "BODY_FAT", outcome: "WAIST_CIRCUMFERENCE" },
    ];
    const kept = (token: Token) =>
      withoutExcludedData(pairs, modelExclusionsFor([token])).value;
    expect(kept("mood")).toEqual([pairs[1], pairs[2]]);
    expect(kept("compliance")).toEqual([pairs[0], pairs[2]]);
  });
});

/**
 * Every file that calls a model, and why what it sends is held. An exit is a
 * file that applies the rule itself; a covered caller sends a payload an exit
 * already filtered; the rest carry no measurement of the record.
 */
const EXITS: Readonly<Record<string, RegExp>> = {
  "src/lib/ai/coach/snapshot.ts": /withoutExcludedData\(/,
  "src/lib/ai/coach/tools/executor.ts": /withoutExcludedData\(/,
  "src/lib/insights/exclude-filter.ts": /withoutExcludedData\(/,
  "src/lib/insights/briefing-request/features.ts":
    /applyInsightsExcludeFilter\(features/,
  "src/lib/insights/briefing-request/prompt.ts":
    /briefingBlocksWithoutExcluded\(/,
  "src/lib/insights/comprehensive-generate.ts":
    /briefingBlocksWithoutExcluded\([\s\S]*applyInsightsExcludeFilter\(extracted|applyInsightsExcludeFilter\(extracted[\s\S]*briefingBlocksWithoutExcluded\(/,
  "src/lib/insights/status-pipeline.ts": /withoutExcludedData\(/,
  "src/lib/insights/status-provider.ts": /isExcludedFromModels\(/,
  "src/lib/insights/status-batch.ts": /isExcludedFromModels\(/,
  "src/lib/insights/narrative/period-narrative-generate.ts":
    /withoutExcludedData\(/,
  "src/lib/jobs/reaction-line.ts":
    /isExcludedFromModels\([\s\S]*buildEvidence\(arrived, digest, exclusions\)/,
  "src/lib/jobs/reaction-line-evidence.ts": /withoutExcludedData\(/,
  "src/lib/jobs/coach-nudge-ai.ts": /isExcludedFromModels\(/,
  "src/lib/jobs/workout-insight-generate.ts":
    /isExcludedFromModels\("pulse"[\s\S]*pulseWindow: pulseKept[\s\S]*workoutHrEvidence\(/,
};

const CALLERS: Readonly<Record<string, string>> = {
  // Exits.
  "src/lib/insights/narrative/period-narrative-generate.ts": "exit",
  "src/lib/insights/status-batch.ts": "exit",
  "src/lib/insights/status-provider.ts": "exit",
  "src/lib/jobs/reaction-line.ts": "exit",
  "src/lib/jobs/coach-nudge-ai.ts": "exit",
  // Covered by an exit.
  "src/lib/ai/coach/tools/loop.ts": "src/lib/ai/coach/snapshot.ts",
  "src/lib/ai/coach/turn/model.ts": "src/lib/ai/coach/snapshot.ts",
  "src/lib/ai/coach/self-context-questions.ts": "src/lib/ai/coach/snapshot.ts",
  "src/lib/insights/briefing-request/completion.ts":
    "src/lib/insights/briefing-request/prompt.ts",
  "src/lib/insights/comprehensive-steps.ts":
    "src/lib/insights/comprehensive-generate.ts",
  "src/lib/insights/comprehensive-support.ts":
    "src/lib/insights/comprehensive-generate.ts",
  "src/lib/insights/status-card-generation.ts":
    "src/lib/insights/status-provider.ts",
  "src/lib/insights/derived/derived-assessment-ai.ts":
    "src/lib/insights/status-provider.ts",
  // No measurement of the record.
  "src/lib/ai/types.ts": "the turn helper itself",
  "src/lib/ai/provider-runner.ts": "transport",
  "src/lib/insights/briefing-provider.ts": "transport",
  "src/app/api/ai/test/route.ts": "a provider check without record data",
  "src/lib/ai/coach/eval/judge.ts": "offline evaluation fixtures",
  "src/lib/ai/coach/eval/run-case.ts": "offline evaluation fixtures",
  "src/lib/ai/coach/conversation-summary.ts":
    "the conversation, whose replies were written from filtered input",
  "src/lib/ai/coach/facts.ts":
    "the conversation, whose replies were written from filtered input",
  "src/lib/ai/coach/plans.ts":
    "the conversation, whose replies were written from filtered input",
  "src/app/api/medications/extract/route.ts": "a label the person sends",
  "src/lib/medications/ingredients/label-extract.ts":
    "a label the person sends",
  "src/lib/documents/assist.ts": "a document the person files",
  "src/lib/documents/describe.ts": "a document the person files",
  "src/lib/documents/ocr-read.ts": "a document the person files",
  "src/lib/documents/fenced-chat.ts": "a document the person files",
  "src/lib/jobs/workout-insight-generate.ts": "exit",
};

const MODEL_CALL =
  /\b(?:runStatusCompletion|runBriefingCompletion|runRawCompletionWithFallback|runStreamingRawCompletionWithFallback|runCompletionWithFallback|runCompletion|singleUserTurn)\(|\.generateCompletion\(|\.streamCompletion\(/;

function modelCallers(): readonly string[] {
  const found: string[] = [];
  for (const root of ["src/lib", "src/app"]) {
    for (const rel of walkSourceFiles(root, { floor: 100 })) {
      const path = `${root}/${rel}`;
      if (path.includes("__tests__")) continue;
      if (/^src\/lib\/ai\/[a-z0-9-]+-client\.ts$/.test(path)) continue;
      if (MODEL_CALL.test(stripComments(readSourceText(path), path))) {
        found.push(path);
      }
    }
  }
  return requireFloor("model callers", found.sort(), 25);
}

/**
 * Reading measurement rows: the Prisma model, a raw read of its table, or
 * the shared row readers. A caller that does this itself, or through a module
 * it imports directly, hands the record's measurements to a model and is an
 * exit or covered by one, whatever its topic.
 */
const MEASUREMENT_READ =
  /\b(?:prisma|tx|db)\.measurement\.|FROM\s+"?measurements"?\b|\b(?:readElapsedBuckets|readLatestReadingsPerType|readMeasurementRows|buildWorkoutHrSeries|buildCoachSnapshot|extractFeatures)\(/;

function resolveImport(from: string, spec: string): string | null {
  let base: string;
  if (spec.startsWith("@/")) base = `src/${spec.slice(2)}`;
  else if (spec.startsWith(".")) {
    const parts = from.split("/").slice(0, -1);
    for (const seg of spec.split("/")) {
      if (seg === "..") parts.pop();
      else if (seg !== ".") parts.push(seg);
    }
    base = parts.join("/");
  } else return null;
  for (const candidate of [`${base}.ts`, `${base}.tsx`, `${base}/index.ts`]) {
    try {
      readSourceText(candidate);
      return candidate;
    } catch {
      // not this spelling
    }
  }
  return null;
}

function readsMeasurements(path: string): boolean {
  const own = stripComments(readSourceText(path), path);
  if (MEASUREMENT_READ.test(own)) return true;
  for (const match of own.matchAll(/from\s+"([^"]+)"/g)) {
    const target = resolveImport(path, match[1]);
    if (target === null || target.includes("/generated/")) continue;
    if (MEASUREMENT_READ.test(stripComments(readSourceText(target), target))) {
      return true;
    }
  }
  return false;
}

describe("every model call is held", () => {
  it("a caller that reads measurement rows is an exit or covered by one", () => {
    const readers = requireFloor(
      "model callers reading measurements",
      Object.keys(CALLERS).filter(readsMeasurements),
      5,
    );
    const unheld = readers.filter((path) => {
      const how = CALLERS[path];
      return how !== "exit" && !how.startsWith("src/");
    });
    expect(unheld).toEqual([]);
  });

  it("each exit applies the rule", () => {
    for (const [path, pattern] of Object.entries(EXITS)) {
      expect(stripComments(readSourceText(path), path), path).toMatch(pattern);
    }
  });

  it("every file that calls a model is classified", () => {
    expect(modelCallers()).toEqual(Object.keys(CALLERS).sort());
  });

  it("a covered caller names a real exit", () => {
    for (const [path, how] of Object.entries(CALLERS)) {
      if (how.startsWith("src/")) expect(EXITS[how], path).toBeDefined();
      if (how === "exit") expect(EXITS[path], path).toBeDefined();
    }
  });

  it("the selection writes clear the cached Coach snapshot", () => {
    for (const path of [
      "src/app/api/auth/me/coach-prefs/route.ts",
      "src/app/api/record-settings/[family]/route.ts",
    ]) {
      expect(stripComments(readSourceText(path), path), path).toMatch(
        /invalidateUserProfile\(/,
      );
    }
  });
});
