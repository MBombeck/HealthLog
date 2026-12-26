/**
 * A measure deselected under "What the Coach sees" reaches no model-bound
 * payload (`src/lib/ai/model-exclusions.ts`), against a real record.
 *
 * The record holds two months of weight that step down halfway (so a change
 * point, a trajectory and the comparison all have something to say), with
 * blood pressure and pulse beside it. Weight is deselected. Then the Coach
 * snapshot is built the way a chat turn builds it (no explicit sources, so
 * the cross-cutting blocks run), every Coach tool is executed, the briefing
 * features are filtered the way both briefing paths filter them, the AI
 * overview status prompt is assembled, and the memory block and the
 * briefing's plan lines are built over an active plan on weight. None of them
 * may carry a weight figure or the weight type. The same reads with nothing
 * deselected must carry them, or the absence would prove nothing.
 *
 * Beside weight: the profile (age and gender in the self-context, the height
 * a BMI or a waist ratio gives away), the pulse behind a workout without a
 * series of its own, a band's own day strain, and the monthly review composed
 * without a model after the measure was deselected. And the card of a
 * deselected measure answers its plain text at once, before and after the
 * worker ran, instead of asking the client to wait for a note nobody writes.
 */
import { beforeAll, describe, expect, it, vi } from "vitest";

process.env.APP_URL ??= "http://localhost";

const enqueued = vi.hoisted(() => ({ metrics: [] as string[] }));
vi.mock("@/lib/jobs/insight-status-generate-shared", async (original) => ({
  ...(await original<
    typeof import("@/lib/jobs/insight-status-generate-shared")
  >()),
  enqueueStatusGeneration: vi.fn(async (payload: { metric: string }) => {
    enqueued.metrics.push(payload.metric);
  }),
}));

