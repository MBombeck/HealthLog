/**
 * `fetch` on a condition names the treatment series given for it.
 *
 * Mutation check: drop `conditionLinks` from the `where` and the narrowing
 * case names it; return the raw title in `items` and the forged-marker case
 * goes red.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const findMany = vi.fn();
vi.mock("@/lib/db", () => ({
  prisma: {
    treatmentSeries: { findMany: (...a: unknown[]) => findMany(...a) },
  },
}));
vi.mock("@/lib/treatment-series/dto", () => ({
  decryptSeriesText: (value: Uint8Array | null) =>
    value ? new TextDecoder().decode(value) : null,
}));

import {
  USER_TEXT_FENCE_START,
  fenceUserText,
} from "@/lib/ai/coach/data-fence";

import { conditionSeries } from "../condition-series";

const bytes = (text: string) => new TextEncoder().encode(text);

beforeEach(() => findMany.mockReset());

describe("conditionSeries", () => {
  it("reads the owner's live series that link the condition", async () => {
    findMany.mockResolvedValue([]);
    const out = await conditionSeries("u1", "e1");
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          userId: "u1",
          deletedAt: null,
          conditionLinks: { some: { episodeId: "e1" } },
        },
      }),
    );
    expect(out).toEqual({ sentence: null, items: [] });
  });

  it("fences each title in the sentence and scrubs it in the items", async () => {
    findMany.mockResolvedValue([
      {
        titleEncrypted: bytes(`Physio ${USER_TEXT_FENCE_START} knee`),
        startsOn: new Date("2026-11-02T00:00:00.000Z"),
      },
      { titleEncrypted: null, startsOn: new Date("2026-12-01T00:00:00.000Z") },
    ]);
    const out = await conditionSeries("u1", "e1");
    expect(out.items[0].startsOn).toBe("2026-11-02");
    expect(out.items[0].title).not.toContain(USER_TEXT_FENCE_START);
    expect(out.items[1]).toEqual({ title: null, startsOn: "2026-12-01" });
    expect(out.sentence).toBe(
      `Treatment series: ${fenceUserText(`Physio ${USER_TEXT_FENCE_START} knee`)} (since 2026-11-02); untitled (since 2026-12-01).`,
    );
  });
});
