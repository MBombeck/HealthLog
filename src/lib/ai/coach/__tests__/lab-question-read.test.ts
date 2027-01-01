/**
 * A Coach turn without tools reads the markers a question names. It checks
 * the labs module once: the block it builds is read behind that same check,
 * not behind a second one.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const gate = vi.hoisted(() => ({ isModuleEnabled: vi.fn(async () => true) }));
const db = vi.hoisted(() => ({
  prisma: {
    biomarker: { findMany: vi.fn(async (): Promise<unknown[]> => []) },
    biomarkerAlias: { findMany: vi.fn(async () => []) },
    labResult: { findMany: vi.fn(async () => []) },
  },
}));

vi.mock("@/lib/modules/gate", () => gate);
vi.mock("@/lib/db", () => db);

import { UNBOUNDED_REACH } from "../history-reach";
import { readLabsNamedIn } from "../lab-question-match";
import type { IndexedMarker } from "@/lib/labs/biomarker-resolve";

beforeEach(() => {
  vi.clearAllMocks();
  const markers: IndexedMarker[] = [
    {
      id: "alt",
      name: "ALT (GPT)",
      unit: "U/L",
      lowerBound: null,
      upperBound: null,
      panel: null,
      analyteKey: null,
      hidden: false,
      units: [],
      createdAt: new Date("2024-01-01T00:00:00.000Z"),
      unitChangedAt: null,
    },
  ];
  db.prisma.biomarker.findMany.mockResolvedValue(markers);
});

describe("readLabsNamedIn", () => {
  it("checks the labs module once per question", async () => {
    await readLabsNamedIn("u1", "What is my ALT history?", UNBOUNDED_REACH);
    expect(db.prisma.labResult.findMany).toHaveBeenCalledTimes(1);
    expect(gate.isModuleEnabled).toHaveBeenCalledTimes(1);
  });

  it("reads nothing when the labs module is off", async () => {
    gate.isModuleEnabled.mockResolvedValueOnce(false);
    expect(
      await readLabsNamedIn("u1", "What is my ALT history?", UNBOUNDED_REACH),
    ).toBeNull();
    expect(db.prisma.labResult.findMany).not.toHaveBeenCalled();
    // The module is asked before the marker index: with labs off, a Coach
    // turn reads no index at all.
    expect(db.prisma.biomarker.findMany).not.toHaveBeenCalled();
  });

  it("asks the module once even when the question names no marker", async () => {
    await readLabsNamedIn("u1", "How did I sleep?", UNBOUNDED_REACH);
    expect(gate.isModuleEnabled).toHaveBeenCalledTimes(1);
    expect(db.prisma.labResult.findMany).not.toHaveBeenCalled();
  });
});
