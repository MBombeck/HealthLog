/**
 * A measure deselected under "What the Coach sees" reaches no model-bound
 * payload (`src/lib/ai/model-exclusions.ts`), against a real record.
 *
 * The record holds two months of weight that step down halfway (so a change
 * point, a trajectory and the comparison all have something to say), with
 * blood pressure and pulse beside it. Weight is deselected. Then the Coach
 * snapshot is built the way a chat turn builds it (no explicit sources, so
 * the cross-cutting blocks run), every Coach tool is executed, the briefing
 * features are filtered the way both briefing paths filter them, and the AI
 * overview status prompt is assembled. None of them may carry a weight
 * figure or the weight type. The same reads with nothing deselected must
 * carry them, or the absence would prove nothing.
 */
import { beforeAll, describe, expect, it } from "vitest";

process.env.APP_URL ??= "http://localhost";

import { executeCoachTool } from "@/lib/ai/coach/tools/executor";
import { COACH_TOOL_NAMES } from "@/lib/ai/coach/tools/definitions";
import {
  __resetCoachSnapshotCacheForTests,
  buildCoachSnapshot,
} from "@/lib/ai/coach/snapshot";
import { prepareGeneralStatusForUser } from "@/lib/insights/general-status";
import { applyInsightsExcludeFilter } from "@/lib/insights/exclude-filter";
import { extractFeatures } from "@/lib/insights/features";

import { getPrismaClient, truncateAllTables } from "./setup";

const DAY = 86_400_000;
const now = Date.now();
const daysAgo = (n: number, hour = 7) => {
  const d = new Date(now - n * DAY);
  d.setUTCHours(hour, 0, 0, 0);
  return d;
};

/** The two weight levels; nothing else in the record takes these values. */
const BEFORE = 97.3;
const AFTER = 93.7;
const WEIGHT_MARKERS = /WEIGHT|97\.3|93\.7/;

let userId = "";

async function seedRecord(): Promise<string> {
  const prisma = getPrismaClient();
  await truncateAllTables(prisma);
  const user = await prisma.user.create({
    data: {
      username: "coach-selection-egress",
      email: "coach-selection-egress@example.test",
      timezone: "UTC",
      createdAt: new Date(now - 400 * DAY),
    },
  });
  const rows: Array<{
    userId: string;
    type: "WEIGHT" | "BLOOD_PRESSURE_SYS" | "BLOOD_PRESSURE_DIA" | "PULSE";
    value: number;
    unit: string;
    measuredAt: Date;
    source: "MANUAL";
  }> = [];
  for (let i = 1; i <= 60; i += 1) {
    const at = daysAgo(i);
    rows.push(
      {
        userId: user.id,
        type: "WEIGHT",
        value: i > 30 ? BEFORE : AFTER,
        unit: "kg",
        measuredAt: at,
        source: "MANUAL",
      },
      {
        userId: user.id,
        type: "BLOOD_PRESSURE_SYS",
        value: 121,
        unit: "mmHg",
        measuredAt: at,
        source: "MANUAL",
      },
      {
        userId: user.id,
        type: "BLOOD_PRESSURE_DIA",
        value: 79,
        unit: "mmHg",
        measuredAt: at,
        source: "MANUAL",
      },
      {
        userId: user.id,
        type: "PULSE",
        value: 64,
        unit: "bpm",
        measuredAt: at,
        source: "MANUAL",
      },
    );
  }
  await prisma.measurement.createMany({ data: rows });
  return user.id;
}

async function select(excludeMetrics: string[]): Promise<void> {
  await getPrismaClient().user.update({
    where: { id: userId },
    data: {
      coachPrefsJson: { excludeMetrics },
      insightsExcludeMetrics: excludeMetrics,
    },
  });
  __resetCoachSnapshotCacheForTests();
}

/** Every model-bound payload the record produces, by label. */
async function modelBoundPayloads(): Promise<Array<[string, string]>> {
  const out: Array<[string, string]> = [];
  const snapshot = await buildCoachSnapshot(userId, { window: "last90days" });
  out.push(["coach snapshot", snapshot.snapshotJson]);
  for (const name of COACH_TOOL_NAMES) {
    const args = name === "get_metric_series" ? { metric: "weight" } : {};
    out.push([
      `coach ${name}`,
      JSON.stringify(
        await executeCoachTool({
          userId,
          name,
          rawArguments: JSON.stringify(args),
        }),
      ),
    ]);
  }
  const prefs = await getPrismaClient().user.findUniqueOrThrow({
    where: { id: userId },
    select: { insightsExcludeMetrics: true },
  });
  for (const raw of [false, true]) {
    out.push([
      `briefing features${raw ? " (raw)" : ""}`,
      JSON.stringify(
        applyInsightsExcludeFilter(
          await extractFeatures(userId, raw, { sinceDays: 400 }),
          prefs.insightsExcludeMetrics,
        ),
      ),
    ]);
  }
  const prepared = await prepareGeneralStatusForUser(userId, {
    locale: "en",
    force: true,
  });
  if (prepared.phase === "pending") {
    out.push(["overview status prompt", prepared.userPrompt]);
  }
  return out;
}

describe("a deselected measure stays out of every model-bound payload", () => {
  beforeAll(async () => {
    userId = await seedRecord();
  });

  it("the reads carry weight while nothing is deselected", async () => {
    await select([]);
    const carrying = (await modelBoundPayloads())
      .filter(([, text]) => WEIGHT_MARKERS.test(text))
      .map(([label]) => label);
    expect(carrying).toEqual(
      expect.arrayContaining([
        "coach snapshot",
        "briefing features",
        "briefing features (raw)",
      ]),
    );
  });

  it("none carries weight once it is deselected", async () => {
    await select(["weight"]);
    const payloads = await modelBoundPayloads();
    const leaks = payloads
      .map(([label, text]) => [label, text.match(WEIGHT_MARKERS)?.[0]])
      .filter(([, hit]) => hit !== undefined);
    expect(leaks).toEqual([]);
    // Blood pressure was not deselected and still reaches the Coach.
    const snapshot = payloads.find(([label]) => label === "coach snapshot");
    expect(snapshot?.[1]).toMatch(/121/);
  });
});
