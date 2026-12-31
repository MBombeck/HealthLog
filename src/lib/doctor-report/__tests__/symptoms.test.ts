import { beforeEach, describe, expect, it, vi } from "vitest";

const { findMany } = vi.hoisted(() => ({ findMany: vi.fn() }));
vi.mock("@/lib/db", () => ({ prisma: { symptomEvent: { findMany } } }));

process.env.ENCRYPTION_KEY ??= "0123456789abcdef".repeat(4);

import { encryptToBytes } from "@/lib/ai/coach/bytes-codec";
import { loadReportSymptoms } from "../symptoms";

const START = new Date("2026-01-01T00:00:00.000Z");
const END = new Date("2026-03-01T00:00:00.000Z");

const occurrence = (id: string, at: string, intensity: number) => ({
  definitionId: id,
  occurredAt: new Date(at),
  intensity,
  definition: { labelEncrypted: encryptToBytes(id) },
});

beforeEach(() => findMany.mockReset());

describe("the symptoms on the report", () => {
  it("folds the occurrences per symptom, the most frequent first", async () => {
    findMany.mockResolvedValue([
      occurrence("Aura", "2026-01-05T10:00:00.000Z", 2),
      // 23:30 and 00:30 in Berlin: two local days, one day in UTC.
      occurrence("Headache", "2026-01-10T22:30:00.000Z", 3),
      occurrence("Headache", "2026-01-10T23:30:00.000Z", 8),
      occurrence("Headache", "2026-01-11T09:00:00.000Z", 4),
    ]);
    expect(await loadReportSymptoms("u1", START, END, "Europe/Berlin")).toEqual(
      [
        {
          label: "Headache",
          count: 3,
          days: 2,
          avgIntensity: 5,
          maxIntensity: 8,
          lastOccurredAt: "2026-01-11T09:00:00.000Z",
        },
        {
          label: "Aura",
          count: 1,
          days: 1,
          avgIntensity: 2,
          maxIntensity: 2,
          lastOccurredAt: "2026-01-05T10:00:00.000Z",
        },
      ],
    );
  });

  it("stands more occurrences than a call takes arguments", async () => {
    const one = occurrence("Aura", "2026-01-05T10:00:00.000Z", 2);
    findMany.mockResolvedValue([
      ...Array.from({ length: 300_000 }, () => one),
      { ...one, intensity: 7 },
    ]);
    expect(await loadReportSymptoms("u1", START, END, "UTC")).toMatchObject([
      { count: 300_001, maxIntensity: 7 },
    ]);
  });

  it("reads only this record's live occurrences, and never the note", async () => {
    findMany.mockResolvedValue([]);
    expect(await loadReportSymptoms("u1", START, END, "UTC")).toBeNull();
    const [args] = findMany.mock.calls[0];
    expect(args.where).toEqual({
      userId: "u1",
      deletedAt: null,
      occurredAt: { gte: START, lte: END },
    });
    expect(args.select).not.toHaveProperty("noteEncrypted");
  });
});
