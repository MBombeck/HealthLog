import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  medication: { findMany: vi.fn() },
  dismissedPriorityItem: { findMany: vi.fn() },
}));
vi.mock("@/lib/db", () => ({ prisma: db }));
vi.mock("@/lib/logging/context", () => ({ annotate: vi.fn() }));

import type { DailyAsk } from "../asks";
import { readAskInputs, wordTopicalAsks } from "../asks-load";

const now = new Date("2026-12-30T08:00:00Z");
const ask = (itemKey: string): DailyAsk =>
  ({
    kind: "dose_window",
    itemKey,
    actions: [{ labelKey: "daily.action.logDose" }],
  }) as unknown as DailyAsk;

const read = (options: Parameters<typeof readAskInputs>[3]) =>
  readAskInputs(
    { id: "u1", role: "USER", timezone: "Europe/Berlin" } as Parameters<
      typeof readAskInputs
    >[0],
    {
      dueCandidates: ["cream", "tablet"].map((id) => ({
        medicationId: id,
        medicationName: id,
        dueAt: now.toISOString(),
        overdue: false,
      })),
    } as Parameters<typeof readAskInputs>[1],
    now,
    options,
  );

describe("the dose of a medication applied to the skin", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    db.dismissedPriorityItem.findMany.mockResolvedValue([]);
    db.medication.findMany.mockResolvedValue([
      { id: "cream", snoozedUntil: null, deliveryForm: "TOPICAL" },
      { id: "tablet", snoozedUntil: null, deliveryForm: "ORAL" },
    ]);
  });

  it("is noted for the web by the one read of the due doses", async () => {
    const { noted } = await read({ topicalVerb: true });
    expect([...noted.topicalMedicationIds]).toEqual(["cream"]);
    expect(db.medication.findMany).toHaveBeenCalledTimes(1);
  });

  it("is not noted for an app, which does not know the wording", async () => {
    const { noted } = await read({});
    expect(noted.topicalMedicationIds.size).toBe(0);
  });

  it("is worded apply, and a tablet's is left alone", () => {
    const asks = [ask("dose_window:cream:1"), ask("dose_window:tablet:1")];
    wordTopicalAsks(asks, new Set(["cream"]));
    expect(asks.map((a) => a.actions[0]!.labelKey)).toEqual([
      "medications.topical.take",
      "daily.action.logDose",
    ]);
  });
});
