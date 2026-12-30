/**
 * "View and add" adds: a delegate with that level may enter what the record
 * does not hold yet, and neither replaces a stored entry nor brings back one
 * the owner deleted. Every add-only route that writes onto a key it may find
 * taken is driven here through its real handler; `sharing-surface-guard`
 * holds the list of such routes. Replacing and restoring need "manage".
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

import { cookieJar, headerJar } from "./mock-next-headers";
import { getPrismaClient, switchSessionTo, truncateAllTables } from "./setup";

vi.mock("next/headers", async () => {
  const { cookieJar, headerJar } = await import("./mock-next-headers");
  return {
    headers: vi.fn(async () => ({
      get: (name: string) => headerJar.get(name.toLowerCase()) ?? null,
    })),
    cookies: vi.fn(async () => ({
      get: (name: string) => {
        const value = cookieJar.get(name);
        return value ? { name, value } : undefined;
      },
      set: (name: string, value: string) => cookieJar.set(name, value),
      delete: (name: string) => cookieJar.delete(name),
    })),
  };
});

const OWNER = "add-only-owner";
const HELPER = "add-only-helper";
const day = (n: number) =>
  new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
const NIGHT = day(3);
const AT = `${NIGHT}T06:00:00.000Z`;

async function signIn(userId: string) {
  const session = await getPrismaClient().session.create({
    data: { userId, expiresAt: new Date(Date.now() + 86_400_000) },
  });
  cookieJar.set("healthlog_session", session.id);
  return session;
}

/** Sign in as the helper, inside the owner's record. */
async function helperWith(access: "WRITE" | "MANAGE") {
  const { inviteGrant, acceptGrant } = await import("@/lib/sharing/grants");
  const { id } = await inviteGrant({
    grantorId: OWNER,
    granteeId: HELPER,
    access,
    scope: null,
  });
  await acceptGrant({ grantId: id, granteeId: HELPER });
  await switchSessionTo((await signIn(HELPER)).id, OWNER);
  return id;
}

type Send = (value: number) => Promise<Response>;

async function post(body: unknown) {
  const { POST } = await import("@/app/api/measurements/route");
  return POST(
    new NextRequest("http://localhost/api/measurements", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
}

const rate: Send = async (rating) => {
  const { PUT } = await import("@/app/api/sleep/rating/route");
  return PUT(
    new NextRequest("http://localhost/api/sleep/rating", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ date: NIGHT, rating }),
    }),
  );
};
const pap: Send = (value) => post({ type: "PAP_AHI", value, measuredAt: AT });

/** One entry per key, sent again on the same key with another value. */
const KEYED: Record<string, { send: Send; first: number; second: number }> = {
  "a night's rating": { send: rate, first: 2, second: 5 },
  "a sleep apnea figure": { send: pap, first: 3, second: 9 },
  "a sleep apnea figure in an array": {
    send: (value) =>
      post([
        { type: "PAP_AHI", value, measuredAt: AT },
        { type: "PAP_LEAK", value: 12, measuredAt: AT },
      ]),
    first: 3,
    second: 9,
  },
  "a named sleep stage": {
    send: (minutes) =>
      post({
        type: "SLEEP_DURATION",
        sleepStage: "DEEP",
        measuredAt: AT,
        value: minutes,
      }),
    first: 40,
    second: 55,
  },
};

const rows = () =>
  getPrismaClient().measurement.findMany({
    where: { userId: OWNER },
    orderBy: [{ type: "asc" }, { id: "asc" }],
  });

async function expectRefused(res: Response) {
  expect(res.status).toBe(403);
  const { meta } = (await res.json()) as { meta?: { errorCode?: string } };
  expect(meta?.errorCode).toBe("sharing.not_permitted");
}

beforeEach(async () => {
  await truncateAllTables(getPrismaClient());
  cookieJar.clear();
  headerJar.clear();
  for (const id of [OWNER, HELPER]) {
    await getPrismaClient().user.create({
      data: {
        id,
        username: id,
        email: `${id}@example.test`,
        timezone: "UTC",
      },
    });
  }
});

