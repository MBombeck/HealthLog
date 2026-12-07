/**
 * Several saved homes and the token that switches between them (#1759),
 * against the real database and through the real API kit.
 *
 * Pinned here, read back from the stored rows:
 *   - an `environment:home:activate` token switches the active home and is
 *     refused 403 everywhere else, the other environment routes included;
 *     no other narrow token reaches the switch;
 *   - a switch records the current UTC day, the last switch of a day wins,
 *     an earlier day keeps its home, and the timeline resolves that way;
 *   - switching to the active home again answers the same instant and
 *     writes, audits and records nothing;
 *   - an unknown id and another account's id are the same 404;
 *   - thirty switches an hour, then 429;
 *   - the legacy single-home PUT keeps its shape and becomes a saved home;
 *   - removing a home keeps the days it counted for; the active one stays.
 */
import { beforeEach, describe, expect, it } from "vitest";

import type { User } from "@/generated/prisma/client";
import { PUT as activateRoute } from "@/app/api/environment/homes/active/route";
import { POST as saveRoute } from "@/app/api/environment/homes/route";
import { DELETE as removeRoute } from "@/app/api/environment/homes/[id]/route";
import { PUT as legacyHomeRoute } from "@/app/api/environment/home/route";
import { GET as overviewRoute } from "@/app/api/environment/route";
import { POST as travelRoute } from "@/app/api/environment/travel/route";
import { POST as backfillRoute } from "@/app/api/environment/backfill/route";
import { POST as measurementsBatchRoute } from "@/app/api/measurements/batch/route";
import { ENVIRONMENT_HOME_ACTIVATE_SCOPE } from "@/lib/environment/scopes";
import { MEASUREMENTS_WRITE_SCOPE } from "@/lib/measurements/scopes";
import { WORKOUTS_WRITE_SCOPE } from "@/lib/workouts/scopes";
import { DOCUMENTS_WRITE_SCOPE } from "@/lib/documents/scopes";
import { FHIR_READ_SCOPE } from "@/lib/fhir/rest";
import { sealLocation } from "@/lib/environment/location-cipher";
import {
  readHomeStretches,
  resolveLocationForDay,
  utcDayKey,
} from "@/lib/environment/service";
import { ENVIRONMENT_HOME_SWITCH_LIMIT } from "@/lib/rate-limit";
import { shiftDateKey } from "@/lib/tz/format";

import { callRoute, type RouteAuth } from "../../kit/call-route";
import { makeSession, makeToken, makeUser } from "../../kit/factories";
import { getPrismaClient, truncateAllTables } from "../setup";

const prisma = getPrismaClient();

beforeEach(() => truncateAllTables(prisma));

const BOCHUM = {
  lat: 51.5,
  lon: 7.2,
  label: "Bochum, Germany",
  timezone: "Europe/Berlin",
};
const LISBON = {
  lat: 38.7,
  lon: -9.1,
  label: "Lisbon, Portugal",
  timezone: "Europe/Lisbon",
};

interface SavedHome {
  id: string;
  label: string | null;
}

async function environmentUser(): Promise<User> {
  return makeUser({ modulePreferencesJson: { environment: true } });
}

async function save(auth: RouteAuth, place: typeof BOCHUM) {
  return callRoute<{ home: SavedHome }>(saveRoute, {
    method: "POST",
    route: "/api/environment/homes",
    body: place,
    auth,
  });
}

function activate(auth: RouteAuth, homeId: string) {
  return callRoute<{ activeHomeId: string; activatedAt: string }>(
    activateRoute,
    {
      method: "PUT",
      route: "/api/environment/homes/active",
      body: { homeId },
      auth,
    },
  );
}

/** Two saved homes, the first active. */
async function twoHomes(user: User) {
  const session = await makeSession(user);
  const first = await save(session, BOCHUM);
  const second = await save(session, LISBON);
  expect(first.status).toBe(201);
  expect(second.status).toBe(201);
  return { session, first: first.data.home, second: second.data.home };
}

async function activations(userId: string) {
  return prisma.auditLog.count({
    where: { userId, action: "environment.home.activate" },
  });
}

