/**
 * What a person keeps from models under "What the Coach sees" never reaches
 * a prompt (`src/lib/ai/model-exclusions.ts`).
 *
 * Four holds:
 *   - the briefing's features: every field, typed as a full record, so a new
 *     field does not compile without saying which tokens its numbers carry;
 *   - the payload shapes the Coach and the status texts send (change points,
 *     trajectory, derived scores, correlations, signals of the day, series);
 *   - the inventory of every file that calls a model: each is either an exit
 *     that applies the rule, covered by one, or carries no measurement;
 *   - the inputs of every file that assembles a prompt from several reads: a
 *     file is not covered because one of its blocks is. The memory block and
 *     the workout evidence of a Coach turn left unfiltered for as long as the
 *     turn counted as covered by its snapshot.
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
  weight: {
    latest: n("weight"),
    avg30: n("weight"),
    bmi: n("weight", "anthropometrics"),
  },
  bloodPressure: {
    avgSys30: n("bp"),
    avgDia30: n("bp"),
    pulsePressure30: n("bp"),
  },
  pulse: { avg30: n("pulse"), latest: n("pulse") },
  bodyFat: { latest: n() },
  gripStrength: { latest: n() },
  waist: { latest: n(), whtrLatest: n("anthropometrics") },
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
    bpTargets: true,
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
      STRESS_SCORE: { value: 44.4 },
      STRAIN_SCORE: { value: 55.5 },
      TENSION: { fired: true, positive: ["sleep"], negative: ["HRV balance"] },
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

  it("takes the ratios that give the height away with the profile", () => {
    const { value } = withoutExcludedData(
      {
        weight: { aggregate: { latest: 82.7, bmi: 26.1 } },
        bodyMassIndex: { timeline: { recent: [{ value: 26.2 }] } },
        waist: { latest: 94.5, whtrLatest: 0.53 },
        trend: [{ type: "BODY_MASS_INDEX", mean: 26.3 }],
        ratio: [{ type: "WAIST_TO_HEIGHT", mean: 0.54 }],
      },
      modelExclusionsFor(["anthropometrics"]),
    );
    expect(value).toEqual({
      weight: { aggregate: { latest: 82.7 } },
      waist: { latest: 94.5 },
      trend: [],
      ratio: [],
    });
    // The scale's own BMI gives the weight away the same way.
    expect(
      withoutExcludedData(
        { bodyMassIndex: { timeline: { recent: [{ value: 26.2 }] } } },
        modelExclusionsFor(["weight"]),
      ).value,
    ).toEqual({});
  });

  it.each(["pulse", "resting_hr"])(
    "takes a band's own day strain with %s",
    (token) => {
      const { value } = withoutExcludedData(
        {
          dayStrain: { source: "WHOOP-native", latest: 12.6 },
          series: [{ type: "DAY_STRAIN", mean: 11.4 }],
        },
        modelExclusionsFor([token]),
      );
      expect(value).toEqual({ series: [] });
    },
  );

  it.each(TOKENS)("%s: takes the recalled monthly review whole", (token) => {
    const memory = {
      priorNarrative: { headline: "The clearest change was your weight." },
      trendMemory: { BODY_FAT: { currentBand: "above" } },
    };
    expect(
      withoutExcludedData({ memory }, modelExclusionsFor([token])).value,
    ).toEqual({ memory: { trendMemory: memory.trendMemory } });
    // A module that is no measure to deselect leaves it.
    expect(
      withoutExcludedData({ memory }, modelExclusionsFor(["daylight"])).value,
    ).toEqual({ memory });
  });

  it.each([
    ["hrv", ["READINESS", "STRESS_SCORE", "TENSION"]],
    ["resting_hr", ["READINESS", "STRAIN_SCORE", "TENSION"]],
    // Readiness reads the training load, the strain of the last weeks.
    ["pulse", ["READINESS", "STRAIN_SCORE", "TENSION"]],
    ["sleep", ["READINESS", "TENSION"]],
    ["anthropometrics", ["VASCULAR_AGE_DELTA"]],
    ["steps", []],
  ] as const)("%s takes the scores computed from it: %s", (token, gone) => {
    // The flag over many vitals follows the registry and is held below.
    const { COINCIDENT_DEVIATION: _flag, ...scores } = snapshot.derived;
    const { value } = withoutExcludedData(scores, modelExclusionsFor([token]));
    const left = Object.keys(value ?? {});
    expect(Object.keys(scores).filter((id) => !left.includes(id))).toEqual([
      ...gone,
    ]);
  });

  it("a switched-off module takes its own data, not the scores over many measures", () => {
    // Environment and glucose are no measure to deselect; a new record has
    // environment off from the start.
    const ex = modelExclusionsFor(["skin_temp", "daylight", "glucose"]);
    const json = JSON.stringify(
      withoutExcludedData(
        {
          ...snapshot,
          glucoseDays: [{ type: "BLOOD_GLUCOSE", mean: 101.9 }],
          skin: { metric: "skin temperature", mean: 34.9 },
        },
        ex,
      ).value,
    );
    for (const figure of ["77.7", "1.7", "73.2", "84.1"]) {
      expect(json).toContain(figure);
    }
    expect(json).not.toContain("101.9");
    expect(json).not.toContain("34.9");
    expect(isExcludedFromModels("healthScore", ex)).toBe(false);
    // A score nothing else feeds leaves with the module's data.
    expect(
      isExcludedFromModels("FITNESS_AGE", modelExclusionsFor(["vo2_max"])),
    ).toBe(true);
  });

  it("drops a flag over several vitals with any of the vitals that set it off", () => {
    const flags = {
      COINCIDENT_DEVIATION: {
        fired: true,
        contributing: ["blood glucose above", "pulse above"],
      },
      coincident: {
        fired: true,
        contributing: [
          { metric: "skin temperature", direction: "above" },
          { metric: "pulse", direction: "above" },
        ],
      },
      coincidentFlags: [
        { day: "2026-12-01", vitals: [{ type: "PULSE" }, { type: "WEIGHT" }] },
        { day: "2026-12-02", vitals: [{ type: "PULSE" }, { type: "HRV" }] },
      ],
    };
    expect(
      withoutExcludedData(flags, modelExclusionsFor(["glucose", "skin_temp"]))
        .value,
    ).toEqual({ coincidentFlags: flags.coincidentFlags });
    expect(
      withoutExcludedData(flags, modelExclusionsFor(["weight"])).value,
    ).toMatchObject({ coincidentFlags: [{ day: "2026-12-02" }] });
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
  "src/lib/jobs/workout-insight-generate.ts": /await workoutHrEvidence\(/,
  "src/lib/ai/coach/workout-evidence-builder.ts":
    /readHrEvidence\([\s\S]*withoutExcludedData\(evidence[\s\S]*readHrEvidence: workoutHrEvidence/,
  "src/lib/workouts/model-hr-evidence.ts":
    /isExcludedFromModels\("pulse"[\s\S]*pulseWindow: pulseKept[\s\S]*pulseKept\s*\? await userHrMax/,
  "src/lib/ai/coach/memory/plan-progress.ts":
    /isExcludedFromModels\(series[\s\S]*await plansForModels\(\s*userId,\s*await prisma\.coachPlan/,
  "src/lib/ai/coach/memory/context-block.ts":
    /const rows = await plansForModels\(userId, active\)/,
  "src/lib/ai/coach/about-me.ts":
    /readModelExclusions\(userId\)[\s\S]*profileKept && included\.has\("ABOUT_ME"\)/,
  "src/lib/insights/metric-correlation-context.ts": /withoutExcludedData\(/,
  "src/lib/insights/status-note-refusal.ts": /isExcludedFromModels\(/,
};

const NO_MEASUREMENT = "no measurement of the record";

/**
 * Every read of the record in a file that assembles a prompt from several,
 * and why what it returns is held: the exit that filters it, or a reason. A
 * read is a call handed the `userId`, awaited on its own or inside a
 * `Promise.all`, or a table read directly. One added to these files fails
 * until it is listed.
 */
