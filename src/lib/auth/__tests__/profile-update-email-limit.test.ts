/**
 * The email-address conflict answer is metered, and metered before it answers.
 *
 * `applyProfileUpdate` is the one place both profile routes reach, and its
 * 409 tells any signed-in caller whether a given address belongs to an
 * account on this instance. Until this bucket existed neither route had a
 * ceiling of any kind — `apiHandler` supplies none — so one account could
 * walk an address book at whatever rate the network allowed.
 *
 * What is pinned here. The charge happens BEFORE the uniqueness probe, so a
 * refused request never learns the answer it was refused for. A save that
 * carries the address already on file is not charged at all, so a settings
 * form that re-posts the whole profile does not spend an honest afternoon of
 * edits on the ceiling. A refusal drops the address and keeps the rest of the
 * save, so one spent budget cannot block somebody setting their timezone; the
 * published 429 is for the request that asked for nothing else. And both
 * answers worth detecting leave an audit row, because neither reaches the
 * ordinary `profile.update` row written after the save.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({
  prisma: {
    user: { findUnique: vi.fn(), update: vi.fn() },
    // A zone is written with the row locked and noted on a running blood
    // pressure week, in one transaction.
    $queryRaw: vi.fn(),
    $executeRaw: vi.fn(),
    $transaction: vi.fn(async (run: (tx: unknown) => unknown) =>
      run((await import("@/lib/db")).prisma),
    ),
  },
}));

// A zone change queues the supplement nutrient recompute; nothing here is
// about that job.
vi.mock("@/lib/medications/ingredients/recompute-job", () => ({
  enqueueSupplementNutrientRecompute: vi.fn(async () => ({ queued: true })),
}));

vi.mock("@/lib/auth/identity-lookup", () => ({
  findUserIdByEmail: vi.fn(),
}));

vi.mock("@/lib/auth/audit", () => ({
  auditLog: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/rate-limit", () => ({
  checkProfileEmailRateLimit: vi.fn(),
}));

import { applyProfileUpdate as applyWithProof } from "../profile-update";

/** These suites are about validation and the email budget, not the proof:
 *  every call is made as an owner who has just proved themselves. */
const applyProfileUpdate = (
  userId: string,
  body: unknown,
  ipAddress?: string | null,
) =>
  applyWithProof(userId, body, ipAddress, {
    authorizeEmailChange: async () => "ok",
  });
import { prisma } from "@/lib/db";
import { auditLog } from "@/lib/auth/audit";
import { checkProfileEmailRateLimit } from "@/lib/rate-limit";
import { findUserIdByEmail } from "@/lib/auth/identity-lookup";
import { Prisma } from "@/generated/prisma/client";

const USER_ID = "user-1";
const ON_FILE = "mine@example.test";

/** The case-blind probe for the submitted address. */
function emailProbes() {
  return vi.mocked(findUserIdByEmail).mock.calls;
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(prisma.user.update).mockResolvedValue({
    id: USER_ID,
    username: "u",
    email: ON_FILE,
  } as never);
  vi.mocked(checkProfileEmailRateLimit).mockResolvedValue({
    allowed: true,
    limit: 10,
    remaining: 9,
    resetAt: Date.now() + 3_600_000,
  });
  vi.mocked(prisma.user.findUnique).mockImplementation((async (args: {
    where: Record<string, unknown>;
  }) => {
    if ("id" in args.where) return { email: ON_FILE };
    return null;
  }) as never);
  vi.mocked(findUserIdByEmail).mockResolvedValue(null);
});

