import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

vi.mock("@/lib/db", () => {
  const prisma = {
    user: {
      findUnique: vi.fn(),
      count: vi.fn(),
      update: vi.fn(),
    },
    $queryRaw: vi.fn(async () => [{ locked: 1 }]),
    $transaction: vi.fn(),
  };
  prisma.$transaction.mockImplementation(
    async (fn: (tx: typeof prisma) => unknown) => fn(prisma),
  );
  return { prisma };
});

vi.mock("@/lib/api-handler", async () => {
  const actual =
    await vi.importActual<typeof import("@/lib/api-handler")>(
      "@/lib/api-handler",
    );
  return {
    ...actual,
    apiHandler: <T extends (...args: unknown[]) => Promise<Response>>(
      h: T,
    ): T => h,
    requireAdmin: vi.fn(),
  };
});

vi.mock("@/lib/auth/audit", () => ({
  auditLog: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/logging/context", () => ({
  annotate: vi.fn(),
  getEvent: vi.fn(() => null),
}));

import { PUT } from "../route";
import { prisma } from "@/lib/db";
import { requireAdmin, HttpError } from "@/lib/api-handler";
import { auditLog } from "@/lib/auth/audit";

const ADMIN_CTX = {
  authMethod: "cookie" as const,
  session: { id: "s1", expiresAt: new Date(Date.now() + 3_600_000) },
  user: {
    id: "admin-1",
    username: "admin",
    role: "ADMIN",
  } as never,
};

function jsonReq(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/admin/users/u1", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

function params(id: string) {
  return { params: Promise.resolve({ id }) };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(requireAdmin).mockResolvedValue(ADMIN_CTX);
});

function targetIsManaged() {
  vi.mocked(prisma.user.findUnique).mockResolvedValue({
    role: "USER",
    managedProfileAt: new Date(),
  } as Awaited<ReturnType<typeof prisma.user.findUnique>>);
}

