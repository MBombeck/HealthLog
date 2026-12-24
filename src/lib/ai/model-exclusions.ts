/**
 * What a person keeps from every model: the selection under "What the Coach
 * sees" (`excludeMetrics`), plus the sources of each switched-off module
 * (`coachExclusions`).
 *
 * One rule for every path that hands the record to a model: the Coach
 * snapshot and its tools, the briefing on both of its paths, the period
 * narrative, the score and status texts, the reaction line. Each path runs
 * {@link withoutExcludedData} over the structured payload immediately before
 * it is rendered into the prompt, or asks {@link isExcludedFromModels} for a
 * text that is about one metric only. Before this rule each surface removed
 * one block of its own and read the rest unfiltered, so a weight the person
 * had deselected still reached the model through the comparison block, the
 * signals of the day, the series, the change points and the trajectory.
 *
 * The payloads name their data in three ways, and the walk reads all three:
 *
 *   - a string that is an excluded measurement type, correlation channel or
 *     derived score (`"WEIGHT"`, `"MOOD"`, `"READINESS"`), wherever it sits:
 *     the object holding it is dropped, and a list loses the entry;
 *   - a discriminator field (`metric`, `source`, `type`, …) that holds a
 *     token name (`metric: "weight"`): the object is dropped;
 *   - a key that names the metric (`weight`, `bloodPressure`,
 *     `weightVsSystolic`, `winterAvgSys`): the key is dropped with its value.
 *
 * A derived score leaves with every input it is built from
 * (`derived/registry.ts`), because its number carries what the person kept
 * back. A switched-off module whose sources can also be deselected (mood,
 * sleep, recovery) counts as that deselection, as it always has for `get_day`.
 * One without such a source (glucose, workouts, environment) takes only its
 * own data, and a score over many measures that could also read it stays. A
 * flag over several vitals leaves with any of the vitals that set it off.
 * `model-exclusions-guard.test.ts` holds every token, every briefing field
 * and every model-bound exit to this rule.
 */
import { COACH_SOURCE_MEASUREMENT_TYPES } from "@/lib/ai/coach/source-measurement-types";
import type { CoachScopeSource } from "@/lib/ai/coach/types";
import {
  getDerivedMetricMeta,
  DERIVED_METRIC_IDS,
} from "@/lib/insights/derived/registry";
import {
  FACTOR_CHANNEL_PREFIX,
  MEDICATION_COMPLIANCE_CHANNEL_KEY,
} from "@/lib/insights/correlation-channels";
import type { CoachExcludeMetric } from "@/lib/validations/coach-prefs";

interface TokenKinds {
  /** Measurement types, correlation channels and score ids it covers. */
  readonly types: readonly string[];
  /** Type prefixes it covers (every sleep-night measurement). */
  readonly typePrefixes: readonly string[];
  /** Values of a discriminator field that name it (`metric: "weight"`). */
  readonly names: readonly string[];
  /** Word runs of a key that name it (`blood`+`pressure`, `sys`). */
  readonly words: readonly (readonly string[])[];
  /** Whole keys that name it, compared without case. */
  readonly keys: readonly string[];
}

const COMPLIANCE_WORDS = [
  ["compliance"],
  ["adherence"],
  ["intake"],
  ["intakes"],
];

/** With the weight beside it the BMI gives the height, and the reverse. */
const BMI_WORDS = [["bmi"], ["body", "mass", "index"]];

/**
 * Every token's data, by the names a payload gives it. Typed as a full
 * record, so a new token does not compile without an entry.
 */