describe("applyProfileUpdate — the email conflict is metered", () => {
  it("charges the acting account before asking about the address", async () => {
    await applyProfileUpdate(USER_ID, { email: "someone@example.test" });

    expect(checkProfileEmailRateLimit).toHaveBeenCalledWith(USER_ID);
    expect(emailProbes()).toEqual([
      ["someone@example.test", { excludeId: USER_ID }],
    ]);
    // Ordering, not just presence: the probe must not have run first.
    const chargedAt = vi.mocked(checkProfileEmailRateLimit).mock
      .invocationCallOrder[0];
    const probedAt = vi.mocked(findUserIdByEmail).mock.invocationCallOrder[0];
    expect(chargedAt).toBeLessThan(probedAt);
  });

  it("refuses with 429 and the published code when the address was all that was asked for", async () => {
    vi.mocked(checkProfileEmailRateLimit).mockResolvedValue({
      allowed: false,
      limit: 10,
      remaining: 0,
      resetAt: Date.now() + 3_600_000,
    });

    const result = await applyProfileUpdate(USER_ID, {
      email: "someone@example.test",
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.status).toBe(429);
      expect(result.errorCode).toBe("profile.update.emailRateLimited");
    }
    // The whole point: a refused caller is told nothing about the address.
    expect(emailProbes()).toHaveLength(0);
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  it("does not charge a save that carries the address already on file", async () => {
    const result = await applyProfileUpdate(USER_ID, {
      // Same address, differently typed — normalisation is what decides.
      email: " Mine@Example.Test ",
      heightCm: 180,
    });

    expect(result.ok).toBe(true);
    expect(checkProfileEmailRateLimit).not.toHaveBeenCalled();
    expect(emailProbes()).toHaveLength(0);
    expect(prisma.user.update).toHaveBeenCalledTimes(1);
  });

  it("does not charge an update that never touches the address", async () => {
    await applyProfileUpdate(USER_ID, { heightCm: 181 });

    expect(checkProfileEmailRateLimit).not.toHaveBeenCalled();
  });

  it("keeps the rest of the save when the budget is spent, dropping only the address", async () => {
    // The web form posts the whole profile in one request. Failing all of it
    // would stop somebody setting their timezone for an hour and tell them it
    // was about email addresses.
    vi.mocked(checkProfileEmailRateLimit).mockResolvedValue({
      allowed: false,
      limit: 10,
      remaining: 0,
      resetAt: Date.now() + 3_600_000,
    });

    const result = await applyProfileUpdate(USER_ID, {
      email: "someone@example.test",
      timezone: "Europe/Lisbon",
      heightCm: 180,
    });

    expect(result.ok).toBe(true);
    const written = vi.mocked(prisma.user.update).mock.calls[0]![0]!
      .data as Record<string, unknown>;
    expect(Object.keys(written).sort()).toEqual(["heightCm", "timezone"]);
    expect("email" in written).toBe(false);
    if (result.ok) {
      expect(result.rejectedFields).toEqual([
        expect.objectContaining({ path: "email", code: "rate_limited" }),
      ]);
    }
    // Still no probe: the refused caller learns nothing about the address.
    expect(emailProbes()).toHaveLength(0);
  });

  it("records both answers worth detecting in the audit ledger", async () => {
    vi.mocked(checkProfileEmailRateLimit).mockResolvedValue({
      allowed: false,
      limit: 10,
      remaining: 0,
      resetAt: Date.now() + 3_600_000,
    });
    await applyProfileUpdate(USER_ID, { email: "someone@example.test" });
    expect(auditLog).toHaveBeenCalledWith(
      "profile.email.rate_limited",
      expect.objectContaining({ userId: USER_ID }),
    );

    vi.mocked(auditLog).mockClear();
    vi.mocked(checkProfileEmailRateLimit).mockResolvedValue({
      allowed: true,
      limit: 10,
      remaining: 9,
      resetAt: Date.now() + 3_600_000,
    });
    vi.mocked(findUserIdByEmail).mockResolvedValue("someone-else");

    await applyProfileUpdate(USER_ID, { email: "taken@example.test" });
    expect(auditLog).toHaveBeenCalledWith(
      "profile.email.conflict",
      expect.objectContaining({ userId: USER_ID }),
    );
    // Neither path reaches the ordinary post-save row.
    expect(auditLog).not.toHaveBeenCalledWith(
      "profile.update",
      expect.anything(),
    );
  });

  it("does not charge an account whose stored address is spelled differently", async () => {
    // Registration writes the address as typed, so an account created as
    // `Mine@Example.Test` has that in the column. Comparing it raw against
    // the normalised submission would charge its first ordinary save.
    vi.mocked(prisma.user.findUnique).mockImplementation((async (args: {
      where: Record<string, unknown>;
    }) => {
      if ("id" in args.where) return { email: "Mine@Example.Test" };
      return null;
    }) as never);

    const result = await applyProfileUpdate(USER_ID, { email: ON_FILE });

    expect(result.ok).toBe(true);
    expect(checkProfileEmailRateLimit).not.toHaveBeenCalled();
    expect(emailProbes()).toHaveLength(0);
  });

  it("still answers 409 when the bucket has room and the address is taken", async () => {
    vi.mocked(findUserIdByEmail).mockResolvedValue("someone-else");

    const result = await applyProfileUpdate(USER_ID, {
      email: "taken@example.test",
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.status).toBe(409);
      expect(result.errorCode).toBe("profile.update.emailInUse");
    }
    expect(checkProfileEmailRateLimit).toHaveBeenCalledTimes(1);
  });

  it("answers 409, not 500, when the unique key refuses the write", async () => {
    // Another account took the address (in any case) between the probe and
    // the write; the key on lower(email) refuses it.
    vi.mocked(prisma.user.update).mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError("Unique constraint failed", {
        code: "P2002",
        clientVersion: "test",
      }),
    );

    const result = await applyProfileUpdate(USER_ID, {
      email: "raced@example.test",
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.status).toBe(409);
      expect(result.errorCode).toBe("profile.update.emailInUse");
    }
    expect(auditLog).toHaveBeenCalledWith(
      "profile.email.conflict",
      expect.objectContaining({ userId: USER_ID }),
    );
  });
});

describe("applyProfileUpdate — a new address needs a fresh proof", () => {
  it("refuses an address-only change without asking about the address", async () => {
    const authorizeEmailChange = vi.fn(async () => "required" as const);
    const result = await applyWithProof(
      USER_ID,
      { email: "someone@example.test" },
      null,
      { authorizeEmailChange },
    );

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.status).toBe(401);
      expect(result.errorCode).toBe("auth.reproof.required");
    }
    expect(emailProbes()).toHaveLength(0);
    expect(checkProfileEmailRateLimit).not.toHaveBeenCalled();
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  it("names the second factor when the account has one", async () => {
    const alone = await applyWithProof(
      USER_ID,
      { email: "someone@example.test" },
      null,
      { authorizeEmailChange: async () => "second_factor_required" },
    );
    expect(alone.ok).toBe(false);
    if (!alone.ok) {
      expect(alone.status).toBe(401);
      expect(alone.errorCode).toBe("profile.update.emailSecondFactorRequired");
    }

    const beside = await applyWithProof(
      USER_ID,
      { email: "someone@example.test", heightCm: 180 },
      null,
      { authorizeEmailChange: async () => "second_factor_required" },
    );
    expect(beside.ok).toBe(true);
    if (beside.ok) {
      expect(beside.rejectedFields).toEqual([
        expect.objectContaining({
          path: "email",
          code: "second_factor_required",
        }),
      ]);
    }
  });

  it("drops only the address when the save carries other fields", async () => {
    const result = await applyWithProof(
      USER_ID,
      { email: "someone@example.test", heightCm: 180 },
      null,
      { authorizeEmailChange: async () => "failed" },
    );

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.rejectedFields).toEqual([
        expect.objectContaining({ path: "email", code: "reproof_failed" }),
      ]);
    }
    const written = vi.mocked(prisma.user.update).mock.calls[0]?.[0] as {
      data: Record<string, unknown>;
    };
    expect(written.data).not.toHaveProperty("email");
    expect(written.data).toHaveProperty("heightCm", 180);
  });

  it("hands the body's current password to the proof and never writes it", async () => {
    const authorizeEmailChange = vi.fn(async () => "ok" as const);
    await applyWithProof(
      USER_ID,
      { email: "someone@example.test", currentPassword: "hunter2hunter2" },
      null,
      { authorizeEmailChange },
    );
    expect(authorizeEmailChange).toHaveBeenCalledWith("hunter2hunter2");
    const written = vi.mocked(prisma.user.update).mock.calls[0]?.[0] as {
      data: Record<string, unknown>;
    };
    expect(JSON.stringify(written.data)).not.toContain("hunter2");
  });

  it("does not ask when the address on file is re-posted", async () => {
    const authorizeEmailChange = vi.fn(async () => "required" as const);
    const result = await applyWithProof(
      USER_ID,
      { email: ON_FILE, heightCm: 170 },
      null,
      { authorizeEmailChange },
    );
    expect(result.ok).toBe(true);
    expect(authorizeEmailChange).not.toHaveBeenCalled();
  });
});