const PROMPT_INPUTS: Readonly<
  Record<string, Readonly<Record<string, string>>>
> = {
  "src/lib/ai/coach/turn/context.ts": {
    "prisma.user": "preferences and the display name",
    buildCoachSnapshot: "src/lib/ai/coach/snapshot.ts",
    buildWorkoutEvidenceSection: "src/lib/ai/coach/workout-evidence-builder.ts",
    getSelfContextTextForUser: "src/lib/ai/coach/about-me.ts",
    getMedicationNames: "read by the outbound screen, not the prompt",
    getScheduledDosePlan: "read by the outbound screen, not the prompt",
    isModuleEnabled: NO_MEASUREMENT,
    localInstants: "the time zone alone, for records already read",
    onLocalClock: "the time zone alone, for the snapshot already read",
    readLabsAskedWithinBound: "labs, which no token covers",
    readLabsNamedIn: "labs, which no token covers",
  },
  "src/lib/ai/coach/turn/model.ts": {
    buildMemoryContextBlock: "src/lib/ai/coach/memory/context-block.ts",
    runCoachToolLoop: "src/lib/ai/coach/tools/executor.ts",
    buildCoachDataInventory: "src/lib/ai/coach/snapshot.ts",
    admittedPriorResults: "names of earlier tables, gated by the selection",
  },
  "src/lib/insights/briefing-request/prompt.ts": {
    buildComparisonSnapshotForUser: "src/lib/insights/exclude-filter.ts",
    detectGlp1Plateau: "src/lib/insights/exclude-filter.ts",
    detectDerivedBriefingSignals: "src/lib/insights/exclude-filter.ts",
    buildBriefingPersonalisationBlock: NO_MEASUREMENT,
    getSelfContextTextForUser: "src/lib/ai/coach/about-me.ts",
    buildBriefingIllnessCycleContext: "labels, dates and the cycle phase",
    briefingFormForRecord: NO_MEASUREMENT,
    resolveUserTimezone: NO_MEASUREMENT,
  },
  "src/lib/insights/comprehensive-generate.ts": {
    "prisma.user": "the user row; its texts pass the features",
    extractFeatures: "src/lib/insights/exclude-filter.ts",
    buildBriefingPersonalisationBlock: NO_MEASUREMENT,
    failBeforeProvider: NO_MEASUREMENT,
    buildComparisonSnapshotForUser: "src/lib/insights/exclude-filter.ts",
    detectGlp1Plateau: "src/lib/insights/exclude-filter.ts",
    extractBriefingFeatures: "src/lib/insights/exclude-filter.ts",
    getCachedFeatures: "src/lib/insights/exclude-filter.ts",
    buildPlanProgressLines: "src/lib/ai/coach/memory/plan-progress.ts",
    getSelfContextTextForUser: "src/lib/ai/coach/about-me.ts",
    buildBriefingIllnessCycleContext: "labels, dates and the cycle phase",
    aiCapabilityForRecord: NO_MEASUREMENT,
    briefingFormForRecord: NO_MEASUREMENT,
    resolveProviderChain: NO_MEASUREMENT,
    resolveUserTimezone: NO_MEASUREMENT,
    resolveBriefingChain: NO_MEASUREMENT,
    readCoachExclusions: "the rule's own input",
    findGenerationUser: "the user row; its texts pass the features",
    readGenerationUser: "the user row; its texts pass the features",
    loadGenerationInputs: "this file's own steps",
    buildGenerationPrompt: "this file's own steps",
  },
  "src/lib/insights/status-pipeline.ts": {
    getRelevantCorrelationsForMetric:
      "src/lib/insights/metric-correlation-context.ts",
    getPreviousInsightContext:
      "the note's own last text, replaced by the next run",
    gateUnchangedStatusInput: "src/lib/insights/status-note-refusal.ts",
    readFreshStatusText: "src/lib/insights/status-note-refusal.ts",
    refreshUnchangedStatusInsight: "src/lib/insights/status-note-refusal.ts",
    resolveReadOnlyStatusMiss: "src/lib/insights/status-note-refusal.ts",
    loadPregnancySnapshotBlock: "a state and a week",
    openStatusCard: NO_MEASUREMENT,
    pickVarietyLead: NO_MEASUREMENT,
    persistStatusInsight: "a write",
    readModelExclusions: "the rule's own input",
    resolveUserTimezone: NO_MEASUREMENT,
    statusSnapshotCharsForRecord: NO_MEASUREMENT,
  },
};

