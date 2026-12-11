import { describe, expect, it } from "vitest";

import type { MeasurementType } from "@/generated/prisma/client";
import { oneExternalWriterPerHourText } from "@/lib/analytics/source-rank-sql";

import { userDayKey } from "@/lib/tz/format";
import { localDayWindow } from "@/lib/tz/local-day";

import {
  keepOneExternalWriterPerHour,
  type ExternalWriterRow,
} from "../cumulative-day-sum";

function row(
  value: number,
  at: string,
  ingestTokenId: string | null,
  extra: Partial<ExternalWriterRow> = {},
): ExternalWriterRow {
  return {
    type: "ACTIVITY_STEPS",
    source: "EXTERNAL",
    ingestTokenId,
    externalId: null,
    measuredAt: new Date(at),
    value,
    ...extra,
  };
}

const utcDay = (d: Date) => userDayKey(d, "UTC");

const sum = (rows: ExternalWriterRow[]) =>
  rows.reduce((t, r) => t + (r.value ?? 0), 0);

/** One sample per hour from `from` to `to` (exclusive), UTC. */
function hourly(token: string, from: number, to: number, value: number) {
  const out: ExternalWriterRow[] = [];
  for (let h = from; h < to; h++) {
    const hh = String(h).padStart(2, "0");
    out.push(row(value, `2026-11-10T${hh}:15:00Z`, token));
  }
  return out;
}