describe("the environment:home:activate token", () => {
  it("switches the active home", async () => {
    const user = await environmentUser();
    const { second } = await twoHomes(user);
    const token = await makeToken(user, {
      permissions: [ENVIRONMENT_HOME_ACTIVATE_SCOPE],
    });

    const res = await activate(token, second.id);

    expect(res.status).toBe(200);
    expect(res.data.activeHomeId).toBe(second.id);
    const row = await prisma.user.findUniqueOrThrow({
      where: { id: user.id },
      select: { environmentActiveHomeId: true, homeTimezone: true },
    });
    expect(row).toEqual({
      environmentActiveHomeId: second.id,
      homeTimezone: LISBON.timezone,
    });
  });

  it("is refused on every other environment route and beyond", async () => {
    const user = await environmentUser();
    const { second } = await twoHomes(user);
    const token = await makeToken(user, {
      permissions: [ENVIRONMENT_HOME_ACTIVATE_SCOPE],
    });

    // One at a time: the request headers live in one shared jar.
    const calls: Array<() => Promise<{ status: number }>> = [
      () =>
        callRoute(overviewRoute, {
          method: "GET",
          route: "/api/environment",
          auth: token,
          contract: { skip: "a refusal" },
        }),
      () =>
        callRoute(saveRoute, {
          method: "POST",
          route: "/api/environment/homes",
          body: LISBON,
          auth: token,
          contract: { skip: "a refusal" },
        }),
      () =>
        callRoute(removeRoute, {
          method: "DELETE",
          route: "/api/environment/homes/{id}",
          params: { id: second.id },
          auth: token,
          contract: { skip: "a refusal" },
        }),
      () =>
        callRoute(legacyHomeRoute, {
          method: "PUT",
          route: "/api/environment/home",
          body: LISBON,
          auth: token,
          contract: { skip: "a refusal" },
        }),
      () =>
        callRoute(travelRoute, {
          method: "POST",
          route: "/api/environment/travel",
          body: {
            startDate: "2026-01-01",
            endDate: "2026-01-02",
            lat: 1,
            lon: 1,
            label: "x",
          },
          auth: token,
          contract: { skip: "a refusal" },
        }),
      () =>
        callRoute(backfillRoute, {
          method: "POST",
          route: "/api/environment/backfill",
          body: {},
          auth: token,
          contract: { skip: "a refusal" },
        }),
      () =>
        callRoute(measurementsBatchRoute, {
          method: "POST",
          route: "/api/measurements/batch",
          body: { measurements: [] },
          auth: token,
          contract: { skip: "a refusal" },
        }),
    ];
    for (const call of calls) {
      expect((await call()).status).toBe(403);
    }
    // Nothing moved: two homes, the first still active.
    expect(await prisma.environmentHome.count()).toBe(2);
    expect(await activations(user.id)).toBe(1);
  });

  it.each([
    [MEASUREMENTS_WRITE_SCOPE],
    [WORKOUTS_WRITE_SCOPE],
    [DOCUMENTS_WRITE_SCOPE],
    [FHIR_READ_SCOPE],
  ])("is the only narrow token the switch admits, not %s", async (scope) => {
    const user = await environmentUser();
    const { second } = await twoHomes(user);
    const token = await makeToken(user, { permissions: [scope] });

    const res = await callRoute(activateRoute, {
      method: "PUT",
      route: "/api/environment/homes/active",
      body: { homeId: second.id },
      auth: token,
      contract: { skip: "a refusal" },
    });

    expect(res.status).toBe(403);
    const row = await prisma.user.findUniqueOrThrow({
      where: { id: user.id },
      select: { environmentActiveHomeId: true },
    });
    expect(row.environmentActiveHomeId).not.toBe(second.id);
  });
});

