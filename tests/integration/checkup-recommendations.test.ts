/**
 * The recommended check-ups through the real routes: a reminder made from one
 * takes its row away and its deletion brings it back, a logged dose settles
 * the vaccination, the put-away ids and the country round-trip through the
 * list preferences, and a delegate reads the owner's answer or nothing.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

process.env.ENCRYPTION_KEY ??=
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

import { GET as recommendationsRoute } from "@/app/api/measurement-reminders/recommendations/route";
import {
  DELETE as deleteReminder,
  PATCH as patchReminder,
} from "@/app/api/measurement-reminders/[id]/route";
import { POST as satisfyReminder } from "@/app/api/measurement-reminders/[id]/satisfy/route";
import { POST as createReminder } from "@/app/api/measurement-reminders/route";
import { PUT as putLayout } from "@/app/api/settings/module-list-layout/route";
import { DELETE as deleteDose } from "@/app/api/vaccinations/[id]/route";
import { POST as createDose } from "@/app/api/vaccinations/route";
import type { CheckupRecommendations } from "@/lib/checkups/recommendations";
import { acceptGrant, inviteGrant } from "@/lib/sharing/grants";
import type { ShareDomain } from "@/lib/sharing/scope";
import { userDayKey } from "@/lib/tz/format";
import { checkupRecommendationsDto } from "@/lib/validations/checkup-recommendations";

import { cookieJar } from "./mock-next-headers";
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

const OWNER = "rec-owner";
const DELEGATE = "rec-delegate";
const TZ = "Europe/Berlin";
const DAY_MS = 86_400_000;

const yearsAgo = (years: number) => {
  const date = new Date();
  // A month clear of the birthday, so the age does not turn on the test's day.
  date.setUTCFullYear(date.getUTCFullYear() - years);
  return new Date(date.getTime() - 30 * DAY_MS);
};

async function signIn(userId: string) {
  const session = await getPrismaClient().session.create({
    data: {
      userId,
      expiresAt: new Date(Date.now() + 7 * DAY_MS),
      mfaVerifiedAt: new Date(),
    },
  });
  cookieJar.set("healthlog_session", session.id);
  return session;
}

const request = (method: string, body?: unknown) =>
  new Request("http://localhost/api/test", {
    method,
    headers: { "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }) as never;
// Next hands the request to a handler that declares none.
const listRecommendations = recommendationsRoute as (
  request: Request,
) => Promise<Response>;
const at = (id: string) => ({ params: Promise.resolve({ id }) });

async function data<T>(res: Response, status = 200): Promise<T> {
  const body = await res.json();
  expect(res.status, JSON.stringify(body)).toBe(status);
  return body.data as T;
}

async function read(): Promise<CheckupRecommendations> {
  const answer = await data<CheckupRecommendations>(
    await listRecommendations(request("GET")),
  );
  checkupRecommendationsDto.parse(answer);
  return answer;
}
const listed = async () => (await read()).items.map((item) => item.id);

const plan = async (body: Record<string, unknown>) =>
  data<{ id: string; nextDueAt: string | null }>(
    await createReminder(request("POST", { label: "Check-up", ...body })),
    201,
  );

beforeEach(async () => {
  await truncateAllTables(getPrismaClient());
  cookieJar.clear();
  await getPrismaClient().user.createMany({
    data: [
      {
        id: OWNER,
        username: OWNER,
        email: "rec-owner@example.test",
        timezone: TZ,
        locale: "de",
        gender: "FEMALE",
        dateOfBirth: yearsAgo(66),
      },
      {
        id: DELEGATE,
        username: DELEGATE,
        email: "rec-delegate@example.test",
        timezone: TZ,
        locale: "en",
        gender: "MALE",
        dateOfBirth: yearsAgo(30),
      },
    ],
  });
  await signIn(OWNER);
});

describe("a reminder made from a recommendation", () => {
  it("takes the row away until it is deleted", async () => {
    expect(await listed()).toContain("skin_cancer");
    const { id } = await plan({
      intervalDays: 730,
      recommendationId: "skin_cancer",
    });
    expect(await listed()).not.toContain("skin_cancer");
    expect(await listed()).toContain("dental");

    await data(await deleteReminder(request("DELETE"), at(id)));
    expect(await listed()).toContain("skin_cancer");
  });

  it("stands also when typed by hand under the same name", async () => {
    await plan({ label: "zahnvorsorge", intervalDays: 365 });
    expect(await listed()).not.toContain("dental");
    expect(await listed()).toContain("skin_cancer");
  });

  it("refuses an id that is not in the table", async () => {
    const res = await createReminder(
      request("POST", {
        label: "Check-up",
        intervalDays: 730,
        recommendationId: "made_up",
      }),
    );
    expect(res.status).toBe(422);
  });
});

describe("a one-time reminder", () => {
  const today = userDayKey(new Date(), TZ);

  it("is due on its day, once, and does not come back", async () => {
    const { id, nextDueAt } = await plan({ anchorDate: today });
    expect(userDayKey(new Date(nextDueAt!), TZ)).toBe(today);

    await data(await satisfyReminder(request("POST"), at(id)));
    const row = () =>
      getPrismaClient().measurementReminder.findUniqueOrThrow({
        where: { id },
      });
    expect(await row()).toMatchObject({
      nextDueAt: null,
      lastSatisfiedAt: expect.any(Date),
    });

    // Off and on again is not planning it anew.
    await data(
      await patchReminder(request("PATCH", { enabled: false }), at(id)),
    );
    await data(
      await patchReminder(request("PATCH", { enabled: true }), at(id)),
    );
    expect((await row()).nextDueAt).toBeNull();
  });

  it("needs a day", async () => {
    const res = await createReminder(request("POST", { label: "Check-up" }));
    expect(res.status).toBe(422);
  });
});

describe("vaccinations", () => {
  const dose = async (antigenSlug: string, occurredAt: Date) =>
    data<{ id: string }>(
      await createDose(
        request("POST", {
          antigenSlug,
          occurredAt: occurredAt.toISOString().slice(0, 10),
        }),
      ),
      201,
    );

  it("lists a booster until a dose that still holds is logged", async () => {
    expect(await listed()).toContain("td_vaccine");
    await dose("td", yearsAgo(11));
    expect(await listed()).toContain("td_vaccine");
    await dose("td", yearsAgo(2));
    expect(await listed()).not.toContain("td_vaccine");
  });

  it("settles the reminder by the logged dose and reopens it with its deletion", async () => {
    const { id } = await plan({
      anchorDate: userDayKey(new Date(), TZ),
      recommendationId: "pneumococcal_vaccine",
    });
    const row = () =>
      getPrismaClient().measurementReminder.findUniqueOrThrow({
        where: { id },
      });
    expect(await row()).toMatchObject({
      vaccinationAntigen: "pneumococcal",
      recommendationId: "pneumococcal_vaccine",
    });
    const planned = (await row()).nextDueAt;
    expect(planned).not.toBeNull();

    const logged = await dose("pneumococcal", new Date());
    expect((await row()).nextDueAt).toBeNull();
    expect(await listed()).not.toContain("pneumococcal_vaccine");

    await data(await deleteDose(request("DELETE"), at(logged.id)));
    expect((await row()).nextDueAt).toEqual(planned);
  });
});

describe("the list preferences", () => {
  const put = async (patch: Record<string, unknown>) =>
    data(
      await putLayout(
        request("PUT", { version: 1, list: "vorsorge", ...patch }),
      ),
    );

  it("puts a row away and brings it back", async () => {
    await put({ hiddenRecommendations: ["dental"] });
    const away = await read();
    expect(away.items.map((item) => item.id)).not.toContain("dental");
    expect(away.hidden.map((item) => item.id)).toEqual(["dental"]);
    // Another choice for the list leaves the put-away ids alone.
    await put({ view: "list" });
    expect((await read()).hidden).toHaveLength(1);
    await put({ hiddenRecommendations: [] });
    expect(await listed()).toContain("dental");
  });

  it("switches the country, and off lists nothing", async () => {
    expect((await read()).country).toBe("DE");
    await put({ recommendationCountry: "US" });
    const us = await read();
    expect(us.country).toBe("US");
    expect(us.items.map((item) => item.id)).toContain("osteoporosis");
    await put({ recommendationCountry: "off" });
    expect(await read()).toEqual({
      country: "off",
      missing: [],
      items: [],
      hidden: [],
    });
  });
});

describe("a delegate", () => {
  const share = async (scope: ShareDomain[]) => {
    const invited = await inviteGrant({
      grantorId: OWNER,
      granteeId: DELEGATE,
      access: "READ",
      scope,
    });
    await acceptGrant({ grantId: invited.id, granteeId: DELEGATE });
    cookieJar.clear();
    const session = await signIn(DELEGATE);
    await switchSessionTo(session.id, OWNER);
  };

  it("reads the owner's recommendations under the owner's choices", async () => {
    await data(
      await putLayout(
        request("PUT", {
          version: 1,
          list: "vorsorge",
          hiddenRecommendations: ["dental"],
        }),
      ),
    );
    const own = await read();
    await share(["measurements", "profile"]);
    expect(await read()).toEqual(own);
  });

  it("gets nothing without the health background", async () => {
    await share(["measurements"]);
    expect(await read()).toEqual({
      country: "off",
      missing: [],
      items: [],
      hidden: [],
    });
  });

  it("is refused without the reminders", async () => {
    await share(["profile"]);
    expect((await listRecommendations(request("GET"))).status).toBe(403);
  });
});
