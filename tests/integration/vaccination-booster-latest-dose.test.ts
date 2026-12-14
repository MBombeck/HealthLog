/**
 * A booster is due one interval after the LATEST dose of its antigen, whatever
 * order the doses were written down in and however long the gaps between them.
 *
 * A skipped yearly COVID-19 refresher must not hold the reminder on the last
 * dose before the gap. Before this rule, planning the booster from the newest
 * dose and then transcribing the older Pass pages pulled the due date back
 * onto the newest of those older doses, and correcting a dose's date into the
 * present left the reminder where it was. Every catalogue entry with a booster
 * interval is walked through the same gap, because the rule is per antigen and
 * not per vaccine.
 *
 * Fixture dates are relative: "five years ago" stays five years ago.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

process.env.ENCRYPTION_KEY ??=
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

import { POST as createVaccination } from "@/app/api/vaccinations/route";
import {
  DELETE as deleteVaccination,
  PATCH as patchVaccination,
} from "@/app/api/vaccinations/[id]/route";
import { POST as restoreVaccination } from "@/app/api/vaccinations/[id]/restore/route";
import { POST as mintBooster } from "@/app/api/vaccinations/[id]/booster/route";
import { dateOnlyKey } from "@/lib/tz/date-only";
import { shiftDateKey, userDayKey } from "@/lib/tz/format";
import { startOfLocalDayKey } from "@/lib/tz/local-day";
import { VACCINE_CATALOG } from "@/lib/vaccinations/vaccine-catalog";

import { cookieJar, headerJar } from "./mock-next-headers";
import { getPrismaClient, truncateAllTables } from "./setup";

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

const OWNER_ID = "latest-dose-owner";
const TZ = "Europe/Berlin";
const DAY_MS = 24 * 60 * 60 * 1000;

/** A plain calendar date `days` back, as the dose form sends it. */
function dayKeyAgo(days: number): string {
  return dateOnlyKey(new Date(Date.now() - days * DAY_MS));
}

/** The booster mint's month-to-day conversion, capped at ten years. */
function intervalDaysOf(months: number): number {
  return Math.min(3650, Math.round(months * 30.4375));
}

async function seedSession() {
  const prisma = getPrismaClient();
  await prisma.user.create({
    data: {
      id: OWNER_ID,
      username: "latest-dose-owner",
      email: "latest-dose-owner@example.test",
      timezone: TZ,
    },
  });
  const session = await prisma.session.create({
    data: {
      userId: OWNER_ID,
      expiresAt: new Date(Date.now() + 7 * DAY_MS),
      mfaVerifiedAt: new Date(),
    },
  });
  cookieJar.set("healthlog_session", session.id);
}

async function createDose(antigenSlug: string, day: string): Promise<string> {
  const res = await createVaccination(
    new Request("http://localhost/api/vaccinations", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ occurredAt: day, antigenSlug }),
    }) as never,
  );
  expect(res.status, JSON.stringify(await res.clone().json())).toBe(201);
  return ((await res.json()) as { data: { id: string } }).data.id;
}

async function plan(vaccinationId: string, intervalMonths: number) {
  const res = await mintBooster(
    new Request(`http://localhost/api/vaccinations/${vaccinationId}/booster`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ intervalMonths, label: "Booster" }),
    }) as never,
    { params: Promise.resolve({ id: vaccinationId }) },
  );
  // 201 for a new reminder, 200 for one re-planned in place.
  expect([200, 201], JSON.stringify(await res.clone().json())).toContain(
    res.status,
  );
}

async function correctDate(vaccinationId: string, day: string) {
  const res = await patchVaccination(
    new Request(`http://localhost/api/vaccinations/${vaccinationId}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ occurredAt: day }),
    }) as never,
    { params: Promise.resolve({ id: vaccinationId }) },
  );
  expect(res.status, JSON.stringify(await res.clone().json())).toBe(200);
}

async function removeDose(vaccinationId: string) {
  const res = await deleteVaccination(
    new Request(`http://localhost/api/vaccinations/${vaccinationId}`, {
      method: "DELETE",
    }) as never,
    { params: Promise.resolve({ id: vaccinationId }) },
  );
  expect(res.status, JSON.stringify(await res.clone().json())).toBe(200);
}

