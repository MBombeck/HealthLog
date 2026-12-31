/**
 * An app request is worded in the language the app runs in.
 *
 * The app authenticates with a Bearer token, carries no locale cookie and
 * names its language in `Accept-Language`. Only the daily digest let that
 * header outrank the account's stored language; every other route resolved
 * the stored one first, so an app running in German on an account stored as
 * English read English narratives and labels. This suite holds
 * the daily digest, the period narrative and the nutrient catalogue to the
 * header on a Bearer request, and to the account's stored language without
 * one.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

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

import { hashToken } from "@/lib/auth/hmac";

beforeEach(async () => {
  await truncateAllTables(getPrismaClient());
  cookieJar.clear();
  headerJar.clear();
  const { __resetAllCachesForTests } = await import("@/lib/cache/server-cache");
  __resetAllCachesForTests();
});

let counter = 0;

/** An account stored as English, signed in with an app token. */
async function appAccount(locale: string | null = "en") {
  const prisma = getPrismaClient();
  const user = await prisma.user.create({
    data: {
      username: `bearer-locale-${counter}`,
      email: `bearer-locale-${counter}@example.test`,
      role: "USER",
      locale,
      modulePreferencesJson: { nutrients: true },
    },
  });
  const raw = `hlk_bearer-locale-${counter++}`.padEnd(24, "0");
  await prisma.apiToken.create({
    data: {
      userId: user.id,
      name: "app",
      tokenHash: hashToken(raw),
      permissions: ["*"],
      expiresAt: new Date("2099-01-01T00:00:00Z"),
    },
  });
  headerJar.set("authorization", `Bearer ${raw}`);
  return user;
}

function request(path: string, acceptLanguage: string | null): NextRequest {
  if (acceptLanguage) headerJar.set("accept-language", acceptLanguage);
  return new NextRequest(`http://localhost${path}`, {
    headers: {
      authorization: headerJar.get("authorization") ?? "",
      ...(acceptLanguage ? { "accept-language": acceptLanguage } : {}),
    },
  });
}

async function json(res: Response) {
  expect(res.status).toBe(200);
  return ((await res.json()) as { data: Record<string, unknown> }).data;
}

describe("worded routes on a Bearer request", () => {
  it("words the daily digest in the app's language", async () => {
    await appAccount();
    const { GET } = await import("@/app/api/daily/digest/route");
    const body = await json(await GET(request("/api/daily/digest", "de-DE")));
    expect((body.languages as { response: string }).response).toBe("de");
  });

  it("reads the period narrative in the app's language", async () => {
    await appAccount();
    const { GET } = await import("@/app/api/insights/narrative/route");
    const body = await json(
      await GET(request("/api/insights/narrative?period=week", "de-DE")),
    );
    expect(body.locale).toBe("de");
  });

  it("names the nutrients in the app's language", async () => {
    await appAccount();
    const { GET } = await import("@/app/api/nutrients/catalog/route");
    const de = (await json(
      await (GET as unknown as (r: Request) => Promise<Response>)(
        request("/api/nutrients/catalog", "de-DE"),
      ),
    )) as unknown as { entries?: Array<{ code: string; label: string }> };
    headerJar.delete("accept-language");
    const en = (await json(
      await (GET as unknown as (r: Request) => Promise<Response>)(
        request("/api/nutrients/catalog", "en-US"),
      ),
    )) as unknown as { entries?: Array<{ code: string; label: string }> };
    const label = (body: typeof de, code: string) =>
      body.entries?.find((e) => e.code === code)?.label;
    expect(label(de, "iron")).toBe("Eisen");
    expect(label(de, "zinc")).toBe("Zink");
    expect(label(en, "iron")).toBe("Iron");
  });

  it("names the parts of the doctor report in the app's language", async () => {
    await appAccount();
    const { GET } = await import("@/app/api/meta/capabilities/route");
    const shareIn = async (lang: string) => {
      headerJar.delete("accept-language");
      const body = await json(
        await (GET as unknown as (r: Request) => Promise<Response>)(
          request("/api/meta/capabilities", lang),
        ),
      );
      return body.share as {
        leaves: string[];
        labels: Record<string, string>;
        groups: { id: string; label: string }[];
      };
    };
    const de = await shareIn("de-DE");
    const en = await shareIn("en-US");
    expect(de.labels.MEDICATION_LIST).toBe("Medikamentenliste");
    expect(en.labels.MEDICATION_LIST).toBe("Medication list");
    expect(de.groups.find((g) => g.id === "sensitive")?.label).toBe(
      "Sensible Daten",
    );
    expect(de.leaves).toEqual(en.leaves);
  });

  it("keeps the stored language when the request names none", async () => {
    await appAccount("de");
    const { GET } = await import("@/app/api/insights/narrative/route");
    const body = await json(
      await GET(request("/api/insights/narrative?period=week", null)),
    );
    expect(body.locale).toBe("de");
  });

  it("words the insight cards, the overview alerts and the target names in the app's language", async () => {
    const user = await appAccount();
    const prisma = getPrismaClient();
    await prisma.user.update({
      where: { id: user.id },
      data: { heightCm: 180 },
    });
    await prisma.measurement.create({
      data: {
        userId: user.id,
        type: "WEIGHT",
        value: 90,
        unit: "kg",
        measuredAt: new Date(Date.now() - 86_400_000),
      },
    });

    const cards = await import("@/app/api/insights/cards/route");
    const de = (await json(
      await (cards.GET as unknown as (r: Request) => Promise<Response>)(
        request("/api/insights/cards", "de-DE"),
      ),
    )) as unknown as Array<{ title: string; summary: string }>;
    expect(de[0]?.title).toBe("BMI im Bereich Übergewicht");
    expect(de[0]?.summary).toContain("27,8");

    // The overview body is cached per record; the language is the request's.
    const overview = await import("@/app/api/insights/comprehensive/route");
    const alertsIn = async (lang: string) => {
      headerJar.delete("accept-language");
      const body = await json(
        await (overview.GET as unknown as (r: Request) => Promise<Response>)(
          request("/api/insights/comprehensive", lang),
        ),
      );
      return body.alerts as Array<{ title: string }>;
    };
    expect((await alertsIn("de-DE"))[0]?.title).toBe(
      "BMI im Bereich Übergewicht",
    );
    expect((await alertsIn("en-US"))[0]?.title).toBe("BMI in overweight range");

    const targets = await import("@/app/api/insights/targets/route");
    headerJar.delete("accept-language");
    const body = (await json(
      await (targets.GET as unknown as (r: Request) => Promise<Response>)(
        request("/api/insights/targets", "fr-FR"),
      ),
    )) as unknown as { targets: Array<{ type: string; label: string }> };
    expect(body.targets.find((t) => t.type === "WEIGHT")?.label).toBe("Poids");
  });
});