describe("PUT /api/admin/users/[id]", () => {
  it("rejects with 401 when unauthenticated", async () => {
    vi.mocked(requireAdmin).mockRejectedValue(
      new HttpError(401, "Not authenticated"),
    );
    await expect(
      PUT(jsonReq({ username: "testuser" }), params("u1")),
    ).rejects.toThrow("Not authenticated");
  });

  it("rejects with 403 when caller is not admin", async () => {
    vi.mocked(requireAdmin).mockRejectedValue(
      new HttpError(403, "Admin access required"),
    );
    await expect(
      PUT(jsonReq({ username: "testuser" }), params("u1")),
    ).rejects.toThrow("Admin access required");
  });

  it.each([
    { username: "someone" },
    { email: "a@example.com" },
    { role: "ADMIN" },
    { mfaEnforced: true },
  ])("refuses %j on a managed profile, which has no sign-in", async (data) => {
    targetIsManaged();
    const res = await PUT(jsonReq(data), params("u1"));
    expect(res.status).toBe(409);
    expect((await res.json()).meta.errorCode).toBe(
      "admin.users.managed_profile",
    );
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  it("sets a managed profile's document quota", async () => {
    targetIsManaged();
    vi.mocked(prisma.user.update).mockResolvedValue({
      id: "u1",
      documentQuotaBytes: BigInt(1_073_741_824),
    } as Awaited<ReturnType<typeof prisma.user.update>>);
    const res = await PUT(
      jsonReq({ documentQuotaBytes: 1_073_741_824 }),
      params("u1"),
    );
    expect(res.status).toBe(200);
  });

  it("returns 422 when payload fails Zod validation (short username)", async () => {
    const res = await PUT(jsonReq({ username: "ab" }), params("u1"));
    expect(res.status).toBe(422);
    expect(vi.mocked(prisma.user.findUnique)).not.toHaveBeenCalled();
  });

  it("returns 422 when role is unknown", async () => {
    const res = await PUT(jsonReq({ role: "SUPERUSER" }), params("u1"));
    expect(res.status).toBe(422);
  });

  it("returns 404 when target user does not exist", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue(null);
    const res = await PUT(
      jsonReq({ username: "testuser" }),
      params("u-missing"),
    );
    expect(res.status).toBe(404);
    expect(vi.mocked(prisma.user.update)).not.toHaveBeenCalled();
  });

  it("forbids demoting the last remaining admin", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      id: "u1",
      role: "ADMIN",
    } as never);
    // No other admin who can sign in.
    vi.mocked(prisma.user.count).mockResolvedValue(0);
    const res = await PUT(jsonReq({ role: "USER" }), params("u1"));
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string };
    expect(body.error).toMatch(/last admin/i);
    expect(vi.mocked(prisma.user.update)).not.toHaveBeenCalled();
    // Only the other admins who are not pending deletion count (one pending
    // deletion cannot sign in and is erased when the window ends), under the
    // roster lock an admin's own deletion takes too.
    expect(vi.mocked(prisma.user.count).mock.calls[0]?.[0]).toEqual({
      where: {
        role: "ADMIN",
        id: { not: "u1" },
        managedProfileAt: null,
        deletionRequestedAt: null,
      },
    });
    expect(prisma.$queryRaw).toHaveBeenCalled();
  });

  it("allows demoting an admin while another admin exists", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      id: "u1",
      role: "ADMIN",
    } as never);
    vi.mocked(prisma.user.count).mockResolvedValue(1);
    vi.mocked(prisma.user.update).mockResolvedValue({
      id: "u1",
      username: "alice",
      email: "a@b.com",
      role: "USER",
      createdAt: new Date("2024-01-01T00:00:00Z"),
    } as never);
    const res = await PUT(jsonReq({ role: "USER" }), params("u1"));
    expect(res.status).toBe(200);
    const updateArgs = vi.mocked(prisma.user.update).mock.calls[0]?.[0];
    expect(updateArgs?.where).toEqual({ id: "u1" });
    expect(updateArgs?.data).toEqual({ role: "USER" });
  });

  it("persists username + email + role and writes an audit-log entry", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      id: "u1",
      role: "USER",
    } as never);
    const updated = {
      id: "u1",
      username: "renamed",
      email: "new@example.com",
      role: "ADMIN" as const,
      createdAt: new Date("2024-01-01T00:00:00Z"),
    };
    vi.mocked(prisma.user.update).mockResolvedValue(updated as never);

    const res = await PUT(
      jsonReq({
        username: "renamed",
        // Stored lower-cased: addresses are unique regardless of case.
        email: "New@Example.com",
        role: "ADMIN",
      }),
      params("u1"),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: Record<string, unknown> };
    expect(body.data.username).toBe("renamed");
    expect(body.data.role).toBe("ADMIN");
    expect(body.data).not.toHaveProperty("passwordHash");

    const updateArgs = vi.mocked(prisma.user.update).mock.calls[0]?.[0];
    expect(updateArgs?.data).toEqual({
      username: "renamed",
      email: "new@example.com",
      role: "ADMIN",
    });
    expect(auditLog).toHaveBeenCalledWith(
      "admin.user.update",
      expect.objectContaining({
        userId: "admin-1",
        details: expect.objectContaining({ targetUserId: "u1" }),
      }),
    );

    // Another account holds the address (the case-blind key refuses it):
    // a 409, not a 500.
    vi.mocked(prisma.user.update).mockRejectedValueOnce(
      Object.assign(new Error("Unique constraint failed"), { code: "P2002" }),
    );
    const taken = await PUT(
      jsonReq({ email: "Taken@Example.com" }),
      params("u1"),
    );
    expect(taken.status).toBe(409);
  });

  it("supports clearing email by passing null", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      id: "u1",
      role: "USER",
    } as never);
    vi.mocked(prisma.user.update).mockResolvedValue({
      id: "u1",
      username: "alice",
      email: null,
      role: "USER",
      createdAt: new Date(),
    } as never);
    const res = await PUT(jsonReq({ email: null }), params("u1"));
    expect(res.status).toBe(200);
    const updateArgs = vi.mocked(prisma.user.update).mock.calls[0]?.[0];
    expect(updateArgs?.data).toEqual({ email: null });
  });

  it("returns 415 when content-type is not JSON", async () => {
    const r = new NextRequest("http://localhost/api/admin/users/u1", {
      method: "PUT",
      headers: { "content-type": "text/plain" },
      body: "{}",
    });
    const res = await PUT(r, params("u1"));
    expect(res.status).toBe(415);
  });

  describe("v1.4.43 W6 — multi-issue 422 envelope", () => {
    it("surfaces TWO simultaneous validation errors", async () => {
      // Bad username (too short) + bad role enum.
      const res = await PUT(
        jsonReq({ username: "x", role: "GOD" }),
        params("u1"),
      );
      expect(res.status).toBe(422);
      const body = (await res.json()) as {
        data: null;
        error: string;
        details: {
          issues: Array<{ path: string; code: string; message: string }>;
        };
      };
      expect(body.data).toBeNull();
      expect(body.error).toBe("Validation failed");
      expect(body.details.issues.length).toBeGreaterThanOrEqual(2);
      for (const issue of body.details.issues) {
        expect(
          // The declared bounds of a size issue come from the schema.
          Object.keys(issue)
            .filter(
              (k) =>
                ![
                  "minimum",
                  "maximum",
                  "inclusive",
                  "origin",
                  "minimumInclusive",
                  "maximumInclusive",
                ].includes(k),
            )
            .sort(),
        ).toEqual(["code", "message", "path"]);
      }
    });

    it("surfaces THREE simultaneous validation errors", async () => {
      const res = await PUT(
        jsonReq({ username: "x", email: "not-an-email", role: "GOD" }),
        params("u1"),
      );
      expect(res.status).toBe(422);
      const body = (await res.json()) as {
        details: { issues: Array<unknown> };
      };
      expect(body.details.issues.length).toBeGreaterThanOrEqual(3);
    });
  });
});
