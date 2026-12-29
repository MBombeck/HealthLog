/**
 * `createOncePerKey` against a small in-memory table: the order of commit,
 * answer and repeat. The same cases run on the real database, through the two
 * routes, in `tests/integration/routes/create-credential-retries.test.ts`.
 */
import { NextRequest, NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

interface Cell {
  id: string;
  responseStatus: number;
  [column: string]: unknown;
}

const db = vi.hoisted(() => ({
  cells: [] as Cell[],
  credentials: [] as string[],
}));

vi.mock("@/lib/db", () => {
  const matching = (where: Record<string, unknown>) =>
    db.cells.filter((cell) =>
      Object.entries(where).every(([column, value]) => cell[column] === value),
    );
  const prisma = {
    idempotencyKey: {
      findUnique: async (args: {
        where: { userId_key_method_path: Record<string, unknown> };
      }) => matching(args.where.userId_key_method_path)[0] ?? null,
      create: async ({ data }: { data: Cell }) => {
        db.cells.push({ ...data, id: `cell-${db.cells.length}` });
      },
      updateMany: async (args: {
        where: Record<string, unknown>;
        data: Partial<Cell>;
      }) => {
        const hit = matching(args.where);
        for (const cell of hit) Object.assign(cell, args.data);
        return { count: hit.length };
      },
      deleteMany: async ({ where }: { where: Record<string, unknown> }) => {
        const hit = matching(where);
        db.cells = db.cells.filter((cell) => !hit.includes(cell));
        return { count: hit.length };
      },
    },
    $transaction: async (run: (tx: unknown) => Promise<unknown>) => {
      const before = {
        cells: db.cells.map((cell) => ({ ...cell })),
        credentials: [...db.credentials],
      };
      try {
        return await run(prisma);
      } catch (error) {
        Object.assign(db, before);
        throw error;
      }
    },
  };
  return { prisma };
});
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/auth/session", () => ({ getSession: async () => null }));

import { refusalsKeepKey, withIdempotency } from "../idempotency";
import { createOncePerKey } from "../idempotency-claim";

const SECRET = `hls_${"ab".repeat(24)}`;

function request(): NextRequest {
  return new NextRequest("http://localhost/api/share-links", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "idempotency-key": "once-12345678",
    },
    body: JSON.stringify({ label: "Clinic" }),
  });
}

/** A route that creates one credential, then runs `after` and answers. */
function route(steps: {
  before?: () => Response | void | Promise<void>;
  after?: () => Promise<void>;
}) {
  return withIdempotency<[NextRequest]>(
    refusalsKeepKey(async (req: NextRequest) => {
      const refusal = await steps.before?.();
      if (refusal) return refusal;
      const id = await createOncePerKey(req, {
        create: async () => {
          const next = `link-${db.credentials.length}`;
          db.credentials.push(next);
          return next;
        },
        idOf: (row) => row,
        message: async () => "A link exists.",
      });
      await steps.after?.();
      return NextResponse.json(
        { data: { id, token: SECRET }, error: null },
        { status: 201 },
      );
    }),
    async () => "user-1",
  );
}

beforeEach(() => {
  vi.stubEnv("ENCRYPTION_KEYS", "");
  vi.stubEnv("ENCRYPTION_ACTIVE_KEY_ID", "");
  vi.stubEnv("ENCRYPTION_KEY", "0".repeat(64));
  db.cells = [];
  db.credentials = [];
});

async function expectUsedUp(response: Response) {
  expect(response.status).toBe(409);
  expect(response.headers.get("X-Idempotent-Replay")).toBe("true");
  expect(await response.json()).toEqual({
    data: null,
    error: "A link exists.",
    meta: { errorCode: "idempotency.already_created", id: "link-0" },
  });
  expect(db.credentials).toEqual(["link-0"]);
}

describe("createOncePerKey", () => {
  it("answers a repeat with the id of the first row and never the secret", async () => {
    const post = route({});
    expect((await post(request())).status).toBe(201);
    await expectUsedUp(await post(request()));
    expect(JSON.stringify(db.cells)).not.toContain(SECRET);
  });

  it("has used the key up at the commit, before the first answer", async () => {
    const after = vi.fn<() => Promise<void>>();
    const post = route({ after });
    const committed = new Promise<void>((resolve) => {
      after.mockImplementationOnce(() => {
        resolve();
        return new Promise(() => {});
      });
    });
    void post(request());
    await committed;
    await expectUsedUp(await post(request()));
  });

  it("keeps the key used up when the request fails after the commit", async () => {
    const after = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
    after.mockRejectedValueOnce(new Error("audit write failed"));
    const post = route({ after });
    await expect(post(request())).rejects.toThrow("audit write failed");
    await expectUsedUp(await post(request()));
  });

  it.each([401, 422, 429, 503])(
    "leaves the key usable after a %i that created nothing",
    async (status) => {
      const before = vi.fn<() => Response | void>();
      before.mockReturnValueOnce(
        NextResponse.json({ data: null, error: "no" }, { status }),
      );
      const post = route({ before });
      expect((await post(request())).status).toBe(status);
      expect((await post(request())).status).toBe(201);
      expect(db.credentials).toHaveLength(1);
    },
  );

  it("creates nothing when the claim is gone, and answers in progress", async () => {
    const before = vi.fn<() => void>();
    before.mockImplementationOnce(() => {
      db.cells = [];
    });
    const post = route({ before });
    const lost = await post(request());
    expect(lost.status).toBe(409);
    expect(lost.headers.get("X-Idempotent-Replay")).toBe("false");
    expect(db.credentials).toEqual([]);
    expect((await post(request())).status).toBe(201);
  });
});