import { getSelfContextTextForUser } from "@/lib/ai/coach/about-me";
import { encryptToBytes } from "@/lib/ai/coach/bytes-codec";
import {
  buildMemoryContextBlock,
  buildPlanProgressLines,
} from "@/lib/ai/coach/memory/contract";
import { buildWorkoutEvidenceSection } from "@/lib/ai/coach/workout-evidence-builder";
import { executeCoachTool } from "@/lib/ai/coach/tools/executor";
import { COACH_TOOL_NAMES } from "@/lib/ai/coach/tools/definitions";
import {
  __resetCoachSnapshotCacheForTests,
  buildCoachSnapshot,
} from "@/lib/ai/coach/snapshot";
import { prepareGeneralStatusForUser } from "@/lib/insights/general-status";
import { applyInsightsExcludeFilter } from "@/lib/insights/exclude-filter";
import { extractFeatures } from "@/lib/insights/features";
import { generatePeriodNarrative } from "@/lib/insights/narrative/period-narrative-generate";
import {
  statusCacheAction,
  writeStatusNote,
} from "@/lib/insights/status-cache";
import { generateWeightStatusForUser } from "@/lib/insights/weight-status";
import { userDayKey } from "@/lib/tz/format";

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
      dateOfBirth: new Date("1980-03-04T00:00:00Z"),
      gender: "FEMALE",
      heightCm: 181,
      locale: "en",
      // The Coach and the notes may reach a model: the person's own key.
      aiProvider: "ANTHROPIC",
      aiAnthropicKeyEncrypted: "v1:presence-only",
      consentReceipts: {
        create: { kind: "ai_full", artefact: "test", signedAt: new Date() },
      },
    },
  });
  await prisma.userHealthProfile.create({
    data: { userId: user.id, aboutMeEncrypted: encryptToBytes("I like tea.") },
  });
  await prisma.coachPlan.create({
    data: {
      userId: user.id,
      metric: "WEIGHT",
      status: "active",
      ifCueEncrypted: encryptToBytes("after dinner"),
      thenActionEncrypted: encryptToBytes("a walk"),
      createdAt: new Date(now - 20 * DAY),
    },
  });
  const rows: Array<{
    userId: string;
    type:
      | "WEIGHT"
      | "BLOOD_PRESSURE_SYS"
      | "BLOOD_PRESSURE_DIA"
      | "PULSE"
      | "WAIST_CIRCUMFERENCE"
      | "DAY_STRAIN";
    value: number;
    unit: string;
    measuredAt: Date;
    source: "MANUAL" | "WHOOP";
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
      {
        userId: user.id,
        type: "WAIST_CIRCUMFERENCE",
        value: 96,
        unit: "cm",
        measuredAt: at,
        source: "MANUAL",
      },
      {
        userId: user.id,
        type: "DAY_STRAIN",
        value: 12.6,
        unit: "score",
        measuredAt: at,
        source: "WHOOP",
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
  out.push(["coach grounding", snapshot.referenceGrounding ?? ""]);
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
  const memory = await buildMemoryContextBlock({
    userId,
    conversationId: "none",
    locale: "en",
  });
  out.push(["memory block", memory?.text ?? ""]);
  out.push([
    "briefing plan lines",
    (await buildPlanProgressLines(userId)).join("\n"),
  ]);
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
        "memory block",
        "briefing plan lines",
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

  it("the self-context keeps age and gender back with the profile", async () => {
    await select([]);
    expect(await getSelfContextTextForUser(userId, "en")).toMatch(
      /Age: \d+ .*Gender: female/,
    );
    await select(["anthropometrics"]);
    const text = await getSelfContextTextForUser(userId, "en");
    expect(text).toContain("I like tea.");
    expect(text).not.toMatch(/Age|Gender|female/);
  });

  it("no BMI and no waist ratio gives the height away with the profile", async () => {
    // 93.7 kg at 181 cm is a BMI of 28.6; 96 cm of waist a ratio of 0.53.
    const HEIGHT_MARKERS = /181|28\.6|BODY_MASS_INDEX|"BMI"|- BMI:|0\.53/;
    await select([]);
    const carrying = (await modelBoundPayloads())
      .filter(([, text]) => HEIGHT_MARKERS.test(text))
      .map(([label]) => label);
    expect(carrying).toEqual(
      expect.arrayContaining([
        "coach snapshot",
        "coach grounding",
        "coach get_metric_series",
        "briefing features",
        "briefing features (raw)",
      ]),
    );
    await select(["anthropometrics"]);
    const payloads = await modelBoundPayloads();
    const leaks = payloads
      .map(([label, text]) => [label, text.match(HEIGHT_MARKERS)?.[0]])
      .filter(([, hit]) => hit !== undefined);
    expect(leaks).toEqual([]);
    // The weight itself was not deselected.
    expect(payloads[0][1]).toMatch(/93\.7/);
  });

  it.each(["pulse", "resting_hr"])(
    "a band's own day strain stays out with %s",
    async (token) => {
      const STRAIN_MARKERS = /dayStrain|DAY_STRAIN|12\.6/;
      const carrying = async () =>
        (await modelBoundPayloads())
          .filter(([, text]) => STRAIN_MARKERS.test(text))
          .map(([label]) => label);
      await select([]);
      expect(await carrying()).toEqual(
        expect.arrayContaining([
          "coach snapshot",
          "coach get_illness_recovery",
          "overview status prompt",
        ]),
      );
      await select([token]);
      expect(await carrying()).toEqual([]);
    },
  );

  it("the Coach does not recall a review composed without a model after the change", async () => {
    const prisma = getPrismaClient();
    // The Coach may reach a model, the reviews may not: the monthly review is
    // composed on the server, from the whole record.
    await prisma.consentReceipt.updateMany({
      where: { userId },
      data: { kind: "ai_coach" },
    });
    await select(["weight"]);
    expect(
      await generatePeriodNarrative(userId, {
        period: "month",
        locale: "en",
        force: true,
      }),
    ).toMatchObject({ status: "generated", providerType: "deterministic" });
    const recall = async () => {
      const { snapshotJson } = await buildCoachSnapshot(userId, {
        window: "last90days",
      });
      return snapshotJson;
    };
    expect(await recall()).not.toMatch(/priorNarrative|your weight/);
    // Selected again, the same row is recalled, weight included.
    await select([]);
    expect(await recall()).toMatch(/priorNarrative[^}]*your weight/);
    await prisma.consentReceipt.updateMany({
      where: { userId },
      data: { kind: "ai_full" },
    });
  });

  it("the Coach's workout evidence rebuilds no curve from deselected pulse", async () => {
    const prisma = getPrismaClient();
    const startedAt = daysAgo(3, 18);
    const workout = await prisma.workout.create({
      data: {
        userId,
        sportType: "running",
        source: "MANUAL",
        startedAt,
        endedAt: new Date(startedAt.getTime() + 30 * 60_000),
        durationSec: 1800,
      },
    });
    await prisma.measurement.createMany({
      data: Array.from({ length: 180 }, (_, i) => ({
        userId,
        type: "PULSE" as const,
        value: 150 + (i % 9),
        unit: "bpm",
        measuredAt: new Date(startedAt.getTime() + i * 10_000),
        source: "MANUAL" as const,
      })),
    });
    const evidence = async () =>
      JSON.stringify(await buildWorkoutEvidenceSection(userId, workout.id));
    await select([]);
    expect(await evidence()).toMatch(/"hrShape":\{"peakBpm":158/);
    await select(["pulse"]);
    const kept = await evidence();
    expect(kept).toContain("running");
    expect(kept).not.toMatch(/hrShape":\{|"seconds"|1[45]\d/);
  });
});

describe("the card of a deselected measure", () => {
  const read = () =>
    generateWeightStatusForUser(userId, { locale: "en", readOnly: true });

  it("waits for a note while weight is not deselected", async () => {
    await select([]);
    enqueued.metrics = [];
    expect(await read()).toMatchObject({ text: null, preparing: true });
    expect(enqueued.metrics).toEqual(["weight"]);
  });

  it("answers its plain text as finished, before and after the worker ran, and queues nothing", async () => {
    await select(["weight"]);
    enqueued.metrics = [];
    const finished = {
      hasProvider: true,
      cached: true,
      updatedAt: null,
      text: expect.stringMatching(/^No assessment on this one right now\./),
    };
    const before = await read();
    expect(before).toEqual(finished);
    // What the queue's worker does with a job that was already waiting.
    await generateWeightStatusForUser(userId, { locale: "en", force: true });
    expect(await read()).toEqual(finished);
    expect(enqueued.metrics).toEqual([]);
  });

  it("does not serve a note written before the measure was deselected", async () => {
    const note = {
      userId,
      cacheAction: statusCacheAction("weight", "en"),
      todayKey: userDayKey(new Date(), "UTC"),
      text: "Your weight is 93.7 kg.",
      deletionMark: null,
    };
    await writeStatusNote(note);
    await select([]);
    expect((await read()).text).toBe(note.text);
    await select(["weight"]);
    const after = await read();
    expect(after.text).not.toContain("93.7");
    expect(after.preparing ?? after.revalidating ?? false).toBe(false);
    // Kept, not deleted: selecting weight again brings it back.
    await select([]);
    expect((await read()).text).toBe(note.text);
    expect(enqueued.metrics).toEqual([]);
  });
});
