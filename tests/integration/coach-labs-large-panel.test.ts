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

import {
  HEALTH_DATA_FENCE_END,
  HEALTH_DATA_FENCE_START,
} from "@/lib/ai/coach/data-fence";
import { buildLabsSnapshotBlock } from "@/lib/ai/coach/labs-snapshot";
import {
  __resetCoachSnapshotCacheForTests,
  buildCoachSnapshot,
} from "@/lib/ai/coach/snapshot";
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

function turn(
  userId: string,
  message: string,
  toolMode: boolean,
  snapshotChars?: number,
) {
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
    snapshotChars,
  });
}

/** The fenced SNAPSHOT payload of a turn's user prompt, as the model reads it. */
function snapshotPayload(userPrompt: string): string {
  // The frame prose names the markers too; the fence puts each on its own line.
  const open = `${HEALTH_DATA_FENCE_START}\n`;
  const start = userPrompt.indexOf(open) + open.length;
  const end = userPrompt.indexOf(`\n${HEALTH_DATA_FENCE_END}`, start);
  return userPrompt.slice(start, end);
}

/**
 * Markers with long names and a long history each: fifteen yearly readings
 * and five recent ones, so a named read carries the whole shape.
 */
async function seedLongHistories(userId: string, names: string[]) {
  const now = Date.now();
  for (const name of names) {
    const marker = await prisma.biomarker.create({
      data: { userId, name, unit: "U/L", lowerBound: 0, upperBound: 50 },
    });
    const takenAt = [
      ...[1, 2, 3, 4, 5, 6].map((months) => now - months * 30 * DAY_MS),
      ...Array.from(
        { length: 15 },
        (_, years) => now - (years + 1) * 365 * DAY_MS - 200 * DAY_MS,
      ),
    ];
    await prisma.labResult.createMany({
      data: takenAt.map((at, i) => ({
        userId,
        biomarkerId: marker.id,
        analyte: name,
        value: 20 + i + 0.123,
        unit: "U/L",
        takenAt: new Date(at),
      })),
    });
  }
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

  it("keeps the snapshot and the named markers together within the snapshot bound", async () => {
    const user = await makeUser();
    await seedLongHistories(user.id, [
      "Alanine aminotransferase (ALT)",
      "Aspartate aminotransferase (AST)",
      "Gamma-Glutamyltransferase (GGT)",
    ]);
    const message = "Show my ALT, AST and GGT history in full";
    const open = await turn(user.id, message, false);
    expect(open.labsAsked?.recent).toHaveLength(3);
    const openChars = snapshotPayload(open.userPrompt).length;

    const bound = 4_000;
    expect(openChars).toBeGreaterThan(bound);
    const ctx = await turn(user.id, message, false, bound);
    const payload = snapshotPayload(ctx.userPrompt);
    expect(payload.length).toBeLessThanOrEqual(bound);
    const asked = (JSON.parse(payload) as { labsAsked?: unknown }).labsAsked;
    expect(asked).toEqual(ctx.labsAsked);
    // The first marker the question names keeps its history; the ones cut
    // for the bound are counted.
    const kept = ctx.labsAsked!.recent;
    expect(kept[0]!.analyte).toBe("Alanine aminotransferase (ALT)");
    expect(kept[0]!.history?.count).toBe(21);
    expect(kept.length + (ctx.labsAsked!.omitted ?? 0)).toBe(3);
  });

  it("counts a named marker past the cap", async () => {
    const user = await seedPanel();
    await seedLongHistories(user.id, ["AST", "GGT", "Ferritin"]);
    const ctx = await turn(user.id, "ALT, AST, GGT and Ferritin?", false);
    expect(ctx.labsAsked?.recent.map((r) => r.analyte)).toEqual([
      "ALT (GPT)",
      "AST",
      "GGT",
    ]);
    expect(ctx.labsAsked?.omitted).toBe(1);
  });

  it("reads only the asking account's marker when another account has one of the same name", async () => {
    const user = await seedPanel();
    const other = await makeUser();
    const marker = await prisma.biomarker.create({
      data: { userId: other.id, name: "ALT (GPT)", unit: "U/L" },
    });
    await prisma.labResult.create({
      data: {
        userId: other.id,
        biomarkerId: marker.id,
        analyte: "ALT (GPT)",
        value: 999,
        unit: "U/L",
        takenAt: new Date(Date.now() - DAY_MS),
      },
    });
    const ctx = await turn(user.id, "What is my ALT history?", false);
    expect(ctx.labsAsked?.recent.map((r) => r.value)).toEqual([75]);
    expect(ctx.labsAsked!.recent[0]!.history?.count).toBe(6);
    expect(ctx.userPrompt).not.toContain("999");
  });

  it("condenses the labs block of a 65-marker panel to the snapshot bound", async () => {
    const user = await seedPanel();
    const bound = 4_000;
    const snapshot = await buildCoachSnapshot(user.id, {}, { maxChars: bound });
    expect(snapshot.snapshotJson.length).toBeLessThanOrEqual(bound);
    const labs = (
      JSON.parse(snapshot.snapshotJson) as {
        labs: { recent: Array<{ analyte: string }>; omitted: number };
      }
    ).labs;
    // The out-of-range marker of the newest panel stays, the rest is counted.
    expect(labs.recent[0]!.analyte).toBe("ALT (GPT)");
    expect(labs.recent.length + labs.omitted).toBe(65);
  });
});
