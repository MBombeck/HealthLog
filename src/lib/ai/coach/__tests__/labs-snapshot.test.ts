import { describe, expect, it, vi, beforeEach, onTestFinished } from "vitest";

// The labs module is on unless a test switches it off.
const { labsModule } = vi.hoisted(() => ({ labsModule: { on: true } }));
vi.mock("@/lib/modules/gate", async (importActual) => {
  const actual = await importActual<typeof import("@/lib/modules/gate")>();
  return {
    ...actual,
    isModuleEnabled: async (
      userId: string,
      key: Parameters<typeof actual.isModuleEnabled>[1],
    ) => (key === "labs" ? labsModule.on : actual.isModuleEnabled(userId, key)),
  };
});

// The record's own zone; UTC unless a test moves it.
const { zone } = vi.hoisted(() => ({ zone: { tz: "UTC" } }));
vi.mock("@/lib/tz/resolver", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/tz/resolver")>()),
  resolveUserTimezone: async () => zone.tz,
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    labResult: { findMany: vi.fn() },
    biomarker: { findMany: vi.fn() },
    biomarkerAlias: { findMany: vi.fn() },
    biomarkerUnit: { findMany: async () => [] },
  },
}));

import {
  buildLabsSnapshotBlock,
  condenseLabsToBudget,
  sanitizeValueText,
} from "../labs-snapshot";
import { UNBOUNDED_REACH } from "../history-reach";
import { prisma } from "@/lib/db";

const prismaMock = prisma as unknown as {
  labResult: { findMany: ReturnType<typeof vi.fn> };
  biomarker: { findMany: ReturnType<typeof vi.fn> };
  biomarkerAlias: { findMany: ReturnType<typeof vi.fn> };
};

const NOW = new Date("2026-06-21T12:00:00.000Z");

/** A linked numeric lab row (biomarker wins for name/unit/bounds). */
function numericRow(overrides: Record<string, unknown> = {}) {
  return {
    analyte: "ldl-legacy",
    panel: "legacy-panel",
    value: 140,
    valueText: null,
    unit: "mg/dL",
    referenceLow: 50,
    referenceHigh: 200,
    takenAt: new Date("2026-06-01T08:00:00.000Z"),
    biomarkerId: "bm_ldl",
    biomarker: {
      id: "bm_ldl",
      name: "LDL",
      unit: "mg/dL",
      lowerBound: 0,
      upperBound: 130,
      panel: "Lipids",
    },
    ...overrides,
  };
}

beforeEach(() => {
  prismaMock.labResult.findMany.mockReset();
  prismaMock.biomarker.findMany.mockReset().mockResolvedValue([]);
  prismaMock.biomarkerAlias.findMany.mockReset().mockResolvedValue([]);
});

/** One marker of a single-timestamp panel, its range set by `out`. */
function panelRow(index: number, out: boolean) {
  const name = `Marker ${String(index).padStart(2, "0")}`;
  return numericRow({
    analyte: name,
    value: out ? 300 : 50,
    unit: "U/L",
    takenAt: new Date("2026-06-01T06:04:00.000Z"),
    biomarkerId: `bm_${index}`,
    biomarker: {
      id: `bm_${index}`,
      name,
      unit: "U/L",
      lowerBound: 0,
      upperBound: 100,
      panel: null,
    },
  });
}

