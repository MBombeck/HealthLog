import { describe, it, expect } from "vitest";
import { reorderById } from "@/lib/insights-layout-reorder";

describe("reorderById", () => {
  const rows = [
    { id: "a", order: 0, visible: true },
    { id: "b", order: 1, visible: false },
    { id: "c", order: 2, visible: true },
  ];

  it("moves a row forward and renumbers densely", () => {
    const next = reorderById(rows, "a", "c");
    expect(next.map((r) => r.id)).toEqual(["b", "c", "a"]);
    expect(next.map((r) => r.order)).toEqual([0, 1, 2]);
  });

  it("moves a row backward and renumbers densely", () => {
    const next = reorderById(rows, "c", "a");
    expect(next.map((r) => r.id)).toEqual(["c", "a", "b"]);
    expect(next.map((r) => r.order)).toEqual([0, 1, 2]);
  });

  it("preserves every non-order field on each row", () => {
    const next = reorderById(rows, "a", "b");
    const moved = next.find((r) => r.id === "a");
    expect(moved?.visible).toBe(true);
    const hidden = next.find((r) => r.id === "b");
    expect(hidden?.visible).toBe(false);
  });

  it("is a no-op (but still densely renumbered) when ids match", () => {
    const next = reorderById(rows, "b", "b");
    expect(next.map((r) => r.id)).toEqual(["a", "b", "c"]);
    expect(next.map((r) => r.order)).toEqual([0, 1, 2]);
  });

  it("returns a densely renumbered copy when an id is missing", () => {
    const sparse = [
      { id: "a", order: 5 },
      { id: "b", order: 9 },
    ];
    const next = reorderById(sparse, "a", "zzz");
    expect(next).toEqual([
      { id: "a", order: 0 },
      { id: "b", order: 1 },
    ]);
  });

  it("does not mutate the input array or its rows", () => {
    const input = [
      { id: "a", order: 0 },
      { id: "b", order: 1 },
    ];
    const snapshot = JSON.parse(JSON.stringify(input));
    reorderById(input, "a", "b");
    expect(input).toEqual(snapshot);
  });

  it("sorts an unsorted input by order before reordering", () => {
    const unsorted = [
      { id: "c", order: 2 },
      { id: "a", order: 0 },
      { id: "b", order: 1 },
    ];
    const next = reorderById(unsorted, "a", "c");
    expect(next.map((r) => r.id)).toEqual(["b", "c", "a"]);
  });
});

describe("reorderById among visible rows", () => {
  // The Insights chips reorder one group's tiles; every other tile keeps its
  // slot. The full list is interleaved: overview, then group tiles, then a
  // couple of other tiles.
  const GROUP = new Set(["v1", "v2", "v3"]);
  const inGroup = (t: { id: string }) => GROUP.has(t.id);
  const tiles = [
    { id: "overview", order: 0, visible: true },
    { id: "v1", order: 1, visible: true },
    { id: "v2", order: 2, visible: false },
    { id: "sub-a", order: 3, visible: true },
    { id: "v3", order: 4, visible: true },
    { id: "sub-b", order: 5, visible: false },
  ];

  it("moves within the group and leaves every other slot alone", () => {
    const next = reorderById(tiles, "v3", "v1", inGroup);
    expect(next.map((t) => t.id)).toEqual([
      "overview",
      "v3",
      "v1",
      "sub-a",
      "v2",
      "sub-b",
    ]);
    expect(next.map((t) => t.order)).toEqual([0, 1, 2, 3, 4, 5]);
  });

  it("carries each moved tile's own flags", () => {
    const next = reorderById(tiles, "v2", "v1", inGroup);
    const moved = next.find((t) => t.id === "v2");
    expect(moved?.visible).toBe(false);
    expect(moved?.order).toBe(1);
  });

  it("does not move onto a row outside the group", () => {
    const next = reorderById(tiles, "v1", "sub-a", inGroup);
    expect(next.map((t) => t.id)).toEqual(tiles.map((t) => t.id));
  });

  it("does not mutate the input", () => {
    const snapshot = JSON.parse(JSON.stringify(tiles));
    reorderById(tiles, "v3", "v1", inGroup);
    expect(tiles).toEqual(snapshot);
  });
});
