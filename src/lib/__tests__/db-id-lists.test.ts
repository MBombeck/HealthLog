import { describe, expect, it, vi } from "vitest";

import {
  ID_LIST_CHUNK_SIZE,
  countOverIdChunks,
  findOverIdChunks,
  idChunks,
} from "../db-id-lists";

describe("db-id-lists (#2224)", () => {
  it("cuts a list into ordered chunks no larger than the size", () => {
    expect(idChunks(["a", "b", "c", "d", "e"], 2)).toEqual([
      ["a", "b"],
      ["c", "d"],
      ["e"],
    ]);
    expect(idChunks([], 2)).toEqual([]);
    expect(() => idChunks(["a"], 0)).toThrow(RangeError);
  });

  it("keeps a day of 38,000 samples far below the bind-parameter limit", () => {
    const ids = Array.from({ length: 38_000 }, (_, i) => `raw-${i}`);
    const chunks = idChunks(ids);
    expect(Math.max(...chunks.map((c) => c.length))).toBe(ID_LIST_CHUNK_SIZE);
    expect(ID_LIST_CHUNK_SIZE).toBeLessThan(32_767 / 2);
    expect(chunks.flat()).toEqual(ids);
  });

  it("adds up the counts and the rows, one statement per chunk", async () => {
    const run = vi.fn(async (chunk: string[]) => ({ count: chunk.length }));
    expect(await countOverIdChunks(["a", "b", "c"], run, 2)).toBe(3);
    expect(run).toHaveBeenCalledTimes(2);
    expect(await countOverIdChunks([], run, 2)).toBe(0);
    expect(run).toHaveBeenCalledTimes(2);
    const rows = await findOverIdChunks(["a", "b", "c"], async (c) => c, 2);
    expect(rows).toEqual(["a", "b", "c"]);
  });
});