const TOKEN_KINDS: Readonly<Record<CoachExcludeMetric, TokenKinds>> = {
  bp: {
    types: [],
    typePrefixes: ["BLOOD_PRESSURE_"],
    names: ["bp", "blood-pressure", "bloodpressure", "blood_pressure"],
    words: [
      ["bp"],
      ["blood", "pressure"],
      ["systolic"],
      ["diastolic"],
      ["sys"],
      ["dia"],
      ["rate", "pressure"],
      ["rpp"],
      ["seasonal", "variation"],
    ],
    keys: [],
  },
  weight: {
    types: ["BODY_MASS_INDEX"],
    typePrefixes: [],
    names: ["weight"],
    words: [["weight"], ...BMI_WORDS, ["body", "composition"]],
    keys: [],
  },
  pulse: {
    // A band's own day strain is the strain score where none is computed.
    types: ["STRAIN_SCORE", "DAY_STRAIN"],
    typePrefixes: [],
    names: ["pulse"],
    words: [["pulse"], ["rate", "pressure"], ["rpp"], ["day", "strain"]],
    keys: [],
  },
  mood: {
    types: ["MOOD", "STATE_OF_MIND_VALENCE", "RECOVERY_SCORE"],
    typePrefixes: [FACTOR_CHANNEL_PREFIX],
    names: ["mood"],
    words: [["mood"], ["valence"], ["state", "of", "mind"]],
    keys: [],
  },
  compliance: {
    types: [MEDICATION_COMPLIANCE_CHANNEL_KEY],
    typePrefixes: [],
    names: ["compliance", "medication-compliance", "medication_compliance"],
    words: COMPLIANCE_WORDS,
    // The briefing's medication list carries the adherence of each.
    keys: ["medications"],
  },
  hrv: {
    // The stress score is the day's HRV against its own baseline.
    types: ["RECOVERY_SCORE", "STRESS_SCORE"],
    typePrefixes: [],
    names: ["hrv"],
    words: [["hrv"], ["rmssd"], ["sdnn"], ["heart", "rate", "variability"]],
    keys: [],
  },
  sleep: {
    types: ["RECOVERY_SCORE"],
    typePrefixes: ["SLEEP_"],
    names: ["sleep"],
    words: [["sleep"]],
    keys: [],
  },
  resting_hr: {
    // Strain weighs the heart rate against the resting one.
    types: ["RECOVERY_SCORE", "STRAIN_SCORE", "DAY_STRAIN"],
    typePrefixes: [],
    names: ["resting_hr", "resting-hr", "restinghr", "resting-heart-rate"],
    words: [
      ["resting", "hr"],
      ["resting", "heart"],
      ["resting", "pulse"],
      ["rhr"],
      ["day", "strain"],
    ],
    keys: [],
  },
  steps: {
    types: [],
    typePrefixes: [],
    names: ["steps", "activity"],
    words: [["steps"], ["step", "count"]],
    keys: ["activity"],
  },
  medications: {
    types: [MEDICATION_COMPLIANCE_CHANNEL_KEY],
    typePrefixes: [],
    names: [
      "medications",
      "medication",
      "compliance",
      "medication-compliance",
      "glp1",
    ],
    words: [
      ...COMPLIANCE_WORDS,
      ["medication"],
      ["medications"],
      ["meds"],
      ["dose"],
      ["doses"],
      ["dosing"],
      ["glp1"],
      ["titration"],
    ],
    keys: [],
  },
  anthropometrics: {
    // The three scores that place a reading against age, sex or height; the
    // vascular age beside its distance to the person's age gives the age away,
    // and the weight or the waist beside its ratio to the height the height.
    types: [
      "HEIGHT",
      "BODY_MASS_INDEX",
      "WAIST_TO_HEIGHT",
      "FITNESS_AGE",
      "VASCULAR_AGE_DELTA",
      "SIX_MINUTE_WALK_BAND",
    ],
    typePrefixes: [],
    names: [],
    words: [...BMI_WORDS, ["whtr"], ["waist", "to", "height"]],
    keys: [
      "heightCm",
      "height",
      "ageYears",
      "age",
      "gender",
      "sex",
      "birthDate",
      "dateOfBirth",
      // The blood-pressure band's age default names an age group.
      "bpTargets",
    ],
  },
};

/**
 * Every deselected measure takes the health score with it: it is built from
 * all. The device and computed recovery blend resting pulse, HRV, sleep and
 * mood, and strain reads the heart rate (`day-read.ts` holds the same scores
 * per day). A switched-off module that is no measure to deselect (glucose,
 * workouts, environment) leaves the score: its data is not counted in it.
 */
