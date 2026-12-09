import { describe, expect, it } from "vitest";

import type { MeasurementType } from "@/generated/prisma/client";

import {
  keepOneExternalWriterPerDay,
  type ExternalWriterRow,
} from "../cumulative-day-sum";
import { oneExternalWriterPerDayText } from "@/lib/analytics/source-rank-sql";

const day = (d: Date) => d.toISOString().slice(0, 10);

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
    measuredAt: new Date(at),
    value,
    ...extra,
  };
}

const sum = (rows: ExternalWriterRow[]) =>
  rows.reduce((t, r) => t + (r.value ?? 0), 0);

describe("keepOneExternalWriterPerDay", () => {
  it("keeps the token with the larger day total", () => {
    const rows = [
      row(3000, "2026-11-10T08:00:00Z", "tok-a"),
      row(4000, "2026-11-10T09:00:00Z", "tok-b"),
      row(3000, "2026-11-10T12:00:00Z", "tok-a"),
      row(3500, "2026-11-10T17:00:00Z", "tok-b"),
    ];
    expect(sum(keepOneExternalWriterPerDay(rows, day))).toBe(7500);
  });

  it("breaks a tie on the smaller token id", () => {
    const rows = [
      row(5000, "2026-11-10T08:00:00Z", "tok-b"),
      row(5000, "2026-11-10T09:00:00Z", "tok-a"),
    ];
    const kept = keepOneExternalWriterPerDay(rows, day);
    expect(kept.map((r) => r.ingestTokenId)).toEqual(["tok-a"]);
  });

  it("picks per day, so each day keeps its own writer", () => {
    const rows = [
      row(100, "2026-11-10T08:00:00Z", "tok-a"),
      row(50, "2026-11-10T09:00:00Z", "tok-b"),
      row(10, "2026-11-11T08:00:00Z", "tok-a"),
      row(90, "2026-11-11T09:00:00Z", "tok-b"),
    ];
    expect(keepOneExternalWriterPerDay(rows, day).map((r) => r.value)).toEqual([
      100, 90,
    ]);
  });

  it("leaves rows without a token, other sources and non-sum types alone", () => {
    const rows = [
      row(3000, "2026-11-10T08:00:00Z", "tok-a"),
      row(1000, "2026-11-10T09:00:00Z", "tok-b"),
      row(500, "2026-11-10T10:00:00Z", null),
      row(800, "2026-11-10T11:00:00Z", null, { source: "APPLE_HEALTH" }),
      row(60, "2026-11-10T12:00:00Z", "tok-b", {
        type: "PULSE" as MeasurementType,
      }),
    ];
    expect(keepOneExternalWriterPerDay(rows, day).map((r) => r.value)).toEqual([
      3000, 500, 800, 60,
    ]);
  });

  it("returns one writer's rows unchanged", () => {
    const rows = [
      row(3000, "2026-11-10T08:00:00Z", "tok-a"),
      row(2500, "2026-11-10T12:00:00Z", "tok-a"),
    ];
    expect(keepOneExternalWriterPerDay(rows, day)).toEqual(rows);
  });
});

describe("oneExternalWriterPerDayText", () => {
  it("reuses the reader's day and scope and binds nothing", () => {
    const text = oneExternalWriterPerDayText({
      alias: "m",
      day: `date_trunc('day', m."measured_at")`,
      scope: `m."user_id" = $1`,
    });
    expect(text).toContain(`FROM measurements m`);
    expect(text).toContain(`m."user_id" = $1`);
    expect(text.match(/date_trunc\('day', m."measured_at"\)/g)).toHaveLength(2);
    expect(text).toContain(`'ACTIVITY_STEPS'::"measurement_type"`);
  });

  it("refuses an alias that is not a plain name", () => {
    expect(() =>
      oneExternalWriterPerDayText({ alias: "m; DROP", day: "x", scope: "y" }),
    ).toThrow();
  });
});
