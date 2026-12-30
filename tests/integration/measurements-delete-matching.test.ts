/**
 * `POST /api/measurements/delete-matching` (#1815) against a real Postgres:
 *
 *   - the preview answers the count, types, sources and the first and last
 *     instant of what the filter matches, and changes nothing;
 *   - the delete tombstones exactly the readings the list's filter shows,
 *     across more than one chunk, leaves the rest and another account alone,
 *     takes a matched blood-pressure half's reading with it, never a computed
 *     score, and writes one audit row;
 *   - a count that no longer holds is refused 409 with the new count and
 *     nothing is deleted;
 *   - a deleted reading stays deleted when its sync sends it again;
 *   - an empty filter is refused, a narrow token is 403, anonymous is 401.
 */
import { beforeEach, describe, expect, it } from "vitest";

import { POST } from "@/app/api/measurements/delete-matching/route";
import { DELETE_MATCHING_CHUNK } from "@/lib/measurements/delete-matching";
import { reconcileExternalMeasurementsInChunks } from "@/lib/measurements/reconcile-in-chunks";

import { anonymous, callRoute, type RouteAuth } from "../kit/call-route";
import {
  makeMeasurement,
  makeSession,
  makeToken,
  makeUser,
} from "../kit/factories";
import { getPrismaClient, truncateAllTables } from "./setup";
import { whileDeleting } from "./write-while-deleting";

const prisma = getPrismaClient();
const ROUTE = "/api/measurements/delete-matching";
const DAY = 86_400_000;
const BASE = new Date("2026-10-01T06:00:00.000Z");

beforeEach(() => truncateAllTables(prisma));

function post<T>(body: unknown, auth: RouteAuth) {
  return callRoute<T>(POST, { method: "POST", route: ROUTE, body, auth });
}

type Preview = {
  count: number;
  earliest: string | null;
  latest: string | null;
  types: string[];
  sources: string[];
};