describe("a switch and the days", () => {
  it("records the current UTC day, last switch wins, earlier days keep theirs", async () => {
    const user = await environmentUser();
    const { session, first, second } = await twoHomes(user);
    const today = utcDayKey(new Date());
    const lastWeek = shiftDateKey(today, -7);
    // The first home has counted since last week.
    await prisma.environmentHomeDay.update({
      where: { userId_date: { userId: user.id, date: today } },
      data: { date: lastWeek },
    });

    expect((await activate(session, second.id)).status).toBe(200);
    expect((await activate(session, first.id)).status).toBe(200);
    expect((await activate(session, second.id)).status).toBe(200);

    const days = await prisma.environmentHomeDay.findMany({
      where: { userId: user.id },
      orderBy: { date: "asc" },
      select: { date: true, homeId: true },
    });
    expect(days).toEqual([
      { date: lastWeek, homeId: first.id },
      { date: today, homeId: second.id },
    ]);
    const stretches = await readHomeStretches(user.id);
    expect(
      resolveLocationForDay(shiftDateKey(today, -1), stretches, [])?.label,
    ).toBe(BOCHUM.label);
    expect(resolveLocationForDay(today, stretches, [])?.label).toBe(
      LISBON.label,
    );
    expect(await activations(user.id)).toBe(4);
  });

  it("answers the same instant for the active home and records nothing", async () => {
    const user = await environmentUser();
    const { session, second } = await twoHomes(user);
    const once = await activate(session, second.id);
    const before = await activations(user.id);

    const again = await activate(session, second.id);

    expect(again.status).toBe(200);
    expect(again.data).toEqual(once.data);
    expect(await activations(user.id)).toBe(before);
    expect(
      await prisma.environmentHomeDay.count({ where: { userId: user.id } }),
    ).toBe(1);
  });

  it("answers 404 alike for an unknown id and another account's", async () => {
    const user = await environmentUser();
    const other = await environmentUser();
    const { session } = await twoHomes(user);
    const { second: theirs } = await twoHomes(other);

    const unknown = await activate(session, "no-such-home");
    const foreign = await activate(session, theirs.id);

    expect(unknown.status).toBe(404);
    expect(foreign.status).toBe(404);
    expect(unknown.meta?.errorCode).toBe("environment.home.not_found");
    expect(foreign.error).toBe(unknown.error);
  });

  it("stops at the hourly ceiling", async () => {
    const user = await environmentUser();
    const { session, first, second } = await twoHomes(user);
    for (let i = 0; i < ENVIRONMENT_HOME_SWITCH_LIMIT; i += 1) {
      const res = await activate(session, i % 2 === 0 ? second.id : first.id);
      expect(res.status).toBe(200);
    }

    const res = await callRoute(activateRoute, {
      method: "PUT",
      route: "/api/environment/homes/active",
      body: { homeId: second.id },
      auth: session,
    });

    expect(res.status).toBe(429);
    expect(res.meta?.errorCode).toBe("environment.home.rate_limited");
  });
});

describe("saving, listing and removing", () => {
  it("keeps the single-home PUT and lists the result", async () => {
    const user = await environmentUser();
    const session = await makeSession(user);

    const put = await callRoute<{
      home: { label: string; timezone: string; since: string };
    }>(legacyHomeRoute, {
      method: "PUT",
      route: "/api/environment/home",
      body: BOCHUM,
      auth: session,
    });
    expect(put.status).toBe(200);
    expect(put.data.home.label).toBe(BOCHUM.label);

    const overview = await callRoute<{
      home: { label: string; since: string };
      homes: SavedHome[];
      activeHomeId: string;
      firstHomeDay: string;
    }>(overviewRoute, {
      method: "GET",
      route: "/api/environment",
      auth: session,
    });
    expect(overview.status).toBe(200);
    expect(overview.data.homes).toHaveLength(1);
    expect(overview.data.activeHomeId).toBe(overview.data.homes[0].id);
    expect(overview.data.home.since).toBe(put.data.home.since);
    expect(overview.data.firstHomeDay).toBe(utcDayKey(new Date()));

    // The same place again reuses the saved home.
    const again = await save(session, BOCHUM);
    expect(again.status).toBe(200);
    expect(again.data.home.id).toBe(overview.data.homes[0].id);
  });

  it("removes an inactive home and keeps its days, never the active one", async () => {
    const user = await environmentUser();
    const { session, first, second } = await twoHomes(user);
    await activate(session, second.id);

    const active = await callRoute(removeRoute, {
      method: "DELETE",
      route: "/api/environment/homes/{id}",
      params: { id: second.id },
      auth: session,
    });
    expect(active.status).toBe(409);

    // The first home's day row moved to the second home today, so give the
    // first one a day of its own to prove the row outlives the home.
    await prisma.environmentHomeDay.create({
      data: {
        userId: user.id,
        date: "2026-01-05",
        homeId: first.id,
        locationEncrypted: sealLocation(BOCHUM),
        timezone: BOCHUM.timezone,
        activatedAt: new Date("2026-01-05T08:00:00Z"),
      },
    });
    const removed = await callRoute(removeRoute, {
      method: "DELETE",
      route: "/api/environment/homes/{id}",
      params: { id: first.id },
      auth: session,
    });
    expect(removed.status).toBe(200);

    const day = await prisma.environmentHomeDay.findUniqueOrThrow({
      where: { userId_date: { userId: user.id, date: "2026-01-05" } },
      select: { homeId: true },
    });
    expect(day.homeId).toBeNull();
    const stretches = await readHomeStretches(user.id);
    expect(resolveLocationForDay("2026-01-06", stretches, [])?.label).toBe(
      BOCHUM.label,
    );
  });
});
