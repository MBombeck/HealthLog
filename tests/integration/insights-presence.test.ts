/**
 * `GET /api/insights/presence`, against Postgres.
 *
 * The Insights tab strip gates its pills on this one answer: the reading
 * count per type and whether the record has mood entries, a scheduled
 * medication, workouts and ECG recordings. It must answer for the record on
 * screen, a delegate's switched record included, and read nothing a
 * switched-off module hides. Every call goes through the contract check. All
 * data invented.
 */
import { beforeEach, describe, expect, it } from "vitest";

import type { User } from "@/generated/prisma/client";
import { GET as getPresence } from "@/app/api/insights/presence/route";
import { __resetAllCachesForTests } from "@/lib/cache/server-cache";

import { callRoute, type RouteAuth } from "../kit/call-route";
import {
  makeGrant,
  makeMeasurement,
  makeMedication,
  makeSession,
  makeUser,
  makeWorkout,
} from "../kit/factories";
import { getPrismaClient, switchSessionTo, truncateAllTables } from "./setup";

const prisma = getPrismaClient();
const DAY_MS = 86_400_000;

interface PresenceBody {
  metrics: Record<string, { count: number }>;
  hasMood: boolean;
  hasMedication: boolean;
  hasWorkouts: boolean;
  hasEcgRecordings: boolean;
  hasDeviceRecovery: boolean;
  hasPreventiveCare: boolean;
  records?: Record<string, boolean>;
  scores?: Record<string, boolean>;
  hrvMeasure: string | null;
}

async function presence(auth: RouteAuth, detail = false) {
  const res = await callRoute<PresenceBody>(getPresence, {
    method: "GET",
    route: "/api/insights/presence",
    auth,
    query: detail ? { detail: "1" } : undefined,
  });
  expect(res.status).toBe(200);
  return res.data;
}

/** Two weight readings, a recent mood, a medication, a workout and an ECG. */
async function seedEverything(user: Pick<User, "id">) {
  for (const daysAgo of [3, 2]) {
    await makeMeasurement(user, {
      measuredAt: new Date(Date.now() - daysAgo * DAY_MS),
    });
  }
  const loggedAt = new Date(Date.now() - 5 * DAY_MS);
  await prisma.moodEntry.create({
    data: {
      userId: user.id,
      date: loggedAt.toISOString().slice(0, 10),
      mood: "GUT",
      score: 4,
      moodLoggedAt: loggedAt,
    },
  });
  await makeMedication(user);
  await makeWorkout(user);
  await prisma.ecgRecording.create({
    data: {
      userId: user.id,
      source: "APPLE_HEALTH",
      externalRecordingId: `ecg-${user.id}`,
      recordedAt: new Date(Date.now() - DAY_MS),
      waveformEncrypted: Buffer.from([0]),
      samplingFrequency: 512,
      sampleCount: 0,
    },
  });
}

beforeEach(async () => {
  await truncateAllTables(prisma);
  __resetAllCachesForTests();
});