const HEALTH_SCORE_WORDS: readonly string[] = ["health", "score"];

/**
 * The stored monthly review the Coach recalls. It is prose over the whole
 * record, and without a model it is composed from the unfiltered record for
 * the person's own page, so no key inside it can be filtered: it leaves whole.
 */
const STORED_REVIEW_WORDS: readonly string[] = ["prior", "narrative"];

/** Fields whose string value says which data the object holds. */
const DISCRIMINATOR_KEYS: ReadonlySet<string> = new Set([
  "metric",
  "metrictype",
  "measurementtype",
  "sourcemetric",
  "source",
  "domain",
  "kind",
  "type",
  "behaviour",
  "behavior",
  "outcome",
  "channel",
]);

export interface ModelExclusions {
  readonly tokens: ReadonlySet<string>;
  readonly types: ReadonlySet<string>;
  readonly typePrefixes: readonly string[];
  readonly names: ReadonlySet<string>;
  readonly words: readonly (readonly string[])[];
  readonly keys: ReadonlySet<string>;
}

export const NO_MODEL_EXCLUSIONS: ModelExclusions = modelExclusionsFor([]);

/** The kinds a set of exclusion tokens covers. */
export function modelExclusionsFor(tokens: Iterable<string>): ModelExclusions {
  const tokenSet = new Set(tokens);
  const types = new Set<string>();
  // The types of what can be deselected, apart from a module's other sources.
  const deselected = new Set<string>();
  const typePrefixes: string[] = [];
  const names = new Set<string>();
  const words: (readonly string[])[] = [];
  const keys = new Set<string>();
  for (const token of tokenSet) {
    const kinds = TOKEN_KINDS[token as CoachExcludeMetric];
    // A module's source that is no token (glucose, workouts, …) still names
    // its measurement types.
    for (const type of COACH_SOURCE_MEASUREMENT_TYPES[
      token as CoachScopeSource
    ] ?? []) {
      types.add(type);
      if (kinds) deselected.add(type);
    }
    names.add(token.toLowerCase());
    if (!kinds) continue;
    for (const type of kinds.types) {
      types.add(type);
      deselected.add(type);
    }
    typePrefixes.push(...kinds.typePrefixes);
    for (const name of kinds.names) names.add(name);
    words.push(...kinds.words);
    for (const key of kinds.keys) keys.add(key.toLowerCase());
  }
  if (words.length > 0 || keys.size > 0) {
    words.push(HEALTH_SCORE_WORDS, STORED_REVIEW_WORDS);
  }
  // A derived score leaves with any input that was deselected, and with a
  // switched-off module only when nothing else feeds it.
  const covers = (set: ReadonlySet<string>) => (type: string) =>
    set.has(type) || typePrefixes.some((prefix) => type.startsWith(prefix));
  for (const id of DERIVED_METRIC_IDS) {
    const inputs = getDerivedMetricMeta(id)?.inputs ?? [];
    if (inputs.some(covers(deselected)) || inputs.every(covers(types))) {
      types.add(id);
    }
  }
  // The verdict on readiness' own contributors, named only in the snapshot.
  if (types.has("READINESS")) types.add("TENSION");
  return { tokens: tokenSet, types, typePrefixes, names, words, keys };
}

function isExcludedType(value: string, ex: ModelExclusions): boolean {
  return (
    ex.types.has(value) ||
    ex.typePrefixes.some((prefix) => value.startsWith(prefix))
  );
}

/** `blood glucose` → `BLOOD_GLUCOSE`; a type stays as it is. */
function typeName(value: string): string {
  return value.toUpperCase().replace(/ /g, "_");
}

/** `winterAvgSys` → `["winter", "avg", "sys"]`. */
function keyWords(key: string): string[] {
  return key
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 0);
}

