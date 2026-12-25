/**
 * A pack counts for the doses of the local day it was registered and later
 * (`draw.ts`).
 */
import { describe, expect, it } from "vitest";

import { drawDose, packCountsForDose, type StockItem } from "../draw";

const at = (iso: string) => new Date(iso);

function pack(overrides: Partial<StockItem> = {}): StockItem {
  return {
    id: "pack",
    userId: "u",
    medicationId: "m",
    state: "ACTIVE",
    containerType: "PEN",
    unitsTotal: 4,
    unitsRemaining: 4,
    firstUseAt: null,
    expiresAt: null,
    printedExpiry: null,
    purchasedAt: null,
    manufacturer: null,
    doseStrength: null,
    notes: null,
    notesEncrypted: null,
    createdAt: at("2026-07-20T18:00:00.000Z"),
    updatedAt: at("2026-07-20T18:00:00.000Z"),
    ...overrides,
  };
}

describe("packCountsForDose", () => {
  it("draws the line at the local day, not at the instant", () => {
    const registered = pack();
    // Berlin is two hours ahead: 22:30 UTC on the 19th is the 20th there.
    const earlyThatDay = at("2026-07-19T22:30:00.000Z");
    expect(packCountsForDose(registered, earlyThatDay, "Europe/Berlin")).toBe(
      true,
    );
    expect(packCountsForDose(registered, earlyThatDay, "UTC")).toBe(false);
  });
});

describe("drawDose", () => {
  const nowMs = at("2026-09-01T00:00:00.000Z").getTime();
  const draw = (items: StockItem[], takenAt: string, units = 1) =>
    drawDose(items, { takenAt: at(takenAt), units, timeZone: "UTC", nowMs });

  it("leaves a newer pack closed and gives an empty stamp", () => {
    const pen = pack();
    expect(draw([pen], "2026-06-01T08:00:00.000Z")).toEqual({
      stamp: [],
      opened: 0,
    });
    expect(pen).toEqual(pack());
  });

  it("does not spill what an older pack lacks onto a newer one", () => {
    const old = pack({
      id: "old",
      unitsRemaining: 1,
      createdAt: at("2026-05-01T08:00:00.000Z"),
    });
    const pen = pack();
    expect(draw([old, pen], "2026-06-01T08:00:00.000Z", 3)).toEqual({
      stamp: [{ itemId: "old", units: 1 }],
      opened: 1,
    });
    expect(old.state).toBe("USED_UP");
    expect(pen).toEqual(pack());
  });

  it("opens a pen on a dose of its time, expired if that was long ago", () => {
    const pen = pack();
    draw([pen], "2026-07-21T08:00:00.000Z");
    expect(pen).toMatchObject({
      state: "EXPIRED",
      unitsRemaining: 3,
      firstUseAt: at("2026-07-21T08:00:00.000Z"),
    });
  });
});
