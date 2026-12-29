/**
 * A share link or connector token requested twice under one
 * `Idempotency-Key`, against the real database and the real API kit.
 *
 * The answer holds the only copy of the secret and is never stored, so a
 * repeat cannot replay it. It must not mint a second credential either: once
 * the row is committed the key is used up, whether or not the first answer
 * ever left the server.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { POST as postMcpToken } from "@/app/api/mcp/tokens/route";
import { POST as postShareLink } from "@/app/api/share-links/route";
import { auditLog } from "@/lib/auth/audit";
import { resolveServerLocale } from "@/lib/i18n/server-locale";
import { decryptCachedBody } from "@/lib/idempotency-claim";

import { callRoute } from "../../kit/call-route";
import { makeToken, makeUser } from "../../kit/factories";
import { getPrismaClient, truncateAllTables } from "../setup";

// The audit row is written right after the commit and the wording is resolved
// right before the transaction, so these two mark the moments around it.
vi.mock("@/lib/auth/audit", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/auth/audit")>();
  return { ...actual, auditLog: vi.fn(actual.auditLog) };
});
vi.mock("@/lib/i18n/server-locale", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/i18n/server-locale")>();
  return {
    ...actual,
    resolveServerLocale: vi.fn(actual.resolveServerLocale),
  };
});

const prisma = getPrismaClient();
const KEY = "credential-retry-7f3a91c2";
const USED_UP = "idempotency.already_created";

const CREDENTIALS = [
  {
    route: "/api/share-links",
    handler: postShareLink,
    body: {
      label: "Cardiology clinic",
      rangeStart: "2026-01-01T00:00:00Z",
      expiresAt: new Date(Date.now() + 7 * 86_400_000).toISOString(),
    },
    other: {
      label: "Eye clinic",
      rangeStart: "2026-01-01T00:00:00Z",
      expiresAt: new Date(Date.now() + 7 * 86_400_000).toISOString(),
    },
    german: /schon ein Link entstanden/,
    ids: async (userId: string) =>
      (await prisma.clinicianShareLink.findMany({ where: { userId } })).map(
        (row) => row.id,
      ),
  },
  {
    route: "/api/mcp/tokens",
    handler: postMcpToken,
    body: { name: "laptop" },
    other: { name: "desktop" },
    german: /schon ein Token entstanden/,
    ids: async (userId: string) =>
      (
        await prisma.apiToken.findMany({
          where: { userId, permissions: { has: "health:read" } },
        })
      ).map((row) => row.id),
  },
];

beforeEach(() => truncateAllTables(prisma));

describe.each(CREDENTIALS)("POST $route", ({ route, handler, ...c }) => {
  /** The app's own transport: a wildcard Bearer and its language. */
  async function client() {
    const user = await makeUser();
    const auth = await makeToken(user);
    const send = (
      key: string | null = KEY,
      body: unknown = c.body,
      contract?: { skip: string },
    ) =>
      callRoute<{ token: string }>(handler, {
        method: "POST",
        route,
        body,
        auth,
        contract,
        headers: {
          "accept-language": "de",
          ...(key === null ? {} : { "idempotency-key": key }),
        },
      });
    return { send, ids: () => c.ids(user.id) };
  }

  it("refuses a repeat with the id of the one credential and no secret", async () => {
    const { send, ids } = await client();
    const first = await send();
    expect(first.status).toBe(201);
    expect(first.data.token).toBeTruthy();

    const repeat = await send();
    expect(repeat.status).toBe(409);
    expect(repeat.headers.get("x-idempotent-replay")).toBe("true");
    expect(repeat.data).toBeNull();
    expect(repeat.error).toMatch(c.german);
    const [id, ...more] = await ids();
    expect(more).toEqual([]);
    expect(repeat.meta).toMatchObject({ errorCode: USED_UP, id });
    expect(JSON.stringify(repeat.body)).not.toContain(first.data.token);

    const [cell] = await prisma.idempotencyKey.findMany();
    expect(decryptCachedBody(cell.responseBody)).not.toContain(
      first.data.token,
    );
  });

  it("refuses the repeat when the process died after the row was committed", async () => {
    const { send, ids } = await client();
    // The first request never gets past its commit and never answers.
    const committed = new Promise<void>((resolve) => {
      vi.mocked(auditLog).mockImplementationOnce(() => {
        resolve();
        return new Promise(() => {});
      });
    });
    void send();
    await committed;

    const repeat = await send();
    expect(repeat.status).toBe(409);
    expect(repeat.headers.get("x-idempotent-replay")).toBe("true");
    expect(repeat.meta).toMatchObject({ errorCode: USED_UP });
    expect(await ids()).toHaveLength(1);
  });

  it("keeps the in-progress answer while the first request is running", async () => {
    const { send, ids } = await client();
    let finish = () => {};
    const running = new Promise<void>((resolve) => {
      vi.mocked(resolveServerLocale).mockImplementationOnce(() => {
        resolve();
        return new Promise((done) => {
          finish = () => done("en");
        });
      });
    });
    const first = send();
    await running;

    const early = await send();
    expect(early.status).toBe(409);
    expect(early.headers.get("x-idempotent-replay")).toBe("false");
    expect(early.meta?.errorCode).not.toBe(USED_UP);
    expect(await ids()).toEqual([]);

    finish();
    expect((await first).status).toBe(201);
    expect((await send()).meta).toMatchObject({ errorCode: USED_UP });
    expect(await ids()).toHaveLength(1);
  });

  it("creates under the same key after a failure that created nothing", async () => {
    const { send, ids } = await client();
    vi.mocked(resolveServerLocale).mockRejectedValueOnce(new Error("down"));
    const failed = await send(KEY, c.body, {
      skip: "a 500 is not part of the published contract",
    });
    expect(failed.status).toBe(500);
    expect(await ids()).toEqual([]);

    expect((await send()).status).toBe(201);
    expect(await ids()).toHaveLength(1);
  });

  it("rolls the credential back when the key cannot be marked", async () => {
    const { send, ids } = await client();
    // The claim ran out under a slow request and was cleaned up.
    vi.mocked(resolveServerLocale).mockImplementationOnce(async () => {
      await prisma.idempotencyKey.deleteMany();
      return "en";
    });
    const lost = await send();
    expect(lost.status).toBe(409);
    expect(lost.headers.get("x-idempotent-replay")).toBe("false");
    expect(await ids()).toEqual([]);

    expect((await send()).status).toBe(201);
    expect(await ids()).toHaveLength(1);
  });

  it("creates for a new key, a different body and no key", async () => {
    const { send, ids } = await client();
    const requests: Parameters<typeof send>[] = [
      [KEY],
      [`${KEY}-next`],
      [KEY, c.other],
      [null],
      [null],
    ];
    for (const args of requests) {
      expect((await send(...args)).status).toBe(201);
    }
    expect(await ids()).toHaveLength(5);
  });
});
