import { describe, expect, it } from "vitest";

import type { MeasurementType } from "@/generated/prisma/client";
import { metricKeyForType } from "@/lib/measurements/cumulative-day-sum";
import { measurementTypeEnum } from "@/lib/validations/measurement";
import {
  DEFAULT_SOURCE_PRIORITY,
  type SourcePriorityMetricKey,
} from "@/lib/validations/source-priority";

/**
 * The sources a person writes through: a hand entry, an ingest token
 * (EXTERNAL), an assistant over MCP, a reply to a Telegram reminder. Each can
 * write any measurement type, so each belongs on every ladder a measurement
 * type resolves to. A source a ladder does not name ranks below every source
 * it does and is missing from the settings editor: a bridge's sleep stages
 * could not be ranked above Health Connect that way.
 */
const HAND_ENTERED = ["MANUAL", "EXTERNAL", "MCP", "TELEGRAM"] as const;

/**
 * Native-versus-computed scores. Their readers pick between a device's own
 * score and HealthLog's COMPUTED one, and a written score has no place in
 * that choice (`SLEEP_DEBT_SUPPLIERS`, the recovery and stress resolvers).
 */
const SCORE_LADDERS: ReadonlySet<SourcePriorityMetricKey> = new Set([
  "recovery",
  "stress",
  "sleepDebt",
]);

describe("hand-entered sources on the source ladders", () => {
  it("are ranked on the ladder of every type a write can reach", () => {
    const keys = new Set<SourcePriorityMetricKey>();
    for (const type of measurementTypeEnum.options) {
      const key = metricKeyForType(type as MeasurementType);
      if (key !== null && !SCORE_LADDERS.has(key)) keys.add(key);
    }
    // The match set must not be empty, or the check proves nothing.
    expect(keys).toContain("sleep");
    expect(keys).toContain("restingHeartRate");
    expect(keys.size).toBeGreaterThanOrEqual(20);

    const unranked: string[] = [];
    for (const key of keys) {
      for (const source of HAND_ENTERED) {
        if (!DEFAULT_SOURCE_PRIORITY[key].includes(source)) {
          unranked.push(`${key}: ${source}`);
        }
      }
    }
    expect(unranked).toEqual([]);
  });
});
