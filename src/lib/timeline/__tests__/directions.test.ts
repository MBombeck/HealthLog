/** Which days a line's direction compares, and when there is none. */
import { beforeEach, describe, expect, it, vi } from "vitest";

const { readSeriesDays } = vi.hoisted(() => ({ readSeriesDays: vi.fn() }));
vi.mock("../day-cells", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../day-cells")>()),
  readSeriesDays,
}));

import { shiftDateKey } from "@/lib/tz/format";

import { directionSides, loadDirections, withDirections } from "../directions";
import type { TimelineAccess } from "../lanes";

const TODAY = "2026-11-30";

describe("directionSides", () => {
  it("takes thirty days at either end of a long span", () => {
    expect(directionSides("2026-01-01", TODAY, TODAY)).toEqual({
      start: { from: "2026-01-01", to: "2026-01-30" },
      end: { from: "2026-11-01", to: TODAY },
    });
  });

  it("never shares a day, and stops at today", () => {
    // 29 days up to today, whatever the span promises after it.
    expect(directionSides("2026-11-02", "2026-12-31", TODAY)).toEqual({
      start: { from: "2026-11-02", to: "2026-11-15" },
      end: { from: "2026-11-17", to: TODAY },
    });
  });

  it("is null when a side could not hold seven days", () => {
    expect(directionSides("2026-11-18", TODAY, TODAY)).toBeNull();
    expect(directionSides("2026-11-17", TODAY, TODAY)).not.toBeNull();
    expect(directionSides("2026-12-05", "2026-12-31", TODAY)).toBeNull();
  });
});

describe("loadDirections", () => {
  const FROM = "2026-09-01";
  /** `level` on each of the first `count` days of a side. */
  const days = (from: string, count: number, level: number) =>
    new Map(
      Array.from({ length: count }, (_, i) => [
        shiftDateKey(from, i),
        { value: level + (i % 2 ? 0.2 : -0.2), count: 1 },
      ]),
    );
  const load = (start: Map<string, unknown>, end: Map<string, unknown>) => {
    readSeriesDays.mockImplementation(async ({ from }: { from: string }) => [
      { key: "WEIGHT", unit: null, days: from === FROM ? start : end },
    ]);
    return loadDirections({
      recordId: "r",
      keys: ["WEIGHT"],
      from: FROM,
      to: TODAY,
      today: TODAY,
      tz: "Europe/Berlin",
      access: {} as TimelineAccess,
    });
  };
  const END = "2026-11-01";

  beforeEach(() => {
    readSeriesDays.mockReset();
  });

  it("names a real change and leaves a small one out", async () => {
    expect(
      (await load(days(FROM, 30, 82), days(END, 30, 80))).get("WEIGHT"),
    ).toBe("down");
    expect((await load(days(FROM, 30, 80), days(END, 30, 80.1))).size).toBe(0);
  });

  it("needs seven measured days on either side", async () => {
    expect((await load(days(FROM, 6, 82), days(END, 30, 80))).size).toBe(0);
    expect((await load(days(FROM, 7, 82), days(END, 7, 80))).size).toBe(1);
  });

  it("names nothing once the value is back where it started", async () => {
    // Three weeks well above, then a week at the start, a hair either side.
    for (const last of [79.9, 80.1]) {
      const back = days(END, 30, 84);
      for (let i = 23; i < 30; i++)
        back.set(shiftDateKey(END, i), { value: last, count: 1 });
      expect((await load(days(FROM, 30, 80), back)).size).toBe(0);
    }
  });

  it("reads a weekly value over a quarter of a year, and only that one", async () => {
    const YEAR = "2025-12-01";
    readSeriesDays.mockImplementation(
      async ({
        keys,
        from,
        to,
      }: {
        keys: string[];
        from: string;
        to: string;
      }) =>
        keys.map((key) => {
          const cells = new Map();
          for (let d = from, i = 0; d <= to; d = shiftDateKey(d, 1), i++) {
            if (key === "WEIGHT" && i % 7 !== 0) continue;
            const early = d < "2026-06-01";
            cells.set(d, { value: early ? 88 : 82, count: 1 });
          }
          return { key, unit: null, days: cells };
        }),
    );
    const out = await loadDirections({
      recordId: "r",
      keys: ["PULSE", "WEIGHT"],
      from: YEAR,
      to: TODAY,
      today: TODAY,
      tz: "Europe/Berlin",
      access: {} as TimelineAccess,
    });
    expect(out.get("WEIGHT")).toBe("down");
    expect(readSeriesDays.mock.calls.map(([a]) => [a.keys, a.from])).toEqual([
      [["PULSE", "WEIGHT"], YEAR],
      [["PULSE", "WEIGHT"], "2026-11-01"],
      [["WEIGHT"], YEAR],
      [["WEIGHT"], "2026-09-01"],
    ]);
  });

  it("is not moved by one wild day", async () => {
    const wild = days(END, 30, 80);
    wild.set(END, { value: 140, count: 1 });
    expect((await load(days(FROM, 30, 80), wild)).size).toBe(0);
  });
});

describe("withDirections", () => {
  it("adds nothing at all to a line without one", () => {
    expect(
      withDirections([{ key: "A" }, { key: "B" }], new Map([["B", "up"]])),
    ).toEqual([{ key: "A" }, { key: "B", direction: "up" }]);
  });
});
