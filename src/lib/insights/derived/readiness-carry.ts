/**
 * The readiness a surface carries until a newer one exists (1.50): when
 * today's blend is not fresh, the blend of the inputs that are still current
 * (`isScoreDayCurrent`: from today or yesterday). It keeps the start page's
 * and Insights' readiness ring through midnight and the morning before the
 * new night syncs; once nothing is current the stored day is named instead.
 */
import { bandForScoreKind } from "@/lib/analytics/score/shared";
import { isScoreDayCurrent } from "@/lib/scores/carry-over";
import { buildOk, deriveCoverage } from "./coverage";
import type {
  ReadinessComponent,
  ReadinessComponentKey,
  ReadinessValue,
} from "./readiness";
import type { Derived } from "./types";

/** The inputs still current on `todayKey`, each with the day it rests on. */
export interface CurrentInputs {
  raw: Omit<Record<ReadinessComponentKey, number | null>, "mood">;
  days: string[];
}

/**
 * The vitals and the night that are still current (`isScoreDayCurrent`):
 * from today, or from yesterday. An older one is left out, as the blend
 * leaves out a quiet input. Pure; exported for tests.
 */
export function currentInputs(
  [rhr, hrv, respiratory]: { value: number | null; day: string | null }[],
  sleep:
    | { status: "ok"; value: { score: number; night: string } }
    | { status: string },
  todayKey: string,
): CurrentInputs {
  const days: string[] = [];
  const keep = (v: { value: number | null; day: string | null }) => {
    if (v.value === null || !isScoreDayCurrent(v.day, todayKey)) return null;
    days.push(v.day as string);
    return v.value;
  };
  const raw = {
    rhr: keep(rhr),
    hrv: keep(hrv),
    respiratory: keep(respiratory),
    sleep:
      "value" in sleep && sleep.status === "ok"
        ? keep({ value: sleep.value.score, day: sleep.value.night })
        : null,
  };
  return { raw, days };
}

export interface CarriedReadiness {
  score: number;
  components: ReadinessComponent[];
  asOfDay: string;
  present: number;
}

/** The carried readiness as the derived envelope serves it. */
export function carriedOk(
  carried: CarriedReadiness,
  args: {
    required: number;
    historyDays: number;
    provenance: Parameters<typeof buildOk>[0]["provenance"];
  },
): Derived<ReadinessValue> {
  const { coverage, confidence } = deriveCoverage({
    requiredInputs: args.required,
    presentInputs: carried.present,
    historyDays: args.historyDays,
    missing: carried.components
      .filter((c) => c.value === null)
      .map((c) => c.key),
    fullHistoryDays: args.provenance.windowDays,
  });
  return buildOk<ReadinessValue>({
    value: {
      score: carried.score,
      band: bandForScoreKind("readiness", carried.score),
      components: carried.components,
      asOfDay: carried.asOfDay,
      fresh: false,
      current: true,
      carriedOver: true,
    },
    coverage,
    confidence,
    provenance: args.provenance,
  });
}