describe("keepOneExternalWriterPerHour", () => {
  it("adds up a handover day: each token's own hours count", () => {
    // Bridge A until noon, bridge B from noon: 5000 + 6000.
    const rows = [
      ...hourly("tok-a", 0, 12, 5000 / 12),
      ...hourly("tok-b", 12, 24, 6000 / 12),
    ];
    expect(sum(keepOneExternalWriterPerHour(rows, utcDay))).toBeCloseTo(
      11000,
      6,
    );
  });

  it("keeps one token where both cover the same hours", () => {
    const rows = [
      ...hourly("tok-a", 0, 24, 400),
      ...hourly("tok-b", 0, 24, 350),
    ];
    expect(sum(keepOneExternalWriterPerHour(rows, utcDay))).toBe(24 * 400);
  });

  it("decides each hour on its own when the tokens overlap part of the day", () => {
    // A 06-18 at 300/h, B 12-24 at 400/h: A alone 06-12, B wins 12-18, B alone 18-24.
    const rows = [
      ...hourly("tok-a", 6, 18, 300),
      ...hourly("tok-b", 12, 24, 400),
    ];
    expect(sum(keepOneExternalWriterPerHour(rows, utcDay))).toBe(
      6 * 300 + 12 * 400,
    );
  });

  it("lets a whole-day total compete with the day, never add to another token's hours", () => {
    // A sends the day as one stats row (10 000), B 24 hourly samples of 400.
    const dayTotal = row(10_000, "2026-11-10T00:00:00Z", "tok-a", {
      externalId: "stats:HKQuantityTypeIdentifierStepCount:2026-11-10",
    });
    const rows = [dayTotal, ...hourly("tok-b", 0, 24, 400)];
    expect(sum(keepOneExternalWriterPerHour(rows, utcDay))).toBe(10_000);
  });

  it("keeps the hourly writers together when they carry more than the day total", () => {
    // Handover hours from B and C (12 x 500 each) beat A's day total of 9 000.
    const rows = [
      row(9_000, "2026-11-10T12:00:00Z", "tok-a", {
        externalId: "stats:HKQuantityTypeIdentifierStepCount:2026-11-10",
      }),
      ...hourly("tok-b", 0, 12, 500),
      ...hourly("tok-c", 12, 24, 500),
    ];
    const kept = keepOneExternalWriterPerHour(rows, utcDay);
    expect(sum(kept)).toBe(12_000);
    expect(kept.some((r) => r.ingestTokenId === "tok-a")).toBe(false);
  });

  it("treats an hourly stats aggregate as hourly, not as a day total", () => {
    const rows = [
      row(400, "2026-11-10T08:00:00Z", "tok-a", {
        externalId: "stats:HKQuantityTypeIdentifierStepCount:2026-11-10T08",
      }),
      row(300, "2026-11-10T09:00:00Z", "tok-b"),
    ];
    expect(sum(keepOneExternalWriterPerHour(rows, utcDay))).toBe(700);
  });

  describe("the day of a day total is the local day it names", () => {
    /** One sample per local hour of `date` in `tz`, at half past. */
    function localHours(
      tz: string,
      date: string,
      token: string,
      value: number,
    ) {
      const { dayStart, dayEnd } = localDayWindow(date, tz);
      const out: ExternalWriterRow[] = [];
      for (let t = dayStart.getTime(); t < dayEnd.getTime(); t += 3_600_000) {
        out.push(row(value, new Date(t + 1_800_000).toISOString(), token));
      }
      return out;
    }
    /** A day total stored at the end of its local day, as a phone sends it. */
    function dayTotal(tz: string, date: string, token: string, value: number) {
      // The last minute of the local day; west of UTC the next UTC day.
      const { dayEnd } = localDayWindow(date, tz);
      return row(
        value,
        new Date(dayEnd.getTime() - 60_000).toISOString(),
        token,
        {
          externalId: `stats:HKQuantityTypeIdentifierStepCount:${date}`,
        },
      );
    }
    const pick = (rows: ExternalWriterRow[], tz: string) =>
      keepOneExternalWriterPerHour(rows, (d) => userDayKey(d, tz));
    const total = (rows: ExternalWriterRow[], tz: string, date: string) =>
      sum(
        rows.filter(
          (r) =>
            (r.externalId?.endsWith(date) ?? false) ||
            (r.externalId === null && userDayKey(r.measuredAt, tz) === date),
        ),
      );

    it.each([
      ["UTC+1", "Europe/Berlin"],
      ["UTC-8", "America/Los_Angeles"],
    ])(
      "%s: the day total meets that local day's hours, the next day stays hourly",
      (_label, tz) => {
        const rows = [
          dayTotal(tz, "2026-11-10", "tok-a", 10_000),
          ...localHours(tz, "2026-11-10", "tok-b", 400),
          // The next local day has no day total and keeps all of B's hours.
          ...localHours(tz, "2026-11-11", "tok-b", 300),
        ];
        expect(localHours(tz, "2026-11-10", "tok-b", 400)).toHaveLength(24);
        const kept = pick(rows, tz);
        expect(total(kept, tz, "2026-11-10")).toBe(10_000);
        expect(total(kept, tz, "2026-11-11")).toBe(24 * 300);
      },
    );

    it("counts all 25 hours of a fall-back day against the day total", () => {
      const tz = "Europe/Berlin";
      const hours = localHours(tz, "2026-10-25", "tok-b", 400);
      expect(hours).toHaveLength(25);
      // 25 x 400 = 10 000 beats a 9 800 day total; 24 hours would not.
      const kept = pick(
        [dayTotal(tz, "2026-10-25", "tok-a", 9_800), ...hours],
        tz,
      );
      expect(sum(kept)).toBe(10_000);
    });
  });

  it("breaks a tie on the smaller token id", () => {
    const rows = [
      row(500, "2026-11-10T08:10:00Z", "tok-b"),
      row(500, "2026-11-10T08:20:00Z", "tok-a"),
    ];
    const kept = keepOneExternalWriterPerHour(rows, utcDay);
    expect(kept.map((r) => r.ingestTokenId)).toEqual(["tok-a"]);
  });

  it("leaves rows without a token, other sources and non-sum types alone", () => {
    const rows = [
      row(3000, "2026-11-10T08:00:00Z", "tok-a"),
      row(1000, "2026-11-10T08:30:00Z", "tok-b"),
      row(500, "2026-11-10T08:40:00Z", null),
      row(800, "2026-11-10T08:50:00Z", null, { source: "APPLE_HEALTH" }),
      row(60, "2026-11-10T08:55:00Z", "tok-b", {
        type: "PULSE" as MeasurementType,
      }),
    ];
    expect(
      keepOneExternalWriterPerHour(rows, utcDay).map((r) => r.value),
    ).toEqual([3000, 500, 800, 60]);
  });

  it("returns one writer's rows unchanged", () => {
    const rows = [
      row(3000, "2026-11-10T08:00:00Z", "tok-a"),
      row(2500, "2026-11-10T12:00:00Z", "tok-a"),
    ];
    expect(keepOneExternalWriterPerHour(rows, utcDay)).toEqual(rows);
  });
});

describe("oneExternalWriterPerHourText", () => {
  it("picks per hour over the reader's scope and binds nothing", () => {
    const text = oneExternalWriterPerHourText({
      alias: "m",
      scope: `m."user_id" = $1`,
    });
    expect(text).toContain(`FROM measurements m`);
    expect(text).toContain(`m."user_id" = $1`);
    expect(text.match(/date_trunc\('hour', m."measured_at"\)/g)).toHaveLength(
      2,
    );
    expect(text).toContain(`'ACTIVITY_STEPS'::"measurement_type"`);
  });

  it("is a no-op for reads of types that are not day sums", () => {
    expect(
      oneExternalWriterPerHourText({
        alias: "m",
        scope: "TRUE",
        types: ["PULSE"],
      }),
    ).toBe("TRUE");
  });

  it("refuses an alias that is not a plain name", () => {
    expect(() =>
      oneExternalWriterPerHourText({ alias: "m; DROP", scope: "y" }),
    ).toThrow();
  });
});
