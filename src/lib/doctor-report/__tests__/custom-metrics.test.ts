import { beforeEach, describe, expect, it, vi } from "vitest";

const { findMany } = vi.hoisted(() => ({ findMany: vi.fn() }));
vi.mock("@/lib/db", () => ({ prisma: { customMetric: { findMany } } }));

import { loadReportCustomMetrics } from "../custom-metrics";

const START = new Date("2026-01-01T00:00:00.000Z");
const END = new Date("2026-03-01T00:00:00.000Z");
const measuredAt = new Date("2026-02-01T08:00:00.000Z");

const metric = (
  name: string,
  unit: string,
  entries: Array<{ value: number; unit: string }>,
) => ({
  id: name,
  name,
  unit,
  decimals: null,
  entries: entries.map((entry) => ({ ...entry, measuredAt })),
});

const load = () => loadReportCustomMetrics("u1", START, END);

beforeEach(() => findMany.mockReset());

describe("the person's own metrics on the report", () => {
  it("keeps every entry when the unit was only respelled", async () => {
    findMany.mockResolvedValue([
      metric("Grip", "KG", [
        { value: 40, unit: "kg" },
        { value: 42, unit: " k g" },
      ]),
    ]);
    const report = await load();
    expect(report.customMetrics).toMatchObject([
      { count: 2, min: 40, max: 42 },
    ]);
    expect(report.customMetricsOtherUnit).toBeNull();
  });

  it("counts the entries in another unit, also when none is left", async () => {
    findMany.mockResolvedValue([
      metric("Grip", "kg", [
        { value: 90, unit: "lb" },
        { value: 42, unit: "kg" },
      ]),
      metric("Water", "ml", [{ value: 1, unit: "l" }]),
    ]);
    const report = await load();
    expect(report.customMetrics).toMatchObject([{ name: "Grip", count: 1 }]);
    expect(report.customMetricsOtherUnit).toEqual([
      { name: "Grip", count: 1 },
      { name: "Water", count: 1 },
    ]);
  });

  it("stands a period with more entries than a call takes arguments", async () => {
    findMany.mockResolvedValue([
      metric(
        "Heartbeat",
        "bpm",
        Array.from({ length: 300_000 }, (_, i) => ({ value: i, unit: "bpm" })),
      ),
    ]);
    expect((await load()).customMetrics).toMatchObject([
      { min: 0, max: 299_999, count: 300_000 },
    ]);
  });

  it("reads the entries by record, so the index serves them", async () => {
    findMany.mockResolvedValue([]);
    await load();
    const [args] = findMany.mock.calls[0];
    expect(args.select.entries.where).toMatchObject({
      userId: "u1",
      deletedAt: null,
    });
  });
});
