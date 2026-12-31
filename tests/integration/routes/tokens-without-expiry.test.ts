/**
 * A token without an expiry (#2346), against the real database and through
 * the real API kit: who may have one, what every reader makes of the missing
 * date, and that everything which ends a dated token ends this one too.
 *
 * Mutation check: let `isTokenExpired` answer `false` for a null date and the
 * "must expire" cases fail; let it answer `true` and the ingest cases fail.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { GET as LIST_ALL } from "@/app/api/admin/tokens/route";
import { GET as FHIR_PATIENT } from "@/app/api/fhir/Patient/route";
import { POST as INGEST_MEDICATION } from "@/app/api/ingest/medication/route";
import { POST as MEASUREMENT_BATCH } from "@/app/api/measurements/batch/route";
import { POST as WRITE_MEASUREMENT } from "@/app/api/measurements/route";
import { POST as MINT_MCP } from "@/app/api/mcp/tokens/route";
import { DELETE as REVOKE } from "@/app/api/tokens/[id]/route";
import { POST as MINT_DOCUMENTS } from "@/app/api/tokens/documents/route";
import { POST as MINT_HOMES } from "@/app/api/tokens/environment-home/route";
import { POST as MINT_MEASUREMENTS } from "@/app/api/tokens/measurements/route";
import { POST as MINT_WORKOUTS } from "@/app/api/tokens/workouts/route";
import { GET as LIST } from "@/app/api/tokens/route";
import { requestAccountDeletion } from "@/lib/account-deletion/request";
import { hashToken } from "@/lib/auth/hmac";
import { countLiveTokens, liveTokenWhere } from "@/lib/auth/live-tokens";
import { destroyAllSessions, destroyOtherSessions } from "@/lib/auth/session";
import { deviceHasLiveSignIn } from "@/lib/devices/live-sign-in";
import {
  HC_DEVICE_PLATFORM,
  pairedDeviceWhere,
  unpairedDeviceWhere,
} from "@/lib/health-connect/pairing";
import { cleanupAuthLedgers } from "@/lib/jobs/auth-ledger-cleanup";
import { cleanupExpiredMcpTokens } from "@/lib/jobs/mcp-token-cleanup";
import { resolveMcpAuthContext } from "@/lib/mcp/auth";
import { resolveSetupState } from "@/lib/setup/resolve";

import { callRoute } from "../../kit/call-route";
import {
  makeAdmin,
  makeSession,
  makeToken,
  makeUser,
  type BearerFixture,
  type SessionFixture,
} from "../../kit/factories";
import { getPrismaClient, truncateAllTables } from "../setup";

const prisma = getPrismaClient();

type Minted = { token: string; name: string; expiresAt: string | null };
type Listed = {
  id: string;
  expiresAt: string | null;
  lastUsedAt: string | null;
  state: string;
};

beforeEach(async () => {
  await truncateAllTables(prisma);
  // With a grace window the account is locked, not erased.
  vi.stubEnv("ACCOUNT_DELETION_GRACE_DAYS", "14");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

const MINTS = [
  ["measurements", MINT_MEASUREMENTS, "tokens.measurements.create"],
  ["workouts", MINT_WORKOUTS, "tokens.workouts.create"],
  ["documents", MINT_DOCUMENTS, "tokens.documents.create"],
  ["environment-home", MINT_HOMES, "tokens.environment_home.create"],
] as const;

async function mintLasting(session: SessionFixture): Promise<BearerFixture> {
  const res = await callRoute<Minted>(MINT_MEASUREMENTS, {
    method: "POST",
    route: "/api/tokens/measurements",
    body: { name: "Scale", expiresInDays: null },
    auth: session,
  });
  expect(res.status).toBe(201);
  const row = await prisma.apiToken.findUniqueOrThrow({
    where: { tokenHash: hashToken(res.data.token) },
  });
  return {
    kind: "bearer",
    userId: session.userId,
    tokenId: row.id,
    token: res.data.token,
    permissions: row.permissions,
  };
}

const weigh = (auth: BearerFixture, value = 80, key?: string) =>
  callRoute<{ id: string }>(WRITE_MEASUREMENT, {
    method: "POST",
    route: "/api/measurements",
    body: {
      type: "WEIGHT",
      value,
      measuredAt: "2026-12-01T07:00:00.000Z",
    },
    ...(key ? { headers: { "idempotency-key": key } } : {}),
    auth,
  });

/** A row as only a hand in the database could leave it. */
async function undate(token: BearerFixture): Promise<BearerFixture> {
  await prisma.apiToken.update({
    where: { id: token.tokenId },
    data: { expiresAt: null },
  });
  return token;
}