async function restoreDose(vaccinationId: string) {
  const res = await restoreVaccination(
    new Request(`http://localhost/api/vaccinations/${vaccinationId}/restore`, {
      method: "POST",
    }) as never,
    { params: Promise.resolve({ id: vaccinationId }) },
  );
  expect(res.status, JSON.stringify(await res.clone().json())).toBe(200);
}

/** The days the reminder's ledger says a dose settled it, oldest first. */
async function vaccinationEventDays(antigen: string): Promise<string[]> {
  const reminder = await boosterFor(antigen);
  const events = await getPrismaClient().measurementReminderEvent.findMany({
    where: {
      reminderId: reminder.id,
      kind: "SATISFIED",
      source: "vaccination",
    },
    orderBy: { occurredAt: "asc" },
  });
  return events.map((event) => userDayKey(event.occurredAt, TZ));
}

async function boosterFor(antigen: string) {
  return getPrismaClient().measurementReminder.findFirstOrThrow({
    where: { userId: OWNER_ID, deletedAt: null, vaccinationAntigen: antigen },
  });
}

/** The reminder is anchored on `day` and due one interval after it. */
async function expectDueAfter(antigen: string, day: string, months: number) {
  const reminder = await boosterFor(antigen);
  expect(reminder.lastSatisfiedAt).toEqual(startOfLocalDayKey(day, TZ));
  expect(userDayKey(reminder.nextDueAt!, TZ)).toBe(
    shiftDateKey(day, intervalDaysOf(months)),
  );
}

beforeEach(async () => {
  await truncateAllTables(getPrismaClient());
  cookieJar.clear();
  headerJar.clear();
  await seedSession();
});

describe("COVID-19: two doses, one booster, a gap, one more booster", () => {
  const primary1 = dayKeyAgo(5 * 365 + 120);
  const primary2 = dayKeyAgo(5 * 365 + 90);
  const booster1 = dayKeyAgo(4 * 365 + 30);
  const latest = dayKeyAgo(25);

  it("counts from the latest dose when the booster was planned from it and the Pass was transcribed afterwards", async () => {
    const latestId = await createDose("covid-19", latest);
    await plan(latestId, 12);

    await createDose("covid-19", primary1);
    await createDose("covid-19", primary2);
    await createDose("covid-19", booster1);

    await expectDueAfter("covid-19", latest, 12);
    expect((await boosterFor("covid-19")).nextDueAt!.getTime()).toBeGreaterThan(
      Date.now(),
    );
  });

  it("counts from the latest dose when the doses were logged in order", async () => {
    const firstId = await createDose("covid-19", primary1);
    await plan(firstId, 12);
    await createDose("covid-19", primary2);
    await createDose("covid-19", booster1);
    await createDose("covid-19", latest);

    await expectDueAfter("covid-19", latest, 12);
  });

  it("counts from the latest dose once a mistyped date is corrected into the present", async () => {
    const firstId = await createDose("covid-19", primary1);
    await plan(firstId, 12);
    await createDose("covid-19", primary2);
    await createDose("covid-19", booster1);
    // Saved with last year's date by mistake, then corrected.
    const typoId = await createDose("covid-19", dayKeyAgo(4 * 365));
    await correctDate(typoId, latest);

    await expectDueAfter("covid-19", latest, 12);
  });

  it("never pulls the due date back when the booster is planned again from an older dose", async () => {
    const latestId = await createDose("covid-19", latest);
    await plan(latestId, 12);
    const oldId = await createDose("covid-19", booster1);
    await plan(oldId, 12);

    await expectDueAfter("covid-19", latest, 12);
  });

  it("counts a changed interval from the latest dose when the booster is planned again", async () => {
    const latestId = await createDose("covid-19", latest);
    await plan(latestId, 12);
    const oldId = await createDose("covid-19", booster1);
    await plan(oldId, 24);

    await expectDueAfter("covid-19", latest, 24);
  });
});