describe("POST /api/measurements/delete-matching", () => {
  it("previews and then deletes exactly what the filter matches, over several chunks", async () => {
    const user = await makeUser();
    const other = await makeUser();
    const session = await makeSession(user);
    const many = DELETE_MATCHING_CHUNK + 7;
    await prisma.measurement.createMany({
      data: Array.from({ length: many }, (_, i) => ({
        userId: user.id,
        type: "PULSE" as const,
        value: 60 + (i % 30),
        unit: "bpm",
        source: "GARMIN" as const,
        externalId: `g-${i}`,
        measuredAt: new Date(BASE.getTime() + i * 60_000),
      })),
    });
    // Outside the filter: another source, another day, another account.
    const keptSource = await makeMeasurement(user, {
      type: "PULSE",
      value: 70,
      unit: "bpm",
      source: "APPLE_HEALTH",
      measuredAt: BASE,
    });
    const keptDay = await makeMeasurement(user, {
      type: "PULSE",
      value: 70,
      unit: "bpm",
      source: "GARMIN",
      externalId: "g-late",
      measuredAt: new Date(BASE.getTime() + 10 * DAY),
    });
    const foreign = await makeMeasurement(other, {
      type: "PULSE",
      value: 70,
      unit: "bpm",
      source: "GARMIN",
      measuredAt: BASE,
    });

    const filter = {
      type: "PULSE",
      sourceEq: "GARMIN",
      from: new Date(BASE.getTime() - DAY).toISOString(),
      to: new Date(BASE.getTime() + 2 * DAY).toISOString(),
    };
    const preview = await post<Preview>({ ...filter, preview: true }, session);
    expect(preview.status).toBe(200);
    expect(preview.data).toEqual({
      count: many,
      earliest: BASE.toISOString(),
      latest: new Date(BASE.getTime() + (many - 1) * 60_000).toISOString(),
      types: ["PULSE"],
      sources: ["GARMIN"],
    });
    expect(
      await prisma.measurement.count({ where: { deletedAt: { not: null } } }),
    ).toBe(0);

    const res = await post<{ deleted: number }>(
      { ...filter, expectedCount: many },
      session,
    );
    expect(res.status).toBe(200);
    expect(res.data).toEqual({ deleted: many });

    expect(
      await prisma.measurement.count({
        where: { userId: user.id, source: "GARMIN", deletedAt: { not: null } },
      }),
    ).toBe(many);
    for (const id of [keptSource.id, keptDay.id, foreign.id]) {
      expect(
        (await prisma.measurement.findUniqueOrThrow({ where: { id } }))
          .deletedAt,
      ).toBeNull();
    }
    const audit = await prisma.auditLog.findMany({
      where: { userId: user.id, action: "measurement.delete.matching" },
    });
    expect(audit).toHaveLength(1);
    const details = audit[0]?.details;
    expect(
      typeof details === "string" ? JSON.parse(details) : details,
    ).toMatchObject({
      type: "PULSE",
      source: "GARMIN",
      count: many,
    });
  });

  it("refuses a count that no longer holds and deletes nothing", async () => {
    const user = await makeUser();
    const session = await makeSession(user);
    await makeMeasurement(user, { source: "WITHINGS", externalId: "w-1" });
    await makeMeasurement(user, {
      source: "WITHINGS",
      externalId: "w-2",
      measuredAt: new Date("2026-03-03T07:30:00Z"),
    });

    const res = await post({ sourceEq: "WITHINGS", expectedCount: 1 }, session);

    expect(res.status).toBe(409);
    expect(res.meta).toMatchObject({
      errorCode: "measurement.delete-matching.count_changed",
      count: 2,
    });
    expect(
      await prisma.measurement.count({ where: { deletedAt: { not: null } } }),
    ).toBe(0);
  });

  it("takes a blood-pressure reading whole and never a computed score", async () => {
    const user = await makeUser();
    const session = await makeSession(user);
    const at = new Date("2026-09-10T08:00:00.000Z");
    await makeMeasurement(user, {
      type: "BLOOD_PRESSURE_SYS",
      value: 128,
      unit: "mmHg",
      measuredAt: at,
    });
    const dia = await makeMeasurement(user, {
      type: "BLOOD_PRESSURE_DIA",
      value: 82,
      unit: "mmHg",
      measuredAt: at,
    });
    const score = await makeMeasurement(user, {
      type: "RECOVERY_SCORE",
      value: 61,
      unit: "%",
      source: "COMPUTED",
      measuredAt: at,
    });

    const preview = await post<Preview>(
      { type: "BLOOD_PRESSURE_SYS", preview: true },
      session,
    );
    expect(preview.data.count).toBe(1);
    const res = await post<{ deleted: number }>(
      { type: "BLOOD_PRESSURE_SYS", expectedCount: 1 },
      session,
    );
    expect(res.data).toEqual({ deleted: 2 });
    expect(
      (await prisma.measurement.findUniqueOrThrow({ where: { id: dia.id } }))
        .deletedAt,
    ).not.toBeNull();

    const computed = await post<Preview>(
      { sourceEq: "COMPUTED", preview: true },
      session,
    );
    expect(computed.data.count).toBe(0);
    expect(
      (await prisma.measurement.findUniqueOrThrow({ where: { id: score.id } }))
        .deletedAt,
    ).toBeNull();
  });

  it("keeps a deleted reading out when its sync sends it again, re-scored or not", async () => {
    const user = await makeUser();
    const session = await makeSession(user);
    const at = new Date("2026-09-12T07:00:00.000Z");
    await makeMeasurement(user, {
      type: "WEIGHT",
      value: 80,
      unit: "kg",
      source: "GARMIN",
      externalId: "garmin-weight-1",
      measuredAt: at,
    });
    await post({ sourceEq: "GARMIN", expectedCount: 1 }, session);

    const resend = (value: number) =>
      reconcileExternalMeasurementsInChunks(
        prisma,
        [
          {
            userId: user.id,
            type: "WEIGHT",
            value,
            unit: "kg",
            source: "GARMIN",
            measuredAt: at,
            externalId: "garmin-weight-1",
            externalSourceVersion: null,
            sleepStage: null,
            deviceType: null,
          },
        ],
        // Garmin's own mode: a provider re-score overwrites a stored row.
        { exactExternalMatch: "update" },
      );
    for (const value of [80, 80.4]) {
      const [verdict] = await resend(value);
      expect(verdict).toMatchObject({ status: "duplicate", tombstoned: true });
    }
    expect(
      await prisma.measurement.count({
        where: { userId: user.id, deletedAt: null },
      }),
    ).toBe(0);
  });

  it("refuses an empty filter, a narrow token and an anonymous caller", async () => {
    const user = await makeUser();
    await makeMeasurement(user);

    const empty = await post({ preview: true }, await makeSession(user));
    expect(empty.status).toBe(422);

    const narrow = await post(
      { type: "WEIGHT", preview: true },
      await makeToken(user, { permissions: ["measurements:write"] }),
    );
    expect(narrow.status).toBe(403);

    const anon = await post({ type: "WEIGHT", preview: true }, anonymous);
    expect(anon.status).toBe(401);
  });

  it("leaves a reading a sync writes while the delete runs", async () => {
    const user = await makeUser();
    const session = await makeSession(user);
    const many = DELETE_MATCHING_CHUNK + 1;
    await prisma.measurement.createMany({
      data: Array.from({ length: many }, (_, i) => ({
        userId: user.id,
        type: "PULSE" as const,
        value: 70,
        unit: "bpm",
        source: "GARMIN" as const,
        externalId: `g-${i}`,
        measuredAt: new Date(BASE.getTime() + i * 60_000),
      })),
    });

    const res = await whileDeleting(
      { userId: user.id, measuredAt: new Date(BASE.getTime() + DAY * 2) },
      () =>
        post<{ deleted: number }>(
          { type: "PULSE", expectedCount: many },
          session,
        ),
    );

    expect(res.data).toEqual({ deleted: many });
    const live = await prisma.measurement.findMany({
      where: { deletedAt: null },
      select: { id: true },
    });
    expect(live).toEqual([{ id: "written-meanwhile" }]);
  });

  it("deletes a reading written by a clock that ran ahead", async () => {
    const user = await makeUser();
    const session = await makeSession(user);
    const row = await makeMeasurement(user, { type: "PULSE", unit: "bpm" });
    // A value changes too: the table's trigger keeps `updated_at` on an update
    // that changes nothing else.
    await prisma.$executeRaw`UPDATE measurements SET value = 71, updated_at = now() + interval '1 hour' WHERE id = ${row.id}`;

    const res = await post<{ deleted: number }>(
      { type: "PULSE", expectedCount: 1 },
      session,
    );
    expect(res.status).toBe(200);
    expect(res.data).toEqual({ deleted: 1 });
  });
});
