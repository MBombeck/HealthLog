/**
 * A recorded pregnancy or postpartum state survives the snapshot's budget
 * pass: the cycle block is among the first the degrader sheds, and a reply
 * about weight or a medication written without that state reads the body wrong.
 */
import { describe, expect, it, vi } from "vitest";

import { buildNarrativeContextBlocks } from "../narrative-context-blocks";

function attach(cycleBlock: { pregnancy: unknown } | null) {
  const snapshot: Record<string, unknown> = {};
  const registerBlock = vi.fn();
  buildNarrativeContextBlocks({
    memoryBlock: null,
    cycleBlock,
    illnessBlock: null,
    labsBlock: null,
    seizuresBlock: null,
    visitsBlock: null,
    energyBalanceBlock: null,
    snapshot,
    registerBlock,
  });
  return { snapshot, shed: registerBlock.mock.calls.map(([key]) => key) };
}

describe("the cycle block in the budget pass", () => {
  it("is shed first while it holds the ordinary cycle", () => {
    const { snapshot, shed } = attach({ pregnancy: null });
    expect(snapshot.cycle).toEqual({ pregnancy: null });
    expect(shed).toEqual(["cycle"]);
  });

  it("is never shed while it carries a pregnancy", () => {
    const block = { pregnancy: { state: "PREGNANT" } };
    const { snapshot, shed } = attach(block);
    expect(snapshot.cycle).toEqual(block);
    expect(shed).toEqual([]);
  });
});
