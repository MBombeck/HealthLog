/**
 * A derived score as one client gets it: every part with its name in the
 * reader's language, and the parts 1.51 added only for a client that can name
 * them (`http/newer-names.ts`).
 *
 * Only rows are held back. The score, the counts (`coverage`,
 * `method.minimum`) and every weight stay the ones the blend used, so an
 * older app shows true shares that add up to less than 100 % rather than
 * shares scaled up to a sum that would not give its number. Scoring the older
 * app's parts on their own is no way out either: the same person would read
 * two different scores for one day.
 *
 * The server's own mark on a part within the usual range stays here
 * (`UsualRangeMark`): it steers the server's texts and is no contract field.
 *
 * Applied per request, after the caches: they hold what every client shares.
 */
import type {
  ReadinessComponent,
  ReadinessComponentKey,
} from "@/lib/insights/derived/readiness";
import type { SleepSubScore } from "@/lib/insights/derived/sleep-score";
import type {
  DerivedCoverage,
  DerivedProvenance,
} from "@/lib/insights/derived/types";
import { scorePartLabelKey } from "@/lib/insights/score-detail/part-labels";
import type {
  ScoreDetail,
  ScoreDetailId,
} from "@/lib/insights/score-detail/types";

/** The readiness parts and the strain input no app before 1.51 can name. */
export const NEWER_SCORE_PARTS = [
  "load",
  "sleepDebt",
  "temperature",
  "spo2",
  "effort",
] as const satisfies readonly (ReadinessComponentKey | "effort")[];

/** The same parts as `provenance.inputs` spells them. */
const NEWER_INPUTS = ["TRAINING_LOAD", "SLEEP_DEBT"];

const HELD: ReadonlySet<string> = new Set([
  ...NEWER_SCORE_PARTS,
  ...NEWER_INPUTS,
]);

export interface ScoreClient {
  /** `readsNewerNames(…, "insights.readiness-night-parts")`. */
  newerParts: boolean;
  t: (key: string) => string;
}

function named<P extends { key: string }>(
  metric: ScoreDetailId,
  parts: readonly P[],
  { newerParts, t }: ScoreClient,
): Array<P & { label: string | null }> {
  return parts
    .filter((part) => newerParts || !HELD.has(part.key))
    .map((part) => {
      const labelKey = scorePartLabelKey(metric, part.key);
      return { ...part, label: labelKey ? t(labelKey) : null };
    });
}

/** The scores whose `value.components` are the readiness parts. */
const READINESS_BLENDS: ReadonlySet<string> = new Set([
  "READINESS",
  "RECOVERY_SCORE",
]);

/**
 * The parts of a derived answer: `value.components` of readiness and of the
 * recovery score blended from it, `coverage.missing` and `provenance.inputs`,
 * and the sleep score's `value.subScores`. Every other metric passes
 * unchanged.
 */
export function derivedForClient<
  T extends {
    value?: unknown;
    coverage: DerivedCoverage;
    provenance: DerivedProvenance;
  },
>(metric: string, answer: T, client: ScoreClient): T {
  if (metric === "SLEEP_SCORE") {
    const value = answer.value as { subScores?: SleepSubScore[] } | null;
    if (!value?.subScores) return answer;
    const subScores = named("SLEEP_SCORE", value.subScores, client);
    return { ...answer, value: { ...value, subScores } };
  }
  if (!READINESS_BLENDS.has(metric)) return answer;
  const names = (list: string[]) =>
    client.newerParts ? list : list.filter((name) => !HELD.has(name));
  const shown = {
    ...answer,
    coverage: { ...answer.coverage, missing: names(answer.coverage.missing) },
    provenance: {
      ...answer.provenance,
      inputs: names(answer.provenance.inputs),
    },
  };
  const value = answer.value as {
    components?: ReadinessComponent[] | null;
  } | null;
  if (value?.components) {
    shown.value = {
      ...value,
      components: named(
        "READINESS",
        value.components.map(({ withinUsual: _own, ...part }) => part),
        client,
      ),
    };
  }
  return shown;
}

/** A score page's parts, method inputs and their references. */
export function scoreDetailForClient(detail: ScoreDetail, client: ScoreClient) {
  const { metric, method } = detail;
  return {
    ...detail,
    components: named(metric, detail.components, client),
    method: {
      ...method,
      inputs: named(metric, method.inputs, client),
      references: client.newerParts
        ? method.references
        : method.references.filter((r) => !HELD.has(r.key)),
    },
  };
}