describe("every catalogue vaccine with a booster interval, across a gap", () => {
  const withBooster = VACCINE_CATALOG.filter(
    (entry) => entry.boosterIntervalMonths !== null,
  );

  it("covers series-then-booster and seasonal entries alike", () => {
    expect(withBooster.some((e) => e.typicalSeriesDoses === null)).toBe(true);
    expect(withBooster.some((e) => (e.typicalSeriesDoses ?? 0) > 1)).toBe(true);
  });

  it.each(withBooster.map((entry) => [entry.slug, entry] as const))(
    "%s: due one interval after the latest dose, whatever the entry order",
    async (_slug, entry) => {
      const months = entry.boosterIntervalMonths!;
      const intervalDays = intervalDaysOf(months);
      const latest = dayKeyAgo(20);
      // The base series, finished two full intervals before the latest dose:
      // at least one booster was skipped in between.
      const series = Array.from(
        { length: entry.typicalSeriesDoses ?? 1 },
        (_, index) => dayKeyAgo(20 + 2 * intervalDays + (index + 1) * 30),
      );

      const latestId = await createDose(entry.slug, latest);
      await plan(latestId, months);
      for (const day of series) await createDose(entry.slug, day);

      await expectDueAfter(entry.components[0]!, latest, months);
    },
  );
});

describe("tetanus: a mistyped date is reversible", () => {
  const older = dayKeyAgo(9 * 365);
  const original = dayKeyAgo(8 * 365);
  const typo = dayKeyAgo(30);

  it("counts from the corrected date when a date moved forward by mistake is moved back", async () => {
    await createDose("tetanus", older);
    const id = await createDose("tetanus", original);
    await plan(id, 120);

    await correctDate(id, typo);
    await expectDueAfter("tetanus", typo, 120);

    await correctDate(id, original);
    await expectDueAfter("tetanus", original, 120);
    expect(await vaccinationEventDays("tetanus")).not.toContain(typo);
  });

  it("counts from the dose that is left when the newest dose is deleted", async () => {
    await createDose("tetanus", older);
    const typoId = await createDose("tetanus", typo);
    await plan(typoId, 120);

    await removeDose(typoId);
    await expectDueAfter("tetanus", older, 120);
    expect(await vaccinationEventDays("tetanus")).not.toContain(typo);

    await restoreDose(typoId);
    await expectDueAfter("tetanus", typo, 120);
  });

  it("counts from nothing once the only dose is deleted", async () => {
    const id = await createDose("tetanus", typo);
    await plan(id, 120);

    await removeDose(id);
    const reminder = await boosterFor("tetanus");
    expect(reminder.lastSatisfiedAt).toBeNull();
    expect(await vaccinationEventDays("tetanus")).toEqual([]);
  });

  it("keeps a booster marked done by hand where the person put it", async () => {
    const id = await createDose("tetanus", original);
    await plan(id, 120);
    const reminder = await boosterFor("tetanus");
    const doneAt = startOfLocalDayKey(dayKeyAgo(10), TZ);
    await getPrismaClient().measurementReminder.update({
      where: { id: reminder.id },
      data: { lastSatisfiedAt: doneAt },
    });
    await getPrismaClient().measurementReminderEvent.create({
      data: {
        userId: OWNER_ID,
        reminderId: reminder.id,
        kind: "SATISFIED",
        occurredAt: doneAt,
        onTime: true,
        source: "manual",
      },
    });

    await correctDate(id, older);
    await removeDose(id);
    expect((await boosterFor("tetanus")).lastSatisfiedAt).toEqual(doneAt);
  });
});
