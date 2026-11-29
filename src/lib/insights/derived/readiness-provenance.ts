/**
 * How well the readiness blend is backed: the history depth and the
 * provenance source of its present components. Pure.
 */
import type { DerivedProvenanceSource } from "./types";

/** The history depth of the deepest present component, 0 with none. */
export function deepestHistory(parts: [number | null, number][]): number {
  const days = parts.filter(([v]) => v !== null).map(([, d]) => d);
  return days.length > 0 ? Math.max(...days) : 0;
}

/**
 * Provenance source (#6): DAY when any PRESENT input read the rollup tier,
 * else live. The previous form looked only at RHR/HRV/resp; a blend backed
 * solely by sleep + mood (both live reads) mislabelled as DAY whenever one
 * of the three gated vitals happened to resolve to DAY despite contributing
 * nothing. Sleep + mood are live-SQL reads (no rollup tier for per-stage
 * sleep rows or mood entries), so a present sleep/mood component
 * contributes "live" (`sleepSource` is null when the night does not count).
 */
export function blendSource(
  vitals: { value: number | null; source: DerivedProvenanceSource }[],
  sleepSource: DerivedProvenanceSource | null,
  moodPresent: boolean,
  presentCount: number,
): DerivedProvenanceSource {
  if (presentCount === 0) return "none";
  const present = vitals.filter((v) => v.value !== null).map((v) => v.source);
  if (sleepSource !== null) present.push(sleepSource);
  if (moodPresent) present.push("live");
  return present.includes("DAY") ? "DAY" : "live";
}
