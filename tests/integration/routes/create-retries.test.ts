/**
 * A create sent twice under one `Idempotency-Key`, because the first answer
 * was lost, against the real database and through the real API kit.
 *
 * For every route in the table:
 *   - the same body under the same key writes one row and gives the same
 *     answer, marked as a replay;
 *   - a different body under the same key is a different request and writes
 *     its own row, as on every other route with a key;
 *   - without a key each request writes, as before.
 *
 * The check-up actions append to the completion ledger instead of creating a
 * record, so for them one row means one ledger entry.
 */
import { beforeEach, describe, expect, it } from "vitest";

import type { User } from "@/generated/prisma/client";
import { POST as postReminder } from "@/app/api/coach/reminders/route";
import { POST as postSuggestedAction } from "@/app/api/coach/suggested-actions/route";
import { POST as postTravel } from "@/app/api/environment/travel/route";
import { POST as postManagedProfile } from "@/app/api/managed-profiles/route";
import { POST as postComplete } from "@/app/api/measurement-reminders/[id]/complete/route";
import { POST as postSatisfy } from "@/app/api/measurement-reminders/[id]/satisfy/route";
import { POST as postSkip } from "@/app/api/measurement-reminders/[id]/skip/route";
import { POST as postTag } from "@/app/api/mood/tags/custom/route";
import { POST as postGroup } from "@/app/api/mood/tags/groups/route";
import { POST as postSeizureType } from "@/app/api/seizures/types/route";

import { callRoute } from "../../kit/call-route";
import { makeSession, makeUser } from "../../kit/factories";
import { getPrismaClient, truncateAllTables } from "../setup";

const prisma = getPrismaClient();
const KEY = "create-retry-7f3a91c2";

beforeEach(() => truncateAllTables(prisma));

interface CreateCase {
  route: string;
  handler: Parameters<typeof callRoute>[0];
  body: Record<string, unknown>;
  other: Record<string, unknown>;
  rows: (userId: string) => Promise<number>;
}

const CREATES: CreateCase[] = [
  {
    route: "/api/seizures/types",
    handler: postSeizureType,
    body: { label: "The big one", ilaeType: "GENERALIZED_TC" },
    other: { label: "The short one", ilaeType: "FOCAL_PRESERVED" },
    rows: (userId) => prisma.seizureTypeProfile.count({ where: { userId } }),
  },
  {
    route: "/api/mood/tags/custom",
    handler: postTag,
    body: { label: "Date night" },
    other: { label: "Choir" },
    rows: (userId) => prisma.moodTag.count({ where: { userId } }),
  },
  {
    route: "/api/mood/tags/groups",
    handler: postGroup,
    body: { label: "Therapy" },
    other: { label: "Hobbies" },
    rows: (userId) => prisma.moodTagCategory.count({ where: { userId } }),
  },
  {
    route: "/api/coach/reminders",
    handler: postReminder,
    body: { note: "Ask about the new dose" },
    other: { note: "Ask about sleep" },
    rows: (userId) => prisma.coachReminder.count({ where: { userId } }),
  },
  {
    route: "/api/coach/suggested-actions",
    handler: postSuggestedAction,
    body: {
      actionType: "checkup.create",
      label: "Dental check",
      interval: "yearly",
    },
    other: {
      actionType: "checkup.create",
      label: "Eye check",
      interval: "yearly",
    },
    rows: (userId) => prisma.measurementReminder.count({ where: { userId } }),
  },
  {
    route: "/api/environment/travel",
    handler: postTravel,
    body: {
      startDate: "2026-08-01",
      endDate: "2026-08-10",
      lat: 38.7,
      lon: -9.1,
      label: "Lisbon, Portugal",
    },
    other: {
      startDate: "2026-09-01",
      endDate: "2026-09-03",
      lat: 48.2,
      lon: 16.4,
      label: "Vienna, Austria",
    },
    rows: (userId) =>
      prisma.environmentTravelLocation.count({ where: { userId } }),
  },
  {
    route: "/api/managed-profiles",
    handler: postManagedProfile,
    body: { displayName: "Child", locale: "en", timezone: "Europe/Berlin" },
    other: { displayName: "Parent", locale: "en", timezone: "Europe/Berlin" },
    rows: (userId) =>
      prisma.accountGrant.count({ where: { granteeId: userId } }),
  },
];

