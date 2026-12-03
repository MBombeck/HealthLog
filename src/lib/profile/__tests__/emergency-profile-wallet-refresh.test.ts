/**
 * Reading the emergency profile never asks for a Wallet pass rebuild; writing
 * it does, once. The refresh job reads the profile while it rebuilds the pass,
 * so a read that enqueued the refresh queued the job's own next run, once a
 * minute per pass for as long as the pass lived.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

process.env.ENCRYPTION_KEY ??=
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

const db = vi.hoisted(() => ({
  findUnique: vi.fn(),
  upsert: vi.fn(),
}));
const enqueue = vi.hoisted(() => vi.fn());

vi.mock("@/lib/db", () => ({
  prisma: {
    userHealthProfile: { findUnique: db.findUnique, upsert: db.upsert },
  },
}));
vi.mock("@/lib/emergency-card/wallet-pass/queues", () => ({
  enqueueWalletRefresh: enqueue,
}));

import {
  readEmergencyProfile,
  writeEmergencyProfile,
} from "@/lib/profile/emergency-profile";

const row = {
  emergencyBloodType: "O_NEG",
  organDonorStatus: null,
  advanceDirectiveStatus: null,
  emergencyContactsEncrypted: null,
  emergencyImplantsEncrypted: null,
  emergencyNoteEncrypted: null,
};

beforeEach(() => {
  vi.clearAllMocks();
  db.findUnique.mockResolvedValue(row);
  db.upsert.mockResolvedValue(row);
});

describe("the emergency profile and the Wallet pass", () => {
  it("reads without asking for a rebuild", async () => {
    const dto = await readEmergencyProfile("u1");
    expect(dto.bloodType).toBe("O_NEG");
    expect(enqueue).not.toHaveBeenCalled();
  });

  it("asks for exactly one rebuild per write", async () => {
    await writeEmergencyProfile("u1", { bloodType: "O_NEG" });
    expect(enqueue).toHaveBeenCalledTimes(1);
    expect(enqueue).toHaveBeenCalledWith("u1");
  });
});
