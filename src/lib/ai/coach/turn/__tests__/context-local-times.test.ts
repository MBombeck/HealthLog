/**
 * A chain without tools answers from the snapshot in the prompt. Its times are
 * on the person's clock there, and in the record the reply is graded against.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const buildCoachSnapshot = vi.hoisted(() => vi.fn());
const readLabsNamedIn = vi.hoisted(() => vi.fn());

vi.mock("@/lib/db", () => ({
  prisma: { user: { findUnique: async () => null } },
}));
vi.mock("@/lib/tz/resolver", () => ({
  resolveUserTimezone: async () => "Europe/Berlin",
}));
vi.mock("@/lib/ai/coach/snapshot", () => ({ buildCoachSnapshot }));
vi.mock("@/lib/ai/coach/lab-question-match", () => ({
  readLabsNamedIn,
  fitLabsAsked: (block: unknown) => block,
}));
vi.mock("@/lib/ai/coach/about-me", () => ({
  getSelfContextTextForUser: async () => null,
}));
vi.mock("@/lib/ai/coach/facts", () => ({ storeDeterministicFacts: vi.fn() }));
vi.mock("@/lib/ai/coach/coach-memory-shared", () => ({
  enqueueCoachMemoryRefresh: vi.fn(),
}));
vi.mock("@/lib/medications/scheduled-doses", () => ({
  getScheduledDosePlan: async () => [],
}));
vi.mock("@/lib/medications/medication-names", () => ({
  getMedicationNames: async () => [],
}));

import { assembleTurnContext } from "../context";

const sections = { visits: [{ occurredAt: "2026-12-22T08:30:00.000Z" }] };

const turn = (toolMode: boolean) =>
  assembleTurnContext({
    userId: "u1",
    locale: "en",
    message: "When was my ferritin taken?",
    scope: undefined,
    guidedQuestion: undefined,
    workoutId: undefined,
    conversation: {
      conversationId: "c1",
      priorTurns: [],
      priorUserMessages: [],
      priorToolFigures: [],
      priorSummary: null,
    },
    toolMode,
  });

beforeEach(() => {
  buildCoachSnapshot.mockResolvedValue({
    sections,
    snapshotJson: JSON.stringify(sections),
    provenance: { windows: [], metrics: [] },
    referenceGrounding: null,
  });
  readLabsNamedIn.mockResolvedValue({
    markers: [{ takenAt: "2026-07-14T06:05:00.000Z" }],
  });
});

describe("assembleTurnContext", () => {
  it("hands a chain without tools the times on the person's clock", async () => {
    const ctx = await turn(false);
    for (const local of [
      "2026-12-22T09:30:00+01:00",
      "2026-07-14T08:05:00+02:00",
    ]) {
      expect(ctx.userPrompt).toContain(local);
    }
    expect(ctx.userPrompt).not.toMatch(/T\d\d:\d\d:\d\d\.000Z/);
    expect(ctx.snapshot.sections).toEqual({
      visits: [{ occurredAt: "2026-12-22T09:30:00+01:00" }],
    });
    expect(ctx.snapshot.snapshotJson).toBe(
      JSON.stringify(ctx.snapshot.sections),
    );
    expect(ctx.labsAsked).toEqual({
      markers: [{ takenAt: "2026-07-14T08:05:00+02:00" }],
    });
    // The cached snapshot is shared and stays as stored.
    expect(sections.visits[0].occurredAt).toBe("2026-12-22T08:30:00.000Z");
  });

  it("leaves the snapshot to the tools, which localise their own results", async () => {
    expect((await turn(true)).snapshot.sections).toBe(sections);
  });
});
