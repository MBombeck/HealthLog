/**
 * The blocks of a reply through the whole guard chain. The prompt asks for a
 * card block AFTER the evidence block, so every card has to survive that
 * order, and a reply of blocks alone never shows a marker.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const capture = vi.hoisted(() => vi.fn(async () => null));
vi.mock("@/lib/db", () => ({
  prisma: { coachMessage: { findMany: vi.fn(async () => []) } },
}));
vi.mock("@/lib/auth/audit", () => ({ auditLog: vi.fn() }));
vi.mock("@/lib/ai/coach/reminders", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/ai/coach/reminders")>()),
  captureReminderFromSentinel: capture,
}));

import { guardReply, type GuardedReply } from "../reply-guards";
import type { TurnContext } from "../context";
import type { ModelOutcome } from "../model";
import type { TurnConversation } from "../types";

function run(content: string) {
  return guardReply({
    userId: "u1",
    locale: "en",
    conversation: {
      conversationId: "conv1",
      priorTurns: [],
      priorUserMessages: [],
      priorToolFigures: [],
      priorSummary: null,
    } satisfies TurnConversation,
    ctx: {
      scheduleDoses: [],
      aboutMe: null,
      turnContext: { guidedBlock: "", includeFullSnapshot: false },
      snapshot: { referenceGrounding: null },
    } as unknown as TurnContext,
    toolMode: true,
    model: {
      ok: true,
      result: { content },
      toolTrace: [],
      toolResultPayloads: [],
      inventoryPayloads: [],
      noToolsSnapshotPayloads: [],
      inventory: ["pulse", "resting_hr"].map((metric) => ({
        tool: "get_metric_series",
        metric,
        domain: metric,
        present: true,
      })),
      steps: [],
      results: [],
      forcedFinal: false,
    } as unknown as Extract<ModelOutcome, { ok: true }>,
  });
}

const PROSE = "Which pulse do you mean?";
const EVIDENCE =
  "---KEYVALUES---\navg30 systolic: 138 [mmHg] (last30days)\n---END---";
const CARDS: Array<[string, string, (reply: GuardedReply) => unknown]> = [
  [
    "SUGGEST-REMINDER",
    "---SUGGEST-REMINDER---\ncadence: bp_7_2_2\n---END---",
    (r) => r.suggestParse.cadence?.id === "bp_7_2_2",
  ],
  [
    "REMEMBER",
    "---REMEMBER---\nnote: check my sleep\nwhen: +3d\n---END---",
    () => capture.mock.calls.length === 1,
  ],
  [
    "SUGGEST-ACTION",
    "---SUGGEST-ACTION---\naction: checkup.create\nlabel: Blood panel\ninterval: yearly\n---END---",
    (r) => r.actionParse.action?.actionType === "checkup.create",
  ],
  [
    "FOLLOWUPS",
    "---FOLLOWUPS---\nprevious_period: bp\n---END---",
    (r) => r.followUpProposals.length === 1,
  ],
  [
    "CLARIFY",
    "---CLARIFY---\nkind: metric\nchoices: pulse, resting_hr\n---END---",
    (r) => r.clarification?.choices.length === 2,
  ],
];

describe("guardReply: blocks beside the evidence block", () => {
  beforeEach(() => capture.mockClear());

  describe.each(CARDS)("%s", (_name, card, survived) => {
    it.each([
      ["after it", `${PROSE}\n${EVIDENCE}\n${card}`],
      ["before it", `${PROSE}\n${card}\n${EVIDENCE}`],
      [
        "after an evidence block the model did not close",
        `${PROSE}\n${EVIDENCE.replace("\n---END---", "")}\n${card}`,
      ],
      ["between two of them", `${PROSE}\n${EVIDENCE}\n${card}\n${EVIDENCE}`],
    ])("survives %s", async (_order, raw) => {
      const out = await run(raw);
      if (!out.ok) throw new Error(out.code);
      expect(out.reply.replyText).toBe(PROSE);
      expect(out.reply.keyValuesSentinel.keyValues).toHaveLength(1);
      expect(survived(out.reply)).toBe(true);
    });

    it("is an empty reply when nothing but blocks came back", async () => {
      const empty = { ok: false, code: "coach.provider.empty" };
      expect(await run(card)).toEqual(empty);
      expect(await run(`${EVIDENCE}\n${card}`)).toEqual(empty);
      expect(capture).not.toHaveBeenCalled();
    });
  });

  it("keeps the sentence written after the blocks", async () => {
    const out = await run(`First.\n${EVIDENCE}\nLast.\n---END---`);
    if (!out.ok) throw new Error(out.code);
    expect(out.reply.replyText).toBe("First.\n\nLast.");
  });

  it("shows no fragment of a marker the reply was cut off in", async () => {
    for (const cutOff of ["---KEYVAL", "---REMEM", "---SUGGEST-REM"]) {
      const out = await run(`Worth a look.\n${cutOff}`);
      if (!out.ok) throw new Error(out.code);
      expect(out.reply.replyText).toBe("Worth a look.");
    }
  });
});