function hasRun(haystack: readonly string[], run: readonly string[]): boolean {
  outer: for (let i = 0; i + run.length <= haystack.length; i += 1) {
    for (let j = 0; j < run.length; j += 1) {
      if (haystack[i + j] !== run[j]) continue outer;
    }
    return true;
  }
  return false;
}

function isExcludedKey(key: string, ex: ModelExclusions): boolean {
  if (isExcludedType(key, ex)) return true;
  if (ex.keys.has(key.toLowerCase())) return true;
  const w = keyWords(key);
  return ex.words.some((run) => hasRun(w, run));
}

/** Whether a metric name, scope or type is kept from every model. */
export function isExcludedFromModels(
  metric: string,
  ex: ModelExclusions,
): boolean {
  if (ex.tokens.size === 0) return false;
  // A scope names its subject after a prefix: `metric:WEIGHT`,
  // `derived-score:READINESS`.
  const subject = metric.slice(metric.lastIndexOf(":") + 1);
  return (
    isExcludedType(subject, ex) ||
    ex.names.has(subject.toLowerCase()) ||
    isExcludedKey(subject, ex)
  );
}

function holdsExcludedKind(
  record: Record<string, unknown>,
  ex: ModelExclusions,
): boolean {
  for (const [key, field] of Object.entries(record)) {
    if (typeof field !== "string") continue;
    if (isExcludedType(field, ex)) return true;
    if (
      DISCRIMINATOR_KEYS.has(key.toLowerCase()) &&
      (ex.names.has(field.toLowerCase()) ||
        isExcludedType(typeName(field), ex) ||
        isExcludedKey(field, ex))
    ) {
      return true;
    }
  }
  return false;
}

const DROP = Symbol("drop");

/** The lists that say which vitals set a flag over several of them off. */
const FLAG_VITALS_KEYS = ["contributing", "vitals"] as const;

/** Whether a flag over several vitals lost one of those that set it off. */
function lostFlagVital(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
): boolean {
  return FLAG_VITALS_KEYS.some((key) => {
    const had = before[key];
    const left = after[key];
    return (
      Array.isArray(had) && Array.isArray(left) && left.length < had.length
    );
  });
}

function scrub(
  value: unknown,
  ex: ModelExclusions,
  dropped: { count: number },
): unknown {
  if (typeof value === "string") {
    // The Coach's flag lists its vitals in words: "blood glucose above".
    const flagged = /^(.+) (?:above|below)$/.exec(value);
    if (isExcludedType(flagged ? typeName(flagged[1]) : value, ex)) {
      dropped.count += 1;
      return DROP;
    }
    return value;
  }
  if (Array.isArray(value)) {
    const out: unknown[] = [];
    for (const item of value) {
      const next = scrub(item, ex, dropped);
      if (next !== DROP) out.push(next);
    }
    return out;
  }
  if (value !== null && typeof value === "object") {
    // Only plain objects are walked; a Date leaves through its own `toJSON`.
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) return value;
    const record = value as Record<string, unknown>;
    if (holdsExcludedKind(record, ex)) {
      dropped.count += 1;
      return DROP;
    }
    const out: Record<string, unknown> = {};
    for (const [key, field] of Object.entries(record)) {
      if (isExcludedKey(key, ex)) {
        dropped.count += 1;
        continue;
      }
      const next = scrub(field, ex, dropped);
      if (next !== DROP) out[key] = next;
    }
    if (lostFlagVital(record, out)) return DROP;
    return out;
  }
  return value;
}

/**
 * A model-bound payload without anything the person keeps from models. The
 * input is not mutated. `undefined` when the payload itself is such an
 * entry, so the exit answers with its own miss.
 */
export function withoutExcludedData<T>(
  payload: T,
  ex: ModelExclusions,
): { value: T | undefined; dropped: number } {
  if (ex.tokens.size === 0) return { value: payload, dropped: 0 };
  const dropped = { count: 0 };
  const next = scrub(payload, ex, dropped);
  return {
    value: next === DROP ? undefined : (next as T),
    dropped: dropped.count,
  };
}
