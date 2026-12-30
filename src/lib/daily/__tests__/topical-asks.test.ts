import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ prisma: {} }));

import type { DailyAsk } from "../asks";
import { wordTopicalAsks } from "../asks-load";

const ask = (itemKey: string): DailyAsk =>
  ({
    kind: "dose_window",
    itemKey,
    actions: [{ labelKey: "daily.action.logDose" }],
  }) as unknown as DailyAsk;

describe("wordTopicalAsks", () => {
  it("words the dose of a cream and leaves a tablet's alone", () => {
    const asks = [ask("dose_window:cream:1"), ask("dose_window:tablet:1")];
    wordTopicalAsks(asks, new Set(["cream"]));
    expect(asks.map((a) => a.actions[0]!.labelKey)).toEqual([
      "medications.topical.take",
      "daily.action.logDose",
    ]);
  });
});
