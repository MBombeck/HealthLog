/**
 * One large lab panel and a marker asked for by name, against real Postgres.
 *
 * A panel of 65 markers on one timestamp used to reach the Coach as whichever
 * two dozen rows the database returned first, with no word that the rest
 * existed. And a chain without tools (an OpenAI-compatible local server)
 * never reached `get_labs`, so asking for "ALT" when the marker is stored as
 * "ALT (GPT)" got no history, and the model said there was no such value.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { buildLabsSnapshotBlock } from "@/lib/ai/coach/labs-snapshot";
import { __resetCoachSnapshotCacheForTests } from "@/lib/ai/coach/snapshot";
import { assembleTurnContext } from "@/lib/ai/coach/turn/context";

import { makeUser } from "../kit/factories";
import { getPrismaClient, truncateAllTables } from "./setup";

vi.mock("@/lib/jobs/boss-instance", () => ({
  getGlobalBoss: vi.fn(() => null),
}));

const prisma = getPrismaClient();
const DAY_MS = 24 * 60 * 60 * 1000;

beforeEach(async () => {
  await truncateAllTables(prisma);
  __resetCoachSnapshotCacheForTests();
});

/**
 * An account whose newest panel holds 65 markers on one timestamp, ALT (GPT)
 * first and the only one out of range, with five earlier ALT readings.
 */
async function seedPanel() {
  const user = await makeUser();
  const panelAt = new Date(Date.now() - 30 * DAY_MS);
  const names = [
    "ALT (GPT)",
    ...Array.from(
      { length: 64 },
      (_, i) => `Marker ${String(i).padStart(2, "0")}`,
    ),
  ];
  for (const name of names) {
    const marker = await prisma.biomarker.create({
      data: {
        userId: user.id,
        name,
        unit: "U/L",
        lowerBound: 0,
        upperBound: 50,
      },
    });
    await prisma.labResult.create({
      data: {
        userId: user.id,
        biomarkerId: marker.id,
        analyte: name,
        value: name === "ALT (GPT)" ? 75 : 20,
        unit: "U/L",
        takenAt: panelAt,
      },
    });
    if (name === "ALT (GPT)") {
      await prisma.labResult.createMany({
        data: [1, 2, 3, 4, 5].map((years) => ({
          userId: user.id,
          biomarkerId: marker.id,
          analyte: name,
          value: 30 + years,
          unit: "U/L",
          takenAt: new Date(panelAt.getTime() - years * 365 * DAY_MS),
        })),
      });
    }
  }
  return user;
}

function turn(userId: string, message: string, toolMode: boolean) {
  return assembleTurnContext({
    userId,
    locale: "en",
    message,
    scope: undefined,
    guidedQuestion: undefined,
    workoutId: undefined,
    conversation: {
      conversationId: "labs-large-panel",
      priorTurns: [],
      priorSummary: null,
    } as never,
    toolMode,
  });
}

describe("Coach labs with one large panel", () => {
  it("keeps the out-of-range marker of a 65-marker panel and counts the rest", async () => {
    const user = await seedPanel();
    const block = await buildLabsSnapshotBlock(user.id);
    expect(block?.recent).toHaveLength(24);
    expect(block?.omitted).toBe(41);
    expect(block!.recent[0]!.analyte).toBe("ALT (GPT)");
    expect(block!.recent.slice(1).map((r) => r.analyte)).toEqual(
      Array.from(
        { length: 23 },
        (_, i) => `Marker ${String(i).padStart(2, "0")}`,
      ),
    );
  });

  it("reads the history of 'ALT' and of 'GPT' as the marker 'ALT (GPT)'", async () => {
    const user = await seedPanel();
    for (const asked of [
      "ALT",
      "alt (gpt)",
      "GPT",
      "Alanine aminotransferase",
    ]) {
      const block = await buildLabsSnapshotBlock(
        user.id,
        new Date(),
        undefined,
        {
          analyte: asked,
        },
      );
      expect(block?.recent.map((r) => r.analyte)).toEqual(["ALT (GPT)"]);
      expect(block!.recent[0]!.history?.count).toBe(6);
    }
  });

  it("gives a chain without tools the history of the marker the question names", async () => {
    const user = await seedPanel();
    const ctx = await turn(user.id, "What is my ALT history?", false);
    expect(ctx.labsAsked?.recent.map((r) => r.analyte)).toEqual(["ALT (GPT)"]);
    expect(ctx.labsAsked!.recent[0]!.history?.count).toBe(6);
    expect(ctx.userPrompt).toContain('"labsAsked"');
  });

  it("leaves it to get_labs on a chain with tools, and adds nothing to an unrelated question", async () => {
    const user = await seedPanel();
    expect(
      (await turn(user.id, "What is my ALT history?", true)).labsAsked,
    ).toBeNull();
    const plain = await turn(user.id, "Wie alt bin ich?", false);
    expect(plain.labsAsked).toBeNull();
    expect(plain.userPrompt).not.toContain('"labsAsked"');
  });
});