/** An account every route in the table admits, with a fresh second factor. */
async function signedIn() {
  const user = await makeUser({
    totpConfirmedAt: new Date(),
    modulePreferencesJson: { seizures: true, environment: true, coach: true },
  });
  return { user, auth: await makeSession(user, { mfaVerifiedAt: new Date() }) };
}

describe.each(CREATES)("POST $route", ({ route, handler, ...c }) => {
  it("answers a repeat under the same key with the first answer and one row", async () => {
    const { user, auth } = await signedIn();
    const send = () =>
      callRoute(handler, {
        method: "POST",
        route,
        body: c.body,
        auth,
        headers: { "idempotency-key": KEY },
      });

    const first = await send();
    expect(first.status).toBe(201);
    expect(first.headers.get("x-idempotent-replay")).toBeNull();

    const repeat = await send();
    expect(repeat.status).toBe(201);
    expect(repeat.headers.get("x-idempotent-replay")).toBe("true");
    expect(repeat.body).toEqual(first.body);
    expect(await c.rows(user.id)).toBe(1);
  });

  it("writes a different body under the same key as its own row", async () => {
    const { user, auth } = await signedIn();
    for (const body of [c.body, c.other]) {
      const res = await callRoute(handler, {
        method: "POST",
        route,
        body,
        auth,
        headers: { "idempotency-key": KEY },
      });
      expect(res.status).toBe(201);
      expect(res.headers.get("x-idempotent-replay")).toBeNull();
    }
    expect(await c.rows(user.id)).toBe(2);
  });

  it("writes every request that carries no key", async () => {
    const { user, auth } = await signedIn();
    for (let i = 0; i < 2; i += 1) {
      const res = await callRoute(handler, {
        method: "POST",
        route,
        body: c.body,
        auth,
      });
      expect(res.status).toBe(201);
    }
    expect(await c.rows(user.id)).toBe(2);
  });
});

describe.each([
  { action: "satisfy", handler: postSatisfy },
  { action: "complete", handler: postComplete },
  { action: "skip", handler: postSkip },
])("POST /api/measurement-reminders/{id}/$action", ({ action, handler }) => {
  async function checkup(user: User) {
    return prisma.measurementReminder.create({
      data: {
        userId: user.id,
        label: "Dental check",
        intervalDays: 180,
        nextDueAt: new Date("2026-03-02T08:00:00Z"),
      },
    });
  }

  it("records a repeat under the same key once and a new key again", async () => {
    const { user, auth } = await signedIn();
    const reminder = await checkup(user);
    const send = (key: string) =>
      callRoute(handler, {
        method: "POST",
        route: `/api/measurement-reminders/{id}/${action}`,
        params: { id: reminder.id },
        auth,
        headers: { "idempotency-key": key },
      });
    const entries = () =>
      prisma.measurementReminderEvent.count({
        where: { reminderId: reminder.id },
      });

    const first = await send(KEY);
    expect(first.status).toBe(200);
    const repeat = await send(KEY);
    expect(repeat.status).toBe(200);
    expect(repeat.headers.get("x-idempotent-replay")).toBe("true");
    expect(repeat.body).toEqual(first.body);
    expect(await entries()).toBe(1);

    // A second "done" within minutes means the first one (`repeatsCompletion`),
    // so the new key comes after that window.
    await prisma.measurementReminderEvent.updateMany({
      where: { reminderId: reminder.id },
      data: { createdAt: new Date(Date.now() - 3_600_000) },
    });
    expect((await send(`${KEY}-next`)).status).toBe(200);
    expect(await entries()).toBe(2);
  });
});
