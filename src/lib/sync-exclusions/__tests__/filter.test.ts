import { describe, expect, it, vi } from "vitest";

// The unit setup lets every row through; this file tests the real filter.
vi.unmock("@/lib/sync-exclusions/filter");

const { ruleExcludes, withoutExcludedReadings } = await import("../filter");
type ExclusionReader = import("../filter").ExclusionReader;

const AT = (iso: string) => new Date(iso);

function db(rows: unknown[]) {
  const $queryRawUnsafe = vi.fn(
    async (_query: string, ..._values: unknown[]) => rows,
  );
  return {
    $queryRawUnsafe,
    reader: { $queryRawUnsafe } as unknown as ExclusionReader,
  };
}

describe("ruleExcludes", () => {
  const off = {
    source: "GARMIN",
    type: "VO2_MAX",
    fromAt: null,
    toAt: null,
  } as const;
  const range = {
    source: "GARMIN",
    type: "SLEEP_DURATION",
    fromAt: AT("2026-06-10T00:00:00.000Z"),
    toAt: AT("2026-06-12T23:59:59.999Z"),
  } as const;

  it("keeps every reading of a metric switched off out", () => {
    expect(
      ruleExcludes(off, {
        source: "GARMIN",
        type: "VO2_MAX",
        measuredAt: AT("2001-01-01T00:00:00.000Z"),
      }),
    ).toBe(true);
  });

  it("matches a range inclusively at both ends, and nothing outside it", () => {
    const at = (iso: string) => ({
      source: "GARMIN",
      type: "SLEEP_DURATION",
      measuredAt: AT(iso),
    });
    expect(ruleExcludes(range, at("2026-06-10T00:00:00.000Z"))).toBe(true);
    expect(ruleExcludes(range, at("2026-06-12T23:59:59.999Z"))).toBe(true);
    expect(ruleExcludes(range, at("2026-06-09T23:59:59.999Z"))).toBe(false);
    expect(ruleExcludes(range, at("2026-06-13T00:00:00.000Z"))).toBe(false);
  });

  it("never matches another source or another metric", () => {
    const measuredAt = AT("2026-06-11T03:00:00.000Z");
    expect(
      ruleExcludes(range, {
        source: "OURA",
        type: "SLEEP_DURATION",
        measuredAt,
      }),
    ).toBe(false);
    expect(
      ruleExcludes(range, { source: "GARMIN", type: "PULSE", measuredAt }),
    ).toBe(false);
  });
});

describe("withoutExcludedReadings", () => {
  it("drops the matching rows of their own account only, keeping the order", async () => {
    const client = db([
      {
        user_id: "u1",
        source: "GARMIN",
        type: "VO2_MAX",
        from_at: null,
        to_at: null,
      },
    ]);
    const rows = [
      {
        userId: "u1",
        source: "GARMIN",
        type: "VO2_MAX",
        measuredAt: AT("2026-06-01T00:00:00.000Z"),
      },
      {
        userId: "u1",
        source: "GARMIN",
        type: "PULSE",
        measuredAt: AT("2026-06-01T00:00:00.000Z"),
      },
      {
        userId: "u2",
        source: "GARMIN",
        type: "VO2_MAX",
        measuredAt: AT("2026-06-01T00:00:00.000Z"),
      },
    ];

    const { kept, excluded } = await withoutExcludedReadings(
      client.reader,
      rows,
      (r) => r,
    );

    expect(kept).toEqual([rows[1], rows[2]]);
    expect([...excluded]).toEqual([0]);
    // One read for the batch, its accounts bound as a parameter.
    expect(client.$queryRawUnsafe).toHaveBeenCalledTimes(1);
    expect(client.$queryRawUnsafe.mock.calls[0]).toContainEqual(["u1", "u2"]);
  });

  it("reads nothing for an empty write", async () => {
    const client = db([]);
    expect(await withoutExcludedReadings(client.reader, [], (r) => r)).toEqual({
      kept: [],
      excluded: new Set(),
    });
    expect(client.$queryRawUnsafe).not.toHaveBeenCalled();
  });
});