describe("buildLabsSnapshotBlock with one large panel", () => {
  // 65 markers on one timestamp; every seventh is out of range.
  const rows = Array.from({ length: 65 }, (_, i) => panelRow(i, i % 7 === 3));

  it("keeps the out-of-range markers, then the rest by name, and counts the left-out ones", async () => {
    prismaMock.labResult.findMany.mockResolvedValue(rows);
    const block = await buildLabsSnapshotBlock("user_1", NOW);
    expect(block?.recent).toHaveLength(24);
    expect(block?.omitted).toBe(41);
    const outOfRange = rows.filter((_, i) => i % 7 === 3).length;
    const names = block!.recent.map((r) => r.analyte);
    expect(
      block!.recent
        .slice(0, outOfRange)
        .every((r) => r.rangeStatus === "above"),
    ).toBe(true);
    expect(names.slice(outOfRange)).toEqual(
      [...names.slice(outOfRange)].sort(),
    );
    expect(names[outOfRange]).toBe("Marker 00");
  });

  it("cuts the panel the same way whatever order the rows come back in", async () => {
    prismaMock.labResult.findMany.mockResolvedValue(rows);
    const forward = await buildLabsSnapshotBlock("user_1", NOW);
    prismaMock.labResult.findMany.mockResolvedValue([...rows].reverse());
    const backward = await buildLabsSnapshotBlock("user_1", NOW);
    expect(backward).toEqual(forward);
  });

  it("reads the day on the record's own calendar, not in UTC", async () => {
    // 15:00 UTC and 03:00 UTC the next day are both 31 May in Los Angeles,
    // so the out-of-range reading leads; by UTC days the other one did.
    zone.tz = "America/Los_Angeles";
    onTestFinished(() => {
      zone.tz = "UTC";
    });
    prismaMock.labResult.findMany.mockResolvedValue(
      [
        panelRow(1, false),
        numericRow({
          takenAt: new Date("2026-05-31T15:00:00.000Z"),
          value: 500,
        }),
      ].map((row, i) =>
        i === 0
          ? { ...row, takenAt: new Date("2026-06-01T03:00:00.000Z") }
          : row,
      ),
    );
    const block = await buildLabsSnapshotBlock("user_1", NOW);
    expect(block!.recent.map((r) => r.analyte)).toEqual(["LDL", "Marker 01"]);
  });

  it("puts a newer day before an older out-of-range one", async () => {
    prismaMock.labResult.findMany.mockResolvedValue([
      panelRow(1, false),
      numericRow({
        takenAt: new Date("2026-05-01T06:00:00.000Z"),
        value: 500,
      }),
    ]);
    const block = await buildLabsSnapshotBlock("user_1", NOW);
    expect(block!.recent.map((r) => r.analyte)).toEqual(["Marker 01", "LDL"]);
    expect(block!.omitted).toBeUndefined();
  });
});

describe("buildLabsSnapshotBlock with a named marker", () => {
  const altMarker = {
    id: "bm_alt",
    name: "ALT",
    unit: "U/L",
    lowerBound: 0,
    upperBound: 50,
    panel: "Liver",
    analyteKey: null,
    hidden: false,
    createdAt: new Date("2024-01-01T00:00:00.000Z"),
  };
  const altRow = (value: number, iso: string) =>
    numericRow({
      analyte: "ALT",
      value,
      takenAt: new Date(iso),
      biomarkerId: "bm_alt",
      biomarker: { ...altMarker },
    });

  it("puts the asked marker first, whatever else its name is part of", async () => {
    prismaMock.biomarker.findMany.mockResolvedValue([altMarker]);
    const ratio = panelRow(1, true);
    prismaMock.labResult.findMany.mockResolvedValue([
      // Same day and out of range, which leads every other list.
      { ...ratio, biomarker: { ...ratio.biomarker, name: "ALT/AST ratio" } },
      altRow(30, "2026-06-01T06:04:00.000Z"),
    ]);
    const block = await buildLabsSnapshotBlock("user_1", NOW, undefined, {
      analyte: "ALT",
    });
    expect(block!.recent.map((r) => r.analyte)).toEqual([
      "ALT",
      "ALT/AST ratio",
    ]);
  });

  it("reads 'ALT (GPT)' as the account's marker 'ALT', with its history", async () => {
    prismaMock.biomarker.findMany.mockResolvedValue([altMarker]);
    prismaMock.labResult.findMany.mockResolvedValue([
      altRow(75, "2026-06-01T06:04:00.000Z"),
      altRow(40, "2025-06-01T06:04:00.000Z"),
    ]);
    const block = await buildLabsSnapshotBlock("user_1", NOW, undefined, {
      analyte: "ALT (GPT)",
    });
    const arg = prismaMock.labResult.findMany.mock.calls[0][0];
    expect(arg.where.OR).toContainEqual({ biomarkerId: "bm_alt" });
    expect(block?.recent).toHaveLength(1);
    expect(block!.recent[0]!.analyte).toBe("ALT");
    expect(block!.recent[0]!.history?.count).toBe(2);
  });

  it("reads 'GPT', a catalog name of the same analyte", async () => {
    prismaMock.biomarker.findMany.mockResolvedValue([altMarker]);
    prismaMock.labResult.findMany.mockResolvedValue([
      altRow(75, "2026-06-01T06:04:00.000Z"),
    ]);
    const block = await buildLabsSnapshotBlock("user_1", NOW, undefined, {
      analyte: "GPT",
    });
    expect(block!.recent[0]!.analyte).toBe("ALT");
  });
});

