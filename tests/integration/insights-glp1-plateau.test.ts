/**
 * `GET /api/insights/glp1-plateau`, against Postgres, for a delegate.
 *
 * The plateau note sits on the medication detail page, which a read grant
 * over the whole record opens. A refusal inside a shared record is the
 * grant-loss code, so the route answers at read level over the whole record
 * and still refuses a grant scoped to sections. All data invented.
 */
import { beforeEach, describe, expect, it } from "vitest";

import { GET as getPlateau } from "@/app/api/insights/glp1-plateau/route";
import { __resetAllCachesForTests } from "@/lib/cache/server-cache";

import { callRoute, type RouteAuth } from "../kit/call-route";
import { makeGrant, makeSession, makeUser } from "../kit/factories";
import { getPrismaClient, switchSessionTo, truncateAllTables } from "./setup";

const prisma = getPrismaClient();

function plateau(auth: RouteAuth) {
  return callRoute<{ plateau: unknown; windowDays: number }>(getPlateau, {
    method: "GET",
    route: "/api/insights/glp1-plateau",
    auth,
  });
}

beforeEach(async () => {
  await truncateAllTables(prisma);
  __resetAllCachesForTests();
});

describe("GET /api/insights/glp1-plateau", () => {
  it("answers a delegate whose grant over the whole record only reads", async () => {
    const owner = await makeUser();
    const delegate = await makeUser();
    await makeGrant(owner, delegate);
    const auth = await makeSession(delegate);
    await switchSessionTo(auth.sessionId, owner.id);

    const res = await plateau(auth);
    expect(res.status).toBe(200);
    expect(res.data.plateau).toBeNull();
  });

  it("refuses a delegate whose grant covers sections only", async () => {
    const owner = await makeUser();
    const delegate = await makeUser();
    await makeGrant(owner, delegate, {
      access: "MANAGE",
      scopeJson: ["medications"],
    });
    const auth = await makeSession(delegate);
    await switchSessionTo(auth.sessionId, owner.id);

    expect((await plateau(auth)).status).toBe(403);
  });
});
