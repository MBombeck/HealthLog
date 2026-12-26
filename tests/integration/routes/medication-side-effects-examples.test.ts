/**
 * One request and one answer per side-effect route, as files.
 *
 * The native app checks its reader against the same files, so a change to the
 * wire shows here as a diff before it reaches an app. They are written by
 * this test (delete one and run it outside CI), never by hand. All data is
 * invented; what the server draws at random (a new row's id, its
 * `createdAt`, the request id) is replaced by a fixed value.
 */
import { beforeEach, describe, expect, it } from "vitest";

import { GET, POST } from "@/app/api/medications/[id]/side-effects/route";
import { DELETE } from "@/app/api/medications/[id]/side-effects/[logId]/route";
import { encryptNote } from "@/lib/crypto/note-cipher";

import { callRoute, type HttpMethod } from "../../kit/call-route";
import {
  makeMedication,
  makeToken,
  makeUser,
  type BearerFixture,
} from "../../kit/factories";
import { getPrismaClient, truncateAllTables } from "../setup";

const prisma = getPrismaClient();
const LIST = "/api/medications/{id}/side-effects";
const ITEM = "/api/medications/{id}/side-effects/{logId}";

let auth: BearerFixture;

beforeEach(async () => {
  await truncateAllTables(prisma);
  const owner = await makeUser({ id: "cm4usr01" });
  auth = await makeToken(owner);
  await makeMedication(owner, { id: "cm4med01", name: "Example tablet" });
  await makeMedication(owner, {
    id: "cm4med02",
    name: "Example injection",
    deliveryForm: "INJECTION",
  });
  await makeMedication(owner, {
    id: "cm4med03",
    name: "Example GLP-1",
    treatmentClass: "GLP1",
    deliveryForm: "INJECTION",
  });
  const row = { userId: owner.id, medicationId: "cm4med01" };
  await prisma.medicationSideEffect.createMany({
    data: [
      {
        ...row,
        id: "cm4se001",
        category: "GI",
        entry: "NAUSEA",
        severity: 1,
        occurredAt: new Date("2026-12-18T07:00:00.000Z"),
        createdAt: new Date("2026-12-18T07:02:11.480Z"),
      },
      {
        ...row,
        id: "cm4se002",
        category: "GENERAL",
        entry: "OTHER",
        severity: 2,
        occurredAt: new Date("2026-12-20T18:30:00.000Z"),
        createdAt: new Date("2026-12-20T18:31:04.112Z"),
        notesEncrypted: encryptNote("Dry mouth"),
      },
    ],
  });
});

/** Replaces what the server draws at random in the answer to a write. */
function settled(value: unknown, isNewRow: boolean): unknown {
  return JSON.parse(
    JSON.stringify(value, (key, v: unknown) => {
      if (key === "requestId") return "00000000-0000-4000-8000-000000000000";
      if (isNewRow && key === "id") return "cm4se003";
      if (isNewRow && key === "createdAt") return "2026-12-24T09:00:00.000Z";
      return v;
    }),
  );
}

async function example(
  name: string,
  handler: Parameters<typeof callRoute>[0],
  request: {
    method: HttpMethod;
    route: string;
    params: Record<string, string>;
    query?: Record<string, string | number>;
    headers?: Record<string, string>;
    body?: Record<string, unknown>;
  },
): Promise<number> {
  const answer = await callRoute(handler, { ...request, auth });
  const file = (kind: string, value: unknown) =>
    expect(`${JSON.stringify(value, null, 2)}\n`).toMatchFileSnapshot(
      `../__golden__/side-effects-wire/${name}.${kind}.json`,
    );
  await file("request", request);
  await file("response", {
    status: answer.status,
    body: settled(answer.body, answer.status === 201),
  });
  return answer.status;
}

describe("side-effect wire examples", () => {
  it("lists a tablet's log with what it offers", async () => {
    expect(
      await example("get-side-effects", GET, {
        method: "GET",
        route: LIST,
        params: { id: "cm4med01" },
        query: { limit: 50 },
        headers: { "accept-language": "en" },
      }),
    ).toBe(200);
  });

  it("lists the empty log of an injection, in German", async () => {
    expect(
      await example("get-side-effects-injection-de", GET, {
        method: "GET",
        route: LIST,
        params: { id: "cm4med02" },
        headers: { "accept-language": "de" },
      }),
    ).toBe(200);
  });

  it("lists the empty log of a GLP-1 medication", async () => {
    expect(
      await example("get-side-effects-glp1", GET, {
        method: "GET",
        route: LIST,
        params: { id: "cm4med03" },
        headers: { "accept-language": "en" },
      }),
    ).toBe(200);
  });

  it("logs an entry", async () => {
    expect(
      await example("post-side-effects", POST, {
        method: "POST",
        route: LIST,
        params: { id: "cm4med01" },
        headers: { "accept-language": "en" },
        body: {
          entry: "SKIN_REACTION",
          severity: 3,
          occurredAt: "2026-12-23T20:15:00+01:00",
          notes: "Left forearm",
        },
      }),
    ).toBe(201);
  });

  it("refuses Other without a note", async () => {
    expect(
      await example("post-side-effects-note-missing", POST, {
        method: "POST",
        route: LIST,
        params: { id: "cm4med01" },
        headers: { "accept-language": "en" },
        body: { entry: "OTHER", severity: 2 },
      }),
    ).toBe(422);
  });

  it("removes an entry", async () => {
    expect(
      await example("delete-side-effects-logid", DELETE, {
        method: "DELETE",
        route: ITEM,
        params: { id: "cm4med01", logId: "cm4se002" },
      }),
    ).toBe(200);
  });
});