describe("creating one", () => {
  it.each(MINTS)(
    "%s: null means none, nothing named stays a year, and the audit row says which",
    async (path, handler, action) => {
      const owner = await makeUser();
      const session = await makeSession(owner);
      const mint = (body: object) =>
        callRoute<Minted>(handler, {
          method: "POST",
          route: `/api/tokens/${path}`,
          body,
          auth: session,
        });

      const lasting = await mint({ name: "Bridge", expiresInDays: null });
      expect(lasting.status).toBe(201);
      expect(lasting.data.expiresAt).toBeNull();
      const dated = await mint({ name: "Script" });
      const days =
        (Date.parse(dated.data.expiresAt ?? "") - Date.now()) / 86_400_000;
      expect(Math.round(days)).toBe(365);
      expect((await mint({ name: "Long", expiresInDays: 366 })).status).toBe(
        422,
      );

      const audits = await prisma.auditLog.findMany({
        where: { userId: owner.id, action },
        orderBy: { createdAt: "asc" },
      });
      expect(
        audits.map((row) => JSON.parse(row.details ?? "{}").noExpiry),
      ).toEqual([true, false]);
    },
  );

  it("is refused for an assistant's token", async () => {
    const session = await makeSession(await makeUser());
    const res = await callRoute(MINT_MCP, {
      method: "POST",
      route: "/api/mcp/tokens",
      body: { name: "Assistant", expiresInDays: null },
      auth: session,
    });
    expect(res.status).toBe(422);
    expect(await prisma.apiToken.count()).toBe(0);
  });
});

describe("using one", () => {
  it("writes, replays by idempotency key, and lists as active with its last use", async () => {
    const owner = await makeUser();
    const session = await makeSession(owner);
    const scale = await mintLasting(session);

    const first = await weigh(scale, 80, "scale-reading-1");
    expect(first.status).toBe(201);
    const again = await weigh(scale, 80, "scale-reading-1");
    expect([again.status, again.error]).toEqual([201, null]);
    expect(again.data.id).toBe(first.data.id);
    expect(await prisma.measurement.count()).toBe(1);

    const lists = [
      await callRoute<Listed[]>(LIST, {
        method: "GET",
        route: "/api/tokens",
        auth: session,
      }),
      await callRoute<Listed[]>(LIST_ALL, {
        method: "GET",
        route: "/api/admin/tokens",
        auth: await makeSession(await makeAdmin()),
        contract: { skip: "admin routes are not in the published contract" },
      }),
    ];
    for (const list of lists) {
      expect(list.data).toHaveLength(1);
      expect(list.data[0]).toMatchObject({
        id: scale.tokenId,
        expiresAt: null,
        state: "active",
      });
      expect(list.data[0].lastUsedAt).not.toBeNull();
    }
  });

  it("survives the clean-up jobs, years later", async () => {
    const owner = await makeUser();
    const scale = await mintLasting(await makeSession(owner));
    await cleanupAuthLedgers(prisma, new Date("2036-01-01T00:00:00Z"));
    await cleanupExpiredMcpTokens(prisma);
    expect((await weigh(scale)).status).toBe(201);
  });

  it("reaches no further than a dated one", async () => {
    const scale = await mintLasting(await makeSession(await makeUser()));
    const res = await callRoute(LIST, {
      method: "GET",
      route: "/api/tokens",
      auth: scale,
    });
    expect(res.status).toBe(403);
  });
});

