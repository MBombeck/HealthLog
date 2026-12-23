/**
 * The card lists at most thirty allergies, severe ones first. The cap comes
 * after the sort: a severe allergy recorded last is the first line, not the
 * one that falls off.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const findMany = vi.hoisted(() => vi.fn());
vi.mock("@/lib/db", () => ({ prisma: { allergy: { findMany } } }));

import { loadEmergencyCard } from "../card-data";

const stored = [
  ...Array.from({ length: 30 }, (_, i) => ({
    substance: `Mild ${i + 1}`,
    severity: "MILD",
    reactionEncrypted: null,
  })),
  { substance: "Penicillin", severity: "SEVERE", reactionEncrypted: null },
];

beforeEach(() => {
  findMany.mockImplementation(async (args: { take?: number }) =>
    stored.slice(0, args.take),
  );
});

describe("the emergency card's allergies", () => {
  it("keeps a severe allergy recorded after thirty mild ones", async () => {
    const card = await loadEmergencyCard("u1", "2026-12-24", ["ALLERGIES"]);
    expect(card.allergies).toHaveLength(30);
    expect(card.allergies?.[0]?.substance).toBe("Penicillin");
    expect(card.allergies?.[1]?.substance).toBe("Mild 1");
  });
});