describe("GET /api/insights/presence", () => {
  it("answers what the record holds", async () => {
    const user = await makeUser({ timezone: "Europe/Berlin" });
    await seedEverything(user);

    expect(await presence(await makeSession(user))).toEqual({
      metrics: { WEIGHT: { count: 2 } },
      hasMood: true,
      hasMedication: true,
      hasWorkouts: true,
      hasEcgRecordings: true,
      hasDeviceRecovery: false,
      hasPreventiveCare: false,
      hrvMeasure: null,
    });
  });

  it("answers nothing for an empty record", async () => {
    const user = await makeUser();
    expect(await presence(await makeSession(user))).toEqual({
      metrics: {},
      hasMood: false,
      hasMedication: false,
      hasWorkouts: false,
      hasEcgRecordings: false,
      hasDeviceRecovery: false,
      hasPreventiveCare: false,
      hrvMeasure: null,
    });
  });

  it("counts no mood older than the overview's 90 days and no medication that expects no dose", async () => {
    const user = await makeUser();
    const loggedAt = new Date(Date.now() - 120 * DAY_MS);
    await prisma.moodEntry.create({
      data: {
        userId: user.id,
        date: loggedAt.toISOString().slice(0, 10),
        mood: "GUT",
        score: 4,
        moodLoggedAt: loggedAt,
      },
    });
    await makeMedication(user, { asNeeded: true });
    await makeMedication(user, { trackIntake: false });
    await makeMedication(user, {}, []);

    const body = await presence(await makeSession(user));
    expect(body.hasMood).toBe(false);
    expect(body.hasMedication).toBe(false);
  });

  it("names the record sections that hold an entry", async () => {
    const user = await makeUser();
    const auth = await makeSession(user);
    // The tab strip's plain read carries no sections.
    expect((await presence(auth)).records).toBeUndefined();
    expect(
      Object.values((await presence(auth, true)).records ?? {}),
    ).not.toContain(true);

    await makeMedication(user);
    const records = (await presence(auth, true)).records;
    expect(records?.medications).toBe(true);
    expect(records?.labs).toBe(false);
  });

  it("names own symptoms once one was logged", async () => {
    const user = await makeUser();
    const auth = await makeSession(user);
    const definition = await prisma.symptomDefinition.create({
      data: { userId: user.id, labelEncrypted: Buffer.from([0]) },
    });
    // A symptom nobody has logged yet is no entry.
    expect((await presence(auth, true)).records?.symptoms).toBe(false);
    await prisma.symptomEvent.create({
      data: {
        userId: user.id,
        definitionId: definition.id,
        occurredAt: new Date(Date.now() - DAY_MS),
        intensity: 4,
      },
    });
    expect((await presence(auth, true)).records?.symptoms).toBe(true);
  });

  it("names mood in the record sections at any age", async () => {
    // The report picker reads this, not the overview's 90-day `hasMood`.
    const user = await makeUser();
    const loggedAt = new Date(Date.now() - 400 * DAY_MS);
    await prisma.moodEntry.create({
      data: {
        userId: user.id,
        date: loggedAt.toISOString().slice(0, 10),
        mood: "GUT",
        score: 4,
        moodLoggedAt: loggedAt,
      },
    });
    const body = await presence(await makeSession(user), true);
    expect(body.hasMood).toBe(false);
    expect(body.records?.mood).toBe(true);
  });

  it("names the HealthLog scores that ever had a value", async () => {
    const user = await makeUser();
    const auth = await makeSession(user);
    expect((await presence(auth)).scores).toBeUndefined();
    expect(
      Object.values((await presence(auth, true)).scores ?? {}),
    ).not.toContain(true);

    // Older than the score page's 30-day window: the page must not leave.
    const old = new Date(Date.now() - 90 * DAY_MS);
    await makeMeasurement(user, {
      type: "RECOVERY_SCORE",
      value: 61,
      unit: "%",
      source: "COMPUTED",
      measuredAt: old,
    });
    await makeMeasurement(user, {
      type: "DAY_STRAIN",
      value: 11,
      unit: "",
      measuredAt: old,
    });
    await prisma.healthScoreRecord.create({
      data: {
        userId: user.id,
        dayKey: "2026-01-05",
        timezone: "Europe/Berlin",
        composite: 72,
        band: "green",
        scoreVersion: 1,
        composition: [],
        pillarScores: {},
        inputFingerprint: "f".repeat(64),
      },
    });
    expect((await presence(auth, true)).scores).toEqual({
      READINESS: true,
      SLEEP_SCORE: false,
      HEALTH_SCORE: true,
      STRESS_SCORE: false,
      STRAIN_SCORE: true,
    });
  });

  it("names something due in preventive care: an enabled checkup or a visit within 14 days", async () => {
    const user = await makeUser();
    const auth = await makeSession(user);
    const visit = (daysAhead: number) =>
      prisma.encounter.create({
        data: {
          userId: user.id,
          kind: "PREVENTIVE",
          status: "PLANNED",
          occurredAt: new Date(Date.now() + daysAhead * DAY_MS),
        },
      });

    await visit(30);
    expect((await presence(auth)).hasPreventiveCare).toBe(false);

    await visit(5);
    expect((await presence(auth)).hasPreventiveCare).toBe(true);
  });

  it("reads nothing a switched-off module hides", async () => {
    const user = await makeUser({
      modulePreferencesJson: {
        mood: false,
        medications: false,
        workouts: false,
      },
    });
    await seedEverything(user);

    expect(await presence(await makeSession(user))).toMatchObject({
      metrics: { WEIGHT: { count: 2 } },
      hasMood: false,
      hasMedication: false,
      hasWorkouts: false,
      hasEcgRecordings: true,
    });
  });

  it("answers for the record a delegate has switched to", async () => {
    const owner = await makeUser();
    const delegate = await makeUser();
    await seedEverything(owner);
    await makeGrant(owner, delegate, { access: "MANAGE" });
    const auth = await makeSession(delegate);

    expect((await presence(auth)).hasMood).toBe(false);

    await switchSessionTo(auth.sessionId, owner.id);
    expect(await presence(auth)).toEqual({
      metrics: { WEIGHT: { count: 2 } },
      hasMood: true,
      hasMedication: true,
      hasWorkouts: true,
      hasEcgRecordings: true,
      hasDeviceRecovery: false,
      hasPreventiveCare: false,
      hrvMeasure: null,
    });
  });

  it("names the record's HRV measure as the one rule decides it", async () => {
    // ios-dev#233: the row and the apps read the measure; none picks it.
    const user = await makeUser();
    const hrv = (type: "HRV_RMSSD" | "HEART_RATE_VARIABILITY") =>
      makeMeasurement(user, {
        type,
        value: 50,
        unit: "ms",
        measuredAt: new Date(Date.now() - DAY_MS),
      });
    await hrv("HEART_RATE_VARIABILITY");
    const auth = await makeSession(user);
    expect((await presence(auth)).hrvMeasure).toBe("HEART_RATE_VARIABILITY");
    await hrv("HRV_RMSSD");
    expect((await presence(auth)).hrvMeasure).toBe("HRV_RMSSD");
    // Recovery off hides the RMSSD summary, so SDNN leads again.
    await prisma.user.update({
      where: { id: user.id },
      data: { modulePreferencesJson: { recovery: false } },
    });
    expect((await presence(auth)).hrvMeasure).toBe("HEART_RATE_VARIABILITY");
  });

  it("names a device recovery score and not HealthLog's own readiness", async () => {
    // The Device scores pill hangs on this: the RECOVERY_SCORE summary also
    // counts the readiness HealthLog stores, so the device row is asked for
    // by source, as the page itself does.
    const user = await makeUser();
    const auth = await makeSession(user);
    const score = (source: "COMPUTED" | "WHOOP") =>
      makeMeasurement(user, {
        type: "RECOVERY_SCORE",
        value: 64,
        unit: "%",
        source,
        measuredAt: new Date(Date.now() - DAY_MS),
      });

    await score("COMPUTED");
    expect((await presence(auth)).hasDeviceRecovery).toBe(false);

    await score("WHOOP");
    expect((await presence(auth)).hasDeviceRecovery).toBe(true);

    await prisma.user.update({
      where: { id: user.id },
      data: { modulePreferencesJson: { recovery: false } },
    });
    expect((await presence(auth)).hasDeviceRecovery).toBe(false);
  });

  it("answers a delegate whose grant only reads: the dashboard's cards have data", async () => {
    // The dashboard opens to every grant over the whole record, read level
    // included, and its medication, workout and preventive-care cards show
    // only where this answer says there is data. A refusal here left a read
    // delegate with cards and nothing behind them.
    const owner = await makeUser();
    const delegate = await makeUser();
    await seedEverything(owner);
    await makeGrant(owner, delegate);
    const auth = await makeSession(delegate);
    await switchSessionTo(auth.sessionId, owner.id);

    expect(await presence(auth)).toMatchObject({
      metrics: { WEIGHT: { count: 2 } },
      hasMedication: true,
      hasWorkouts: true,
    });
    expect((await presence(auth, true)).records).toMatchObject({
      medications: true,
    });
  });

  it("refuses a delegate whose grant covers sections only", async () => {
    // A sectioned grant opens no dashboard, and the answer spans every
    // section, so it stays a whole-record read.
    const owner = await makeUser();
    const delegate = await makeUser();
    await seedEverything(owner);
    await makeGrant(owner, delegate, {
      access: "MANAGE",
      scopeJson: ["medications"],
    });
    const auth = await makeSession(delegate);
    await switchSessionTo(auth.sessionId, owner.id);

    const res = await callRoute(getPresence, {
      method: "GET",
      route: "/api/insights/presence",
      auth,
    });
    expect(res.status).toBe(403);
  });
});
