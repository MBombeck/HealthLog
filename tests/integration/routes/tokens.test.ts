/**
 * `/api/tokens` and `/api/tokens/{id}` — list and revoke the caller's API
 * tokens, against the real database and through the real API kit.
 *
 * The decisions pinned here are the ones a person relies on when they go
 * looking for a credential to kill:
 *   - the list carries every token the account holds, revoked ones included,
 *     newest first, and never anyone else's;
 *   - the list is not gated on the operator's instance-wide API switch,
 *     because that switch does not stop a token authenticating, which the
 *     Bearer case below proves by authenticating with one while it is off;
 *   - the revoke reaches only the caller's own rows, and a revoked token
 *     stops authenticating on the very next request;
 *   - no revoke hangs on what guards the issuing: neither the operator's
 *     switch nor a spent limit on creating keeps a credential alive.
 */
import { beforeEach, describe, expect, it } from "vitest";

import { GET } from "@/app/api/tokens/route";
import { DELETE } from "@/app/api/tokens/[id]/route";
import { GET as LIST_CONNECTIONS } from "@/app/api/mcp/connections/route";
import { DELETE as REVOKE_CONNECTION } from "@/app/api/mcp/connections/[id]/route";
import { GET as LIST_MCP_TOKENS } from "@/app/api/mcp/tokens/route";
import { DELETE as REVOKE_MCP_TOKEN } from "@/app/api/mcp/tokens/[id]/route";
import { PUT as PUT_API_ENDPOINT } from "@/app/api/medications/[id]/api-endpoint/route";
import { DELETE as REVOKE_SHARE_LINK } from "@/app/api/share-links/[id]/route";

import { callRoute } from "../../kit/call-route";
import { makeSession, makeToken, makeUser } from "../../kit/factories";
import { getPrismaClient, truncateAllTables } from "../setup";

const prisma = getPrismaClient();

type TokenRow = {
  id: string;
  name: string;
  permissions: string[];
  revoked: boolean;
  createdAt: string;
};

beforeEach(async () => {
  await truncateAllTables(prisma);
});

async function switchApi(enabled: boolean): Promise<void> {
  await prisma.appSettings.upsert({
    where: { id: "singleton" },
    create: { id: "singleton", apiGlobal: enabled },
    update: { apiGlobal: enabled },
  });
}

describe("GET /api/tokens", () => {
  it("lists the caller's tokens newest first, revoked ones included, and nobody else's", async () => {
    const owner = await makeUser();
    const other = await makeUser();
    const older = await makeToken(owner, { name: "older" });
    const newer = await makeToken(owner, { name: "newer" });
    await prisma.apiToken.update({
      where: { id: older.tokenId },
      data: { revoked: true, createdAt: new Date("2026-01-01T00:00:00Z") },
    });
    await makeToken(other, { name: "not yours" });

    const res = await callRoute<TokenRow[]>(GET, {
      method: "GET",
      route: "/api/tokens",
      auth: await makeSession(owner),
    });

    expect(res.status).toBe(200);
    expect(res.data.map((t) => [t.id, t.name, t.revoked])).toEqual([
      [newer.tokenId, "newer", false],
      [older.tokenId, "older", true],
    ]);
  });

  it("answers a Bearer caller while the operator has the API switched off", async () => {
    // The premise of the ungated list: the switch does not stop a token from
    // authenticating. Proven by authenticating with one while it is off.
    const owner = await makeUser();
    const phone = await makeToken(owner, { name: "phone" });
    await switchApi(false);

    const res = await callRoute<TokenRow[]>(GET, {
      method: "GET",
      route: "/api/tokens",
      auth: phone,
    });

    expect(res.status).toBe(200);
    expect(res.data.map((t) => t.id)).toEqual([phone.tokenId]);
  });

  it("refuses a narrow token that does not name this route's scope", async () => {
    const owner = await makeUser();
    const ingest = await makeToken(owner, {
      permissions: ["measurements:write"],
    });

    const res = await callRoute(GET, {
      method: "GET",
      route: "/api/tokens",
      auth: ingest,
    });

    expect(res.status).toBe(403);
    expect(res.meta?.errorCode).toBe("auth.scope.insufficient");
    expect(res.data).toBeNull();
  });
});

