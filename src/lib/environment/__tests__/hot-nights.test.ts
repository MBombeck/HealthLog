/**
 * A night below the 20 °C floor is never hot (`isHotNight`), so its verdict
 * needs no read of the ~410 reference nights; a warm one still reads them.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const { findMany } = vi.hoisted(() => ({ findMany: vi.fn(async () => []) }));
vi.mock("@/lib/db", () => ({
  prisma: { environmentContext: { findMany } },
}));

import { isHotNightOn } from "../hot-nights";

beforeEach(() => findMany.mockClear());

describe("isHotNightOn", () => {
  it("reads no reference for a night below the floor or without a minimum", async () => {
    expect(await isHotNightOn("u1", "2026-07-14", 19.9)).toBe(false);
    expect(await isHotNightOn("u1", "2026-07-14", null)).toBe(false);
    expect(findMany).not.toHaveBeenCalled();
  });

  it("reads the reference for a night at or above the floor", async () => {
    expect(await isHotNightOn("u1", "2026-07-14", 20)).toBe(false);
    expect(findMany).toHaveBeenCalledTimes(1);
  });
});