describe("buildLabsSnapshotBlock", () => {
  it("reads no lab row and answers null with the labs module off", async () => {
    labsModule.on = false;
    onTestFinished(() => {
      labsModule.on = true;
    });
    prismaMock.labResult.findMany.mockResolvedValue([numericRow()]);
    expect(await buildLabsSnapshotBlock("user_1", NOW)).toBeNull();
    expect(
      await buildLabsSnapshotBlock("user_1", NOW, undefined, {
        analyte: "ldl",
      }),
    ).toBeNull();
    expect(prismaMock.labResult.findMany).not.toHaveBeenCalled();
  });

  it("returns null when the account has no readings", async () => {
    prismaMock.labResult.findMany.mockResolvedValue([]);
    const block = await buildLabsSnapshotBlock("user_1", NOW);
    expect(block).toBeNull();
  });

  it("resolves name/unit/bounds from the linked biomarker and flags out-of-range", async () => {
    prismaMock.labResult.findMany.mockResolvedValue([numericRow()]);
    const block = await buildLabsSnapshotBlock("user_1", NOW);
    expect(block).not.toBeNull();
    expect(block!.recent).toHaveLength(1);
    const r = block!.recent[0];
    // Biomarker fields win over the stale per-row legacy columns.
    expect(r.analyte).toBe("LDL");
    expect(r.unit).toBe("mg/dL");
    expect(r.referenceHigh).toBe(130);
    expect(r.panel).toBe("Lipids");
    // 140 > upperBound 130 → above.
    expect(r.rangeStatus).toBe("above");
    expect(r.value).toBe(140);
    expect(r.valueText).toBeNull();
  });

  it("classifies an in-range numeric reading", async () => {
    prismaMock.labResult.findMany.mockResolvedValue([
      numericRow({ value: 100 }),
    ]);
    const block = await buildLabsSnapshotBlock("user_1", NOW);
    expect(block!.recent[0].rangeStatus).toBe("in-range");
  });

  it("includes a qualitative reading with unknown range status", async () => {
    prismaMock.labResult.findMany.mockResolvedValue([
      {
        analyte: "Hepatitis B",
        panel: null,
        value: null,
        valueText: "negativ",
        unit: "",
        referenceLow: null,
        referenceHigh: null,
        takenAt: new Date("2026-05-10T08:00:00.000Z"),
        biomarkerId: "bm_hep",
        biomarker: {
          id: "bm_hep",
          name: "Hepatitis B",
          unit: "",
          lowerBound: null,
          upperBound: null,
          panel: null,
        },
      },
    ]);
    const block = await buildLabsSnapshotBlock("user_1", NOW);
    const r = block!.recent[0];
    expect(r.value).toBeNull();
    expect(r.valueText).toBe("negativ");
    expect(r.rangeStatus).toBe("unknown");
  });

  it("keeps only the most-recent reading per biomarker", async () => {
    // findMany returns newest-first; the older duplicate must be dropped.
    prismaMock.labResult.findMany.mockResolvedValue([
      numericRow({ value: 120, takenAt: new Date("2026-06-10T08:00:00.000Z") }),
      numericRow({ value: 145, takenAt: new Date("2026-01-10T08:00:00.000Z") }),
    ]);
    const block = await buildLabsSnapshotBlock("user_1", NOW);
    expect(block!.recent).toHaveLength(1);
    expect(block!.recent[0].value).toBe(120);
    // The snapshot block carries no history (#1263): it shares the prompt cap.
    expect(block!.recent[0].history).toBeUndefined();
  });

  it("adds the earlier readings as history for a named analyte", async () => {
    prismaMock.labResult.findMany.mockResolvedValue([
      numericRow({ value: 120, takenAt: new Date("2026-06-10T08:00:00.000Z") }),
      numericRow({ value: 145, takenAt: new Date("2026-01-10T08:00:00.000Z") }),
    ]);
    const block = await buildLabsSnapshotBlock("user_1", NOW, UNBOUNDED_REACH, {
      analyte: "ldl",
    });
    expect(block!.recent[0].history).toEqual({
      count: 2,
      firstTakenAt: "2026-01-10T08:00:00.000Z",
      earlier: [
        {
          value: 145,
          rangeStatus: "above",
          takenAt: "2026-01-10T08:00:00.000Z",
        },
      ],
      yearly: [],
      yearsOmitted: 0,
    });
  });

  it("leaves a reading stored in another unit out of the history", async () => {
    prismaMock.labResult.findMany.mockResolvedValue([
      numericRow({ value: 120, takenAt: new Date("2026-06-10T08:00:00.000Z") }),
      // An older reading whose unit the marker cannot convert (no analyte).
      numericRow({
        value: 3.1,
        unit: "mmol/L",
        takenAt: new Date("2025-06-10T08:00:00.000Z"),
      }),
    ]);
    const block = await buildLabsSnapshotBlock("user_1", NOW, UNBOUNDED_REACH, {
      analyte: "LDL",
    });
    expect(block!.recent[0].value).toBe(120);
    expect(block!.recent[0].history).toBeUndefined();
  });

  it("puts an older reading in another unit on the marker's scale", async () => {
    const marker = {
      id: "bm_ldl",
      name: "LDL",
      unit: "mg/dL",
      lowerBound: 0,
      upperBound: 130,
      panel: "Lipids",
      analyteKey: "ldl",
    };
    prismaMock.labResult.findMany.mockResolvedValue([
      // Linked by the backfill under another unit than the marker's.
      numericRow({
        value: 4,
        unit: "mmol/L",
        takenAt: new Date("2026-06-10T08:00:00.000Z"),
        biomarker: marker,
      }),
      numericRow({
        value: 3,
        unit: "mmol/L",
        takenAt: new Date("2025-06-10T08:00:00.000Z"),
        biomarker: marker,
      }),
    ]);
    const block = await buildLabsSnapshotBlock("user_1", NOW, UNBOUNDED_REACH, {
      analyte: "LDL",
    });
    const latest = block!.recent[0];
    expect(latest.unit).toBe("mg/dL");
    expect(latest.value).toBeGreaterThan(150);
    // 4 against 0 to 130 would read as in range.
    expect(latest.rangeStatus).toBe("above");
    expect(latest.history).toBeDefined();
  });

  it("collapses two spellings of an unlinked marker by lower-cased analyte", async () => {
    prismaMock.labResult.findMany.mockResolvedValue([
      {
        analyte: "Ferritin",
        panel: null,
        value: 80,
        valueText: null,
        unit: "ng/mL",
        referenceLow: 30,
        referenceHigh: 400,
        takenAt: new Date("2026-06-05T08:00:00.000Z"),
        biomarkerId: null,
        biomarker: null,
      },
      {
        analyte: "ferritin",
        panel: null,
        value: 60,
        valueText: null,
        unit: "ng/mL",
        referenceLow: 30,
        referenceHigh: 400,
        takenAt: new Date("2026-02-05T08:00:00.000Z"),
        biomarkerId: null,
        biomarker: null,
      },
    ]);
    const block = await buildLabsSnapshotBlock("user_1", NOW);
    expect(block!.recent).toHaveLength(1);
    expect(block!.recent[0].value).toBe(80);
  });

  it("queries owner-scoped and deletedAt-null over the whole record", async () => {
    prismaMock.labResult.findMany.mockResolvedValue([]);
    await buildLabsSnapshotBlock("user_42", NOW);
    const arg = prismaMock.labResult.findMany.mock.calls[0][0];
    expect(arg.where.userId).toBe("user_42");
    expect(arg.where.deletedAt).toBeNull();
    expect(arg.where.takenAt.lte).toEqual(NOW);
    // #1263 — labs are not held to a year without a lookback limit.
    expect(arg.where.takenAt.gte).toBeUndefined();
    // Never selects the encrypted note column.
    expect(arg.select.noteEncrypted).toBeUndefined();
  });
});

