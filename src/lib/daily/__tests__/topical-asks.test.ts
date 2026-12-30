import { beforeEach, describe, expect, it, vi } from "vitest";

const findMany = vi.hoisted(() => vi.fn());
vi.mock("@/lib/db", () => ({ prisma: { medication: { findMany } } }));

import type { DailyAsk } from "../asks";
import { wordTopicalAsks } from "../asks-load";

const ask = (itemKey: string, kind = "dose_window"): DailyAsk =>
  ({
    kind,
    itemKey,
    actions: [{ labelKey: "daily.action.logDose" }],
  }) as unknown as DailyAsk;

describe("wordTopicalAsks", () => {
  beforeEach(() => findMany.mockReset());

  it("words the dose of a cream and leaves a tablet's alone", async () => {
    findMany.mockResolvedValue([{ id: "cream" }]);
    const asks = [ask("dose_window:cream:1"), ask("dose_window:tablet:1")];
    await wordTopicalAsks("user-1", asks);
    expect(asks.map((a) => a.actions[0]!.labelKey)).toEqual([
      "medications.topical.take",
      "daily.action.logDose",
    ]);
  });

  it("reads nothing on a day without a dose to take", async () => {
    await wordTopicalAsks("user-1", [ask("sleep_rating:1", "sleep_rating")]);
    expect(findMany).not.toHaveBeenCalled();
  });
});