describe("a missing date on a token that must expire", () => {
  it("refuses a sign-in token on every wire and lists it as expired", async () => {
    const owner = await makeUser();
    const phone = await undate(await makeToken(owner));

    const rest = await callRoute(LIST, {
      method: "GET",
      route: "/api/tokens",
      auth: phone,
    });
    expect(rest.status).toBe(401);
    expect(rest.meta?.errorCode).toBe("auth.token.expired");
    const ingest = await callRoute(INGEST_MEDICATION, {
      method: "POST",
      route: "/api/ingest/medication",
      body: { medicationName: "Sample" },
      auth: phone,
    });
    expect(ingest.status).toBe(401);
    await expect(resolveMcpAuthContext(phone.token)).rejects.toMatchObject({
      reason: "expired",
    });

    const listed = await callRoute<Listed[]>(LIST, {
      method: "GET",
      route: "/api/tokens",
      auth: await makeSession(owner),
    });
    expect(listed.data[0].state).toBe("expired");
  });

  it("refuses an MCP and a FHIR token", async () => {
    const owner = await makeUser();
    const assistant = await undate(
      await makeToken(owner, { permissions: ["health:read"] }),
    );
    await expect(resolveMcpAuthContext(assistant.token)).rejects.toMatchObject({
      reason: "expired",
    });
    const reader = await undate(
      await makeToken(owner, { permissions: ["fhir:read"] }),
    );
    const res = await callRoute(FHIR_PATIENT, {
      method: "GET",
      route: "/api/fhir/Patient",
      auth: reader,
      contract: { skip: "a FHIR error body, not the envelope" },
    });
    expect(res.status).toBe(401);
  });

  it("is live in no query either", async () => {
    const owner = await makeUser();
    const now = new Date();
    await undate(await makeToken(owner));
    await undate(await makeToken(owner, { permissions: ["health:read"] }));
    expect(await countLiveTokens(prisma, now)).toBe(0);
    await undate(
      await makeToken(owner, { permissions: ["measurements:write"] }),
    );
    await makeToken(owner);
    expect(await countLiveTokens(prisma, now)).toBe(2);
    const count = (scope: string) =>
      prisma.apiToken.count({ where: liveTokenWhere(scope, now) });
    expect(await count("measurements:write")).toBe(1);
    expect(await count("health:read")).toBe(0);
  });

  it("pairs no Android phone and is no connection", async () => {
    const owner = await makeUser();
    const phone = await makeToken(owner, {
      permissions: ["health-connect:write"],
    });
    await prisma.device.create({
      data: {
        userId: owner.id,
        platform: HC_DEVICE_PLATFORM,
        token: "hc:undated-phone",
        bundleId: "dev.healthlog.sync",
        apiTokenId: phone.tokenId,
      },
    });
    const seen = async () => {
      const now = new Date();
      const state = await resolveSetupState(owner.id, { browser: false });
      return {
        paired: await prisma.device.count({ where: pairedDeviceWhere(now) }),
        unpaired: await prisma.device.count({
          where: unpairedDeviceWhere(now),
        }),
        source: state.person.tasks.find((task) => task.id === "source")?.status,
      };
    };
    expect(await seen()).toEqual({ paired: 1, unpaired: 0, source: "done" });
    await undate(phone);
    expect(await seen()).toEqual({ paired: 0, unpaired: 1, source: "todo" });
  });

  it("keeps no phone signed in after its refresh token was used", async () => {
    const owner = await makeUser();
    const access = await makeToken(owner);
    await prisma.refreshToken.create({
      data: {
        userId: owner.id,
        tokenHash: hashToken("hlr_undated"),
        deviceId: "phone-1",
        accessTokenHash: hashToken(access.token),
        expiresAt: new Date("2099-01-01T00:00:00Z"),
        usedAt: new Date(),
      },
    });
    const device = { userId: owner.id, token: "phone-1" };
    expect(await deviceHasLiveSignIn(prisma, device)).toBe(true);
    await undate(access);
    expect(await deviceHasLiveSignIn(prisma, device)).toBe(false);
  });
});

describe("a bridge in a retry loop", () => {
  it("uses up its own batch allowance, not the phone's", async () => {
    const owner = await makeUser();
    const scale = await makeToken(owner, {
      permissions: ["measurements:write"],
    });
    const phone = await makeToken(owner);
    const spent = (key: string) =>
      prisma.rateLimit.create({
        data: { key, count: 60, resetAt: new Date(Date.now() + 60_000) },
      });
    const send = (auth: BearerFixture) =>
      callRoute(MEASUREMENT_BATCH, {
        method: "POST",
        route: "/api/measurements/batch",
        body: {
          entries: [
            {
              hkIdentifier: "HKQuantityTypeIdentifierBodyMass",
              value: 81.4,
              unit: "kg",
              startDate: "2026-05-09T07:30:00.000Z",
              endDate: "2026-05-09T07:30:00.000Z",
              externalId: "uuid-bucket-001",
            },
          ],
        },
        auth,
      });
    await spent(`measurements:batch:bridge:${owner.id}`);
    expect((await send(scale)).status).toBe(429);
    expect((await send(phone)).status).toBe(200);
  });
});

describe("ending one", () => {
  const endings: Record<
    string,
    (session: SessionFixture, scale: BearerFixture) => Promise<unknown>
  > = {
    "a revoke": (session, scale) =>
      callRoute(REVOKE, {
        method: "DELETE",
        route: "/api/tokens/{id}",
        params: { id: scale.tokenId },
        auth: session,
      }),
    // What a password change, a reset and an administrator's sign-out run.
    "a password change": (session) => destroyAllSessions(session.userId),
    "sign out everywhere": (session) =>
      destroyOtherSessions(
        session.userId,
        { kind: "session", sessionId: session.sessionId },
        { reach: "everything" },
      ),
    "asking to delete the account": (session) =>
      requestAccountDeletion({
        userId: session.userId,
        targetIsAdmin: false,
        requestedById: session.userId,
        inTransaction: async () => {},
      }),
  };

  it.each(Object.entries(endings))("%s", async (_name, end) => {
    const session = await makeSession(await makeUser());
    const scale = await mintLasting(session);
    expect((await weigh(scale, 80)).status).toBe(201);

    await end(session, scale);

    expect((await weigh(scale, 81)).status).toBe(401);
    expect(await prisma.measurement.count()).toBe(1);
    const row = await prisma.apiToken.findUniqueOrThrow({
      where: { id: scale.tokenId },
    });
    expect(row.revoked).toBe(true);
  });

  it("deleting the account row takes it along", async () => {
    const owner = await makeUser();
    await mintLasting(await makeSession(owner));
    await prisma.user.delete({ where: { id: owner.id } });
    expect(await prisma.apiToken.count()).toBe(0);
  });
});
