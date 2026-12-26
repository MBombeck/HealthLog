/**
 * The cooldown stamp of a surfaced cadence card merges into the Coach
 * preferences as they are stored now, not as the turn read them at its start.
 */
import { expect, it, vi } from "vitest";

const db = vi.hoisted(() => {
  const row: { coachPrefsJson: unknown } = { coachPrefsJson: null };
  const tx = {
    $queryRaw: vi.fn(async () => []),
    user: {
      findUnique: vi.fn(async () => row),
      update: vi.fn(async (args: { data: { coachPrefsJson: unknown } }) => {
        row.coachPrefsJson = args.data.coachPrefsJson;
      }),
    },
  };
  return { row, tx };
});
vi.mock("@/lib/db", () => ({
  prisma: {
    ...db.tx,
    $transaction: (fn: (tx: typeof db.tx) => unknown) => fn(db.tx),
  },
}));
vi.mock("@/lib/logging/context", () => ({ annotate: vi.fn() }));
vi.mock("@/lib/ai/coach/suggest-gate", () => ({
  gateSuggestion: async () => ({ surface: true }),
}));

import { CADENCE_CATALOG } from "@/lib/ai/coach/suggest-reminder";
import { DEFAULT_COACH_PREFS } from "@/lib/validations/coach-prefs";

import { surfaceCards } from "../cards";
import type { GuardedReply } from "../reply-guards";

it("keeps a metric deselected while the reply was written", async () => {
  const readAtTurnStart = { ...DEFAULT_COACH_PREFS, excludeMetrics: [] };
  db.row.coachPrefsJson = { ...readAtTurnStart, excludeMetrics: ["weight"] };

  const { suggestion } = await surfaceCards({
    userId: "u1",
    coachPrefs: readAtTurnStart,
    reply: {
      suggestParse: { cadence: CADENCE_CATALOG.bp_7_2_2 },
      actionParse: { action: null },
      outboundBlocked: false,
    } as unknown as GuardedReply,
  });

  expect(suggestion?.cadenceId).toBe("bp_7_2_2");
  await vi.waitFor(() => expect(db.tx.user.update).toHaveBeenCalledOnce());
  expect(db.row.coachPrefsJson).toMatchObject({
    excludeMetrics: ["weight"],
    reminderSuggestions: { lastSuggestedAt: expect.any(String) },
  });
});
