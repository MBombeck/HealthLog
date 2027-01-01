/**
 * v1.16.0 — `findPinConflictRow`, the guard behind the 422
 * `medications.intake.force_slot.occupied` refusal on the USER_PIN write
 * paths. A pin moves a DIFFERENT take onto a named slot; converging it
 * onto a slot that holds a recorded take would lose one of the two doses.
 * A skip, a missed dose and an automatic record do not hold it.
 */
import { describe, expect, it, vi } from "vitest";

// No move to another time zone; `take-after-a-move.test.ts` has them.
vi.mock("@/lib/medications/scheduling/take-before-move", () => ({
  takeBeforeMove: async () => null,
}));

import { findPinConflictRow } from "../pin-conflict";

const SLOT = new Date("2026-06-15T05:00:00.000Z");

interface StubRow {
  id: string;
  takenAt: Date | null;
  skipped: boolean;
  autoMissed: boolean;
  autoRecorded: boolean;
  idempotencyKey: string | null;
  scheduledFor: Date;
  source: string;
  createdAt: Date;
  takenVia?: string | null;
}

function clientWithRows(rows: StubRow[]) {
  return {
    medication: {} as never,
    medicationIntakeEvent: {
      findMany: vi.fn().mockResolvedValue(rows),
    } as never,
  };
}

function row(overrides: Partial<StubRow>): StubRow {
  return {
    id: "r-1",
    takenAt: null,
    skipped: false,
    autoMissed: false,
    autoRecorded: false,
    idempotencyKey: null,
    scheduledFor: SLOT,
    source: "WEB",
    createdAt: new Date("2026-06-15T00:00:00Z"),
    ...overrides,
  };
}

describe("findPinConflictRow", () => {
  it("does not conflict with an empty slot or a pending projection row", async () => {
    expect(
      await findPinConflictRow({
        userId: "u1",
        medicationId: "m1",
        canonicalSlot: SLOT,
        incomingTakenAt: new Date("2026-06-15T09:30:00Z"),
        client: clientWithRows([]),
      }),
    ).toBeNull();

    expect(
      await findPinConflictRow({
        userId: "u1",
        medicationId: "m1",
        canonicalSlot: SLOT,
        incomingTakenAt: new Date("2026-06-15T09:30:00Z"),
        client: clientWithRows([row({ takenAt: null, skipped: false })]),
      }),
    ).toBeNull();
  });

  it("conflicts with a live taken row carrying a different takenAt", async () => {
    expect(
      await findPinConflictRow({
        userId: "u1",
        medicationId: "m1",
        canonicalSlot: SLOT,
        incomingTakenAt: new Date("2026-06-15T09:30:00Z"),
        client: clientWithRows([
          row({ takenAt: new Date("2026-06-15T05:05:00Z") }),
        ]),
      }),
    ).not.toBeNull();
  });

  it("names the slot and the take that holds it", async () => {
    expect(
      await findPinConflictRow({
        userId: "u1",
        medicationId: "m1",
        canonicalSlot: SLOT,
        incomingTakenAt: new Date("2026-06-15T09:30:00Z"),
        client: clientWithRows([
          row({ takenAt: new Date("2026-06-15T05:05:00Z"), takenVia: "WEB" }),
        ]),
      }),
    ).toEqual({
      slotInstant: SLOT,
      takenAt: new Date("2026-06-15T05:05:00Z"),
      takenVia: "WEB",
    });
  });

  it.each([
    ["a skip the person recorded", { skipped: true }],
    ["a missed dose", { skipped: true, autoMissed: true }],
    ["a dose skipped automatically", { skipped: true, autoRecorded: true }],
    [
      "a dose taken automatically",
      { takenAt: SLOT, autoRecorded: true, takenVia: "AUTO" },
    ],
  ])("does not conflict with %s", async (_name, held) => {
    expect(
      await findPinConflictRow({
        userId: "u1",
        medicationId: "m1",
        canonicalSlot: SLOT,
        incomingTakenAt: new Date("2026-06-15T09:30:00Z"),
        client: clientWithRows([row(held)]),
      }),
    ).toBeNull();
  });

  it("treats an identical takenAt as an idempotent re-post, not a conflict", async () => {
    const takenAt = new Date("2026-06-15T09:30:00Z");
    expect(
      await findPinConflictRow({
        userId: "u1",
        medicationId: "m1",
        canonicalSlot: SLOT,
        incomingTakenAt: takenAt,
        client: clientWithRows([row({ takenAt: new Date(takenAt) })]),
      }),
    ).toBeNull();
  });

  it("never conflicts with the row being edited itself (excludeEventId)", async () => {
    expect(
      await findPinConflictRow({
        userId: "u1",
        medicationId: "m1",
        canonicalSlot: SLOT,
        incomingTakenAt: new Date("2026-06-15T09:30:00Z"),
        excludeEventId: "r-1",
        client: clientWithRows([
          row({ id: "r-1", takenAt: new Date("2026-06-15T05:05:00Z") }),
        ]),
      }),
    ).toBeNull();
  });
});
