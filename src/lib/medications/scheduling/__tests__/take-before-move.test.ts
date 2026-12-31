/**
 * Whose dose an entry from before a move answers. Who stays in one time zone
 * never gets that far: no intake is read. Through the routes and the reminder
 * check: `take-after-a-move.test.ts`.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const { auditRows, readIntakes, slotAt } = vi.hoisted(() => ({
  auditRows: vi.fn(),
  readIntakes: vi.fn(),
  slotAt: vi.fn(),
}));
vi.mock("@/lib/db", () => ({
  prisma: {
    auditLog: { findMany: auditRows },
    medicationIntakeEvent: { findMany: readIntakes },
  },
}));
vi.mock("@/lib/medications/scheduling/slot-upsert", () => ({
  resolveForcedSlotBandForWrite: slotAt,
}));

import { zonedWallClockToUtc } from "@/lib/tz/wall-clock";
import { takeBeforeMove } from "../take-before-move";

const eight = (zone: string) =>
  zonedWallClockToUtc(
    { year: 2026, month: 7, day: 8, hour: 8, minute: 0 },
    zone,
  );
const moved = (previous: string | null, next: string) =>
  auditRows.mockResolvedValue([
    {
      createdAt: new Date(+eight(previous ?? next) + 60 * 60_000),
      details: JSON.stringify({ previous, next }),
    },
  ]);
const row = (zone: string, over: object = {}) => ({
  id: "row",
  scheduledFor: eight(zone),
  takenAt: eight(zone),
  createdAt: eight(zone),
  skipped: false,
  autoMissed: false,
  autoRecorded: false,
  attributionSource: "AUTO",
  ...over,
});
const asked = (zone: string, orSkipped = false) =>
  takeBeforeMove({
    userId: "u",
    medicationId: "m",
    slot: eight(zone),
    orSkipped,
  });

beforeEach(() => {
  readIntakes.mockReset().mockResolvedValue([]);
  slotAt.mockReset().mockResolvedValue(null);
});

it.each([
  ["no change of the zone", []],
  [
    "the same zone saved again",
    ['{"previous":"Europe/Berlin","next":"Europe/Berlin"}'],
  ],
  ["a first zone", ['{"previous":null,"next":"Europe/Berlin"}']],
  ["an entry nobody can read", ["{", null]],
])("reads no intake after %s", async (_, details) => {
  auditRows.mockResolvedValue(
    details.map((text) => ({ createdAt: new Date(), details: text })),
  );
  expect(await asked("Europe/Berlin")).toBeNull();
  expect(readIntakes).not.toHaveBeenCalled();
});

it.each(["Europe/Athens", "Europe/London", "America/New_York"])(
  "finds the 08:00 of Berlin in %s, without a look at the plan",
  async (zone) => {
    moved("Europe/Berlin", zone);
    readIntakes.mockResolvedValue([row("Europe/Berlin")]);
    expect(await asked(zone)).toMatchObject({ id: "row" });
    expect(slotAt).not.toHaveBeenCalled();
  },
);

describe.each([
  ["Pacific/Auckland", "Pacific/Honolulu"],
  ["Asia/Tokyo", "America/Los_Angeles"],
])("from %s to %s, where the day comes twice", (home, zone) => {
  beforeEach(() => {
    moved(home, zone);
    readIntakes.mockResolvedValue([row(home)]);
  });

  it("is the next dose of a plan with one on the day beside", async () => {
    for (const side of [-1, 1]) {
      const beside = +eight(zone) + side * 24 * 60 * 60_000;
      slotAt.mockImplementation(async ({ slotInstant }) =>
        +slotInstant === beside ? {} : null,
      );
      expect(await asked(zone)).toBeNull();
    }
  });

  it("is the same dose of a weekly plan", async () => {
    expect(await asked(zone)).toMatchObject({ id: "row" });
  });
});

it("finds a skipped dose only when asked for it", async () => {
  moved("Europe/Berlin", "Europe/Athens");
  readIntakes.mockResolvedValue([
    row("Europe/Berlin", { takenAt: null, skipped: true }),
  ]);
  expect(await asked("Europe/Athens")).toBeNull();
  expect(await asked("Europe/Athens", true)).toMatchObject({ id: "row" });
});

it("leaves an extra dose out", async () => {
  moved("Europe/Berlin", "Europe/Athens");
  readIntakes.mockResolvedValue([
    row("Europe/Berlin", { attributionSource: "USER_PIN" }),
  ]);
  expect(await asked("Europe/Athens")).toBeNull();
});