describe("DELETE /api/tokens/{id}", () => {
  it("revokes the caller's token, keeps the row listed, and the token stops authenticating", async () => {
    const owner = await makeUser();
    const session = await makeSession(owner);
    const phone = await makeToken(owner, { name: "phone" });

    const before = await callRoute(GET, {
      method: "GET",
      route: "/api/tokens",
      auth: phone,
    });
    expect(before.status).toBe(200);

    const res = await callRoute<{ revoked: boolean }>(DELETE, {
      method: "DELETE",
      route: "/api/tokens/{id}",
      params: { id: phone.tokenId },
      auth: session,
    });

    expect(res.status).toBe(200);
    expect(res.data).toEqual({ revoked: true });
    const row = await prisma.apiToken.findUniqueOrThrow({
      where: { id: phone.tokenId },
    });
    expect(row.revoked).toBe(true);

    const listed = await callRoute<TokenRow[]>(GET, {
      method: "GET",
      route: "/api/tokens",
      auth: session,
    });
    expect(listed.data).toEqual([
      expect.objectContaining({ id: phone.tokenId, revoked: true }),
    ]);

    const after = await callRoute(GET, {
      method: "GET",
      route: "/api/tokens",
      auth: phone,
    });
    expect(after.status).toBe(401);
  });

  it("answers 404 for another account's token and leaves it live", async () => {
    const owner = await makeUser();
    const other = await makeUser();
    const theirs = await makeToken(other);

    const res = await callRoute(DELETE, {
      method: "DELETE",
      route: "/api/tokens/{id}",
      params: { id: theirs.tokenId },
      auth: await makeSession(owner),
    });

    expect(res.status).toBe(404);
    const row = await prisma.apiToken.findUniqueOrThrow({
      where: { id: theirs.tokenId },
    });
    expect(row.revoked).toBe(false);
  });
});

describe("revoking while the operator has the API switched off", () => {
  it("ends a token, a connector token and a medication's ingest token", async () => {
    const owner = await makeUser();
    const session = await makeSession(owner);
    const phone = await makeToken(owner);
    const connector = await makeToken(owner, { permissions: ["health:read"] });
    const medication = await prisma.medication.create({
      data: { userId: owner.id, name: "Sample", dose: "1 mg" },
    });
    const ingest = await makeToken(owner, {
      permissions: ["medication:ingest", `medication:${medication.id}:ingest`],
    });
    await switchApi(false);

    const listed = await callRoute<TokenRow[]>(LIST_MCP_TOKENS, {
      method: "GET",
      route: "/api/mcp/tokens",
      auth: session,
    });
    expect(listed.data?.map((row) => row.id)).toEqual([connector.tokenId]);

    const answers = [
      await callRoute(DELETE, {
        method: "DELETE",
        route: "/api/tokens/{id}",
        params: { id: phone.tokenId },
        auth: session,
      }),
      await callRoute(REVOKE_MCP_TOKEN, {
        method: "DELETE",
        route: "/api/mcp/tokens/{id}",
        params: { id: connector.tokenId },
        auth: session,
      }),
      await callRoute(PUT_API_ENDPOINT, {
        method: "PUT",
        route: "/api/medications/{id}/api-endpoint",
        params: { id: medication.id },
        body: { enabled: false },
        auth: session,
      }),
    ];
    expect(answers.map((res) => res.status)).toEqual([200, 200, 200]);
    const rows = await prisma.apiToken.findMany({
      where: {
        id: { in: [phone.tokenId, connector.tokenId, ingest.tokenId] },
      },
    });
    expect(rows.map((row) => row.revoked)).toEqual([true, true, true]);

    // Issuing is what the switch stops.
    const enable = await callRoute(PUT_API_ENDPOINT, {
      method: "PUT",
      route: "/api/medications/{id}/api-endpoint",
      params: { id: medication.id },
      body: { enabled: true },
      auth: session,
    });
    expect(enable.status).toBe(403);
  });

  it("lists a connector connection and ends it with its tokens", async () => {
    const owner = await makeUser();
    const session = await makeSession(owner);
    const connection = await prisma.mcpOAuthConnection.create({
      data: {
        userId: owner.id,
        clientId: "client-1",
        clientName: "Sample",
        scope: "health:read",
        resource: "https://health.example/mcp",
        currentJti: "jti-1",
      },
    });
    await switchApi(false);

    const listed = await callRoute<Array<{ id: string }>>(LIST_CONNECTIONS, {
      method: "GET",
      route: "/api/mcp/connections",
      auth: session,
    });
    expect(listed.data?.map((row) => row.id)).toEqual([connection.id]);

    const res = await callRoute(REVOKE_CONNECTION, {
      method: "DELETE",
      route: "/api/mcp/connections/{id}",
      params: { id: connection.id },
      auth: session,
    });
    expect(res.status).toBe(200);
    const row = await prisma.mcpOAuthConnection.findUniqueOrThrow({
      where: { id: connection.id },
    });
    expect(row.revokedAt).not.toBeNull();
  });
});

describe("DELETE /api/share-links/{id}", () => {
  it("revokes after the hour's links have all been created", async () => {
    const owner = await makeUser();
    const link = await prisma.clinicianShareLink.create({
      data: {
        userId: owner.id,
        tokenHash: "hash-1",
        expiresAt: new Date(Date.now() + 86_400_000),
        label: "Practice",
        rangeStart: new Date(Date.now() - 86_400_000),
        sectionsJson: {},
      },
    });
    await prisma.rateLimit.create({
      data: {
        key: `share-link:${owner.id}`,
        count: 20,
        resetAt: new Date(Date.now() + 3_600_000),
      },
    });

    const res = await callRoute(REVOKE_SHARE_LINK, {
      method: "DELETE",
      route: "/api/share-links/{id}",
      params: { id: link.id },
      auth: await makeSession(owner),
    });
    expect(res.status).toBe(200);
  });
});
