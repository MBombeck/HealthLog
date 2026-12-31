/**
 * Who stays in one time zone never has a dose compared with one of another
 * day's clock: no intake is read. The moves are in `take-after-a-move.test.ts`.
 */
import { beforeEach, expect, it, vi } from "vitest";

const { auditRows, readIntakes } = vi.hoisted(() => ({
  auditRows: vi.fn(),
  readIntakes: vi.fn(),
}));
vi.mock("@/lib/db", () => ({
  prisma: {
    auditLog: { findMany: auditRows },
    medicationIntakeEvent: { findMany: readIntakes },
  },
}));

import { takeBeforeMove } from "../take-before-move";

const AT = new Date("2026-07-08T04:00:00Z");
const asked = () =>
  takeBeforeMove({
    userId: "u",
    medicationId: "m",
    slot: new Date("2026-07-08T06:00:00Z"),
  });

beforeEach(() => {
  readIntakes.mockReset().mockResolvedValue([]);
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
    details.map((text) => ({ createdAt: AT, details: text })),
  );
  expect(await asked()).toBeNull();
  expect(readIntakes).not.toHaveBeenCalled();
});

it("reads them after a move", async () => {
  auditRows.mockResolvedValue([
    {
      createdAt: AT,
      details: '{"previous":"Europe/Berlin","next":"Europe/Athens"}',
    },
  ]);
  expect(await asked()).toBeNull();
  expect(readIntakes).toHaveBeenCalledOnce();
});