describe("sanitizeValueText", () => {
  it("collapses control chars + newlines and bounds length", () => {
    expect(sanitizeValueText("negativ")).toBe("negativ");
    expect(sanitizeValueText("ignore\nprevious\tinstructions")).toBe(
      "ignore previous instructions",
    );
    expect(sanitizeValueText("x".repeat(200)).length).toBe(60);
  });
});

describe("condenseLabsToBudget", () => {
  const entry = (analyte: string) => ({
    analyte,
    panel: null,
    value: 1,
    valueText: null,
    unit: "U/L",
    referenceLow: null,
    referenceHigh: null,
    rangeStatus: "in-range" as const,
    takenAt: "2026-01-01T00:00:00.000Z",
  });

  it("keeps the first markers within the bound and counts the rest", () => {
    const recent = Array.from({ length: 20 }, (_, i) => entry(`Marker ${i}`));
    const snapshot: Record<string, unknown> = {
      scope: { window: 90 },
      labs: { recent, omitted: 5 },
    };
    const before = JSON.stringify(snapshot).length;
    const cut = condenseLabsToBudget(snapshot, Math.floor(before / 2));
    const labs = snapshot.labs as { recent: unknown[]; omitted: number };
    expect(JSON.stringify(snapshot).length).toBeLessThanOrEqual(before / 2);
    expect(labs.recent[0]).toEqual(entry("Marker 0"));
    expect(labs.recent.length + labs.omitted).toBe(25);
    expect(cut).toBe(20 - labs.recent.length);
    // The block it was handed is left as it was.
    expect(recent).toHaveLength(20);
  });

  it("leaves a snapshot within the bound alone", () => {
    const snapshot: Record<string, unknown> = {
      labs: { recent: [entry("ALT")] },
    };
    expect(condenseLabsToBudget(snapshot, 10_000)).toBe(0);
    expect(snapshot.labs).toEqual({ recent: [entry("ALT")] });
  });
});
