/**
 * Which token kinds may live without an expiry (#2346), scope by scope. The
 * table covers every scope that has a word in the token list, so a new scope
 * cannot arrive without a decision here.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ prisma: {} }));

import { SCOPE_LABEL_KEY } from "@/components/settings/access-table";
import { issueApiToken } from "@/lib/auth/issue-token";
import { mayLackExpiry } from "@/lib/auth/token-lifetime";
import { createMcpTokenSchema } from "@/lib/validations/mcp";

const DECISIONS: Record<string, boolean> = {
  "measurements:write": true,
  "workouts:write": true,
  "documents:write": true,
  "environment:home:activate": true,
  "medication:ingest": true,
  "*": false,
  "health:read": false,
  "health:write": false,
  "fhir:read": false,
  "health-connect:write": false,
  "profile:read": false,
};

const create = vi.fn();
const db = { apiToken: { create } } as unknown as NonNullable<
  Parameters<typeof issueApiToken>[1]
>;

const mint = (
  permissions: string[] | undefined,
  expiresInDays: number | null,
) =>
  issueApiToken(
    { userId: "u1", name: "Scale", permissions, expiresInDays },
    db,
  );

beforeEach(() => {
  vi.stubEnv("API_TOKEN_HMAC_KEY", "k".repeat(64));
  create.mockReset().mockResolvedValue({ id: "t1" });
});

describe("the scopes that may lack an expiry", () => {
  it("has a decision for every scope a token can hold", () => {
    expect(Object.keys(DECISIONS).sort()).toEqual(
      SCOPE_LABEL_KEY.map(([scope]) => scope).sort(),
    );
  });

  it.each(Object.entries(DECISIONS))("%s: %s", async (scope, allowed) => {
    expect(mayLackExpiry([scope])).toBe(allowed);
    if (allowed) {
      expect((await mint([scope], null)).expiresAt).toBeNull();
      expect(create.mock.calls[0][0].data.expiresAt).toBeNull();
    } else {
      await expect(mint([scope], null)).rejects.toThrow(/needs an expiry/);
      expect(create).not.toHaveBeenCalled();
    }
  });

  it("admits the per-medication pair and no look-alike", () => {
    expect(mayLackExpiry(["medication:ingest", "medication:m1:ingest"])).toBe(
      true,
    );
    expect(mayLackExpiry(["medication:m1:read"])).toBe(false);
    expect(mayLackExpiry(["measurements:write", "health:read"])).toBe(false);
    expect(mayLackExpiry([])).toBe(false);
  });
});

describe("issueApiToken", () => {
  it("refuses a token without scopes named, which would be full access", async () => {
    await expect(mint(undefined, null)).rejects.toThrow(/needs an expiry/);
  });

  it("still dates every token that asks for days or for nothing", async () => {
    expect((await mint(["*"], 1)).expiresAt).toBeInstanceOf(Date);
    const issued = await issueApiToken({ userId: "u1", name: "Phone" }, db);
    expect(issued.expiresAt.getTime()).toBeGreaterThan(Date.now());
  });
});

it("refuses null in the MCP mint's body", () => {
  expect(
    createMcpTokenSchema.safeParse({ name: "Assistant", expiresInDays: null })
      .success,
  ).toBe(false);
});
