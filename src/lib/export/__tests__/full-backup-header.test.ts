/**
 * What a copy says about itself, taken before the first section is read. A
 * profile that changes hands while a long copy is being read is then in the
 * file as it was at the start: stamped before the claim, and marked as managed.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { PrismaClient } from "@/generated/prisma/client";

const record = vi.hoisted(() => ({
  managedProfileAt: null as Date | null,
  whileReading: () => {},
}));

vi.mock("@/lib/export/backup-export-sections", () => ({
  BACKUP_EXPORT_SECTIONS: [
    {
      name: "slow",
      build: async () => {
        record.whileReading();
        return { section: { slow: [] }, counts: {} };
      },
    },
  ],
  BACKUP_EXPORT_COUNT_ORDER: ["slow"],
}));

import { buildFullBackupPayload } from "@/lib/export/full-backup-payload";

const START = new Date("2026-12-01T08:00:00.000Z");

const prisma = {
  user: {
    findUnique: async () => ({ managedProfileAt: record.managedProfileAt }),
  },
} as unknown as PrismaClient;

beforeEach(() => {
  vi.useFakeTimers({ now: START, toFake: ["Date"] });
  record.managedProfileAt = null;
  record.whileReading = () => {};
});

afterEach(() => {
  vi.useRealTimers();
});

describe("the head of a copy", () => {
  it("is stamped and marked before the first section is read", async () => {
    record.managedProfileAt = START;
    record.whileReading = () => {
      vi.setSystemTime(START.getTime() + 600_000);
      record.managedProfileAt = null;
    };
    const { payload } = await buildFullBackupPayload(prisma, "profile-1");
    expect(payload).toMatchObject({
      exportedAt: START.toISOString(),
      managedProfile: true,
    });
  });

  it("says of an ordinary account that it is none", async () => {
    const { payload } = await buildFullBackupPayload(prisma, "user-1");
    expect(payload.managedProfile).toBe(false);
  });
});