/** `read(userId, …)` or `read({ userId, … })`, not a function's own head. */
const RECORD_READ =
  /(?<!\bfunction\s)\b([A-Za-z]\w*)\(\s*(?:\{\s*)?(?:userId:\s*)?(?:(?:args|ctx)\.)?userId\b(?!\s*:)/g;
/** `prisma.measurement.findMany(…)`, listed as `prisma.measurement`. */
const TABLE_READ =
  /\b((?:prisma|tx|db)\.\w+)\.(?:find|aggregate|group|count)\w*\(/g;

function recordReads(source: string): string[] {
  const names = [RECORD_READ, TABLE_READ].flatMap((pattern) =>
    [...source.matchAll(pattern)].map((match) => match[1]),
  );
  return [...new Set(names)].sort();
}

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

  it("every read a prompt is assembled from is an exit or has a reason", () => {
    for (const [path, inputs] of Object.entries(PROMPT_INPUTS)) {
      const source = stripComments(readSourceText(path), path);
      expect(recordReads(source), path).toEqual(Object.keys(inputs).sort());
      for (const [read, how] of Object.entries(inputs)) {
        if (how.startsWith("src/")) {
          expect(EXITS[how], `${path}: ${read}`).toBeDefined();
        }
      }
    }
  });

  it("a read inside a Promise.all is seen, a function's own head is not", () => {
    expect(
      recordReads(`async function own(userId: string) {
        const [rows, sleep] = await Promise.all([
          prisma.measurement.findMany({ where: { userId } }),
          readSleep({ userId, days: 7 }),
        ]);
      }`),
    ).toEqual(["prisma.measurement", "readSleep"]);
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