describe.each(Object.entries(KEYED))("add-only and %s", (_name, entry) => {
  it("adds it where there is none, and does not replace it afterwards", async () => {
    await helperWith("WRITE");
    expect((await entry.send(entry.first)).status).toBe(201);
    const before = await rows();
    expect(before.length).toBeGreaterThan(0);
    // Its own entry included: no add-only surface corrects a stored entry.
    await expectRefused(await entry.send(entry.second));
    expect(await rows()).toEqual(before);
  });

  it("leaves the owner's entry as it is", async () => {
    await signIn(OWNER);
    expect((await entry.send(entry.first)).status).toBe(201);
    const before = await rows();
    await helperWith("WRITE");
    await expectRefused(await entry.send(entry.second));
    expect(await rows()).toEqual(before);
  });

  it("is replaced by a delegate who manages the record", async () => {
    await signIn(OWNER);
    await entry.send(entry.first);
    const [before] = await rows();
    await helperWith("MANAGE");
    expect((await entry.send(entry.second)).status).toBe(200);
    const after = (await rows()).find((r) => r.id === before!.id);
    expect(after?.value).not.toBe(before!.value);
  });
});

/** Entries whose key a deleted row still holds. */
const DELETED: Record<string, Send> = {
  "a night's rating": rate,
  "a sleep apnea figure": pap,
  "a reading": (value) =>
    post({ type: "PULSE", value: value + 60, measuredAt: AT }),
  "a reading in an array": (value) =>
    post([{ type: "PULSE", value: value + 60, measuredAt: AT }]),
};

describe.each(Object.entries(DELETED))(
  "add-only and %s the owner deleted",
  (_name, send) => {
    async function deletedByOwner() {
      await signIn(OWNER);
      expect((await send(2)).status).toBe(201);
      await getPrismaClient().measurement.updateMany({
        where: { userId: OWNER },
        data: { deletedAt: new Date(), deletedByPersonAt: new Date() },
      });
    }

    it("stays deleted", async () => {
      await deletedByOwner();
      const before = await rows();
      await helperWith("WRITE");
      await expectRefused(await send(4));
      expect(await rows()).toEqual(before);
    });

    it("comes back by a delegate who manages the record", async () => {
      await deletedByOwner();
      await helperWith("MANAGE");
      expect((await send(4)).status).toBe(201);
      expect((await rows())[0]!.deletedAt).toBeNull();
    });
  },
);

it("refuses a delegate whose share was ended", async () => {
  const id = await helperWith("WRITE");
  const { revokeGrant } = await import("@/lib/sharing/grants");
  await revokeGrant({ grantId: id, grantorId: OWNER });
  expect((await rate(3)).status).toBeGreaterThanOrEqual(400);
  expect(await rows()).toEqual([]);
});

/** An entry that changes a second, stored object of the owner on the side. */
describe("adding does not change what the owner keeps beside it", () => {
  async function send(path: string, body: unknown): Promise<Response> {
    const { POST } =
      path === "labs"
        ? await import("@/app/api/labs/route")
        : await import("@/app/api/encounters/route");
    return POST(
      new NextRequest(`http://localhost/api/${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    );
  }

  async function checkup() {
    return getPrismaClient().measurementReminder.create({
      data: {
        userId: OWNER,
        label: "Yearly checkup",
        origin: "VORSORGE",
        intervalDays: 365,
        anchorDate: new Date("2026-01-10T00:00:00Z"),
        nextDueAt: new Date("2026-01-10T09:00:00Z"),
      },
    });
  }

  it.each(["WRITE", "MANAGE"] as const)(
    "a visit filed with %s closes a checkup only for a delegate who manages",
    async (access) => {
      const before = await checkup();
      await helperWith(access);
      const res = await send("encounters", {
        occurredAt: "2026-06-01T10:00:00.000Z",
        status: "DONE",
        reminderId: before.id,
      });
      expect(res.status).toBe(201);
      const after =
        await getPrismaClient().measurementReminder.findUniqueOrThrow({
          where: { id: before.id },
        });
      if (access === "WRITE") expect(after).toEqual(before);
      else expect(after.lastSatisfiedAt).not.toBeNull();
    },
  );

  it.each(["WRITE", "MANAGE"] as const)(
    "a number sent with %s gives a marker its unit only for a delegate who manages",
    async (access) => {
      const before = await getPrismaClient().biomarker.create({
        data: { userId: OWNER, name: "House assay", unit: "", upperBound: 20 },
      });
      await helperWith(access);
      const res = await send("labs", {
        biomarkerId: before.id,
        value: 5,
        unit: "ng/mL",
        takenAt: "2026-06-01T08:00:00.000Z",
      });
      const after = await getPrismaClient().biomarker.findUniqueOrThrow({
        where: { id: before.id },
      });
      if (access === "WRITE") {
        expect(res.status).toBe(422);
        expect(after).toEqual(before);
      } else {
        expect(res.status).toBe(201);
        expect(after.unit).toBe("ng/mL");
      }
    },
  );
});
