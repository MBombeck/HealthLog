/**
 * A write that feeds a cached answer clears it. These four did not, one per
 * sweep of `src/lib/cache/invalidate.ts`: the page refetched right after the
 * save and got the body from before it back, for up to eleven minutes.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { caches } from "@/lib/cache/server-cache";
import { encryptCategoryLabel } from "@/lib/medication-category";
import {
  CUSTOM_TAG_KEY_PREFIX,
  encryptCustomLabel,
} from "@/lib/mood/custom-tags";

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
      set: (name: string, value: string) => {
        cookieJar.set(name, value);
      },
      delete: (name: string) => {
        cookieJar.delete(name);
      },
    })),
  };
});

const DAY_MS = 86_400_000;
const CATEGORY_KEY = "custom:cachecell";
const TAG_KEY = `${CUSTOM_TAG_KEY_PREFIX}cachecell`;
let userId: string;

beforeEach(async () => {
  const prisma = getPrismaClient();
  await truncateAllTables(prisma);
  cookieJar.clear();
  headerJar.clear();
  const user = await prisma.user.create({
    data: {
      username: "cache-cells",
      email: "cache-cells@example.test",
      timezone: "Europe/Berlin",
    },
  });
  userId = user.id;
  const session = await prisma.session.create({
    data: { userId, expiresAt: new Date(Date.now() + DAY_MS) },
  });
  cookieJar.set("healthlog_session", session.id);
});

type Handler = (
  request: NextRequest,
  context: { params: Promise<Record<string, string>> },
) => Promise<Response>;

async function call(
  handler: unknown,
  method: string,
  body: unknown,
  params: Record<string, string> = {},
): Promise<number> {
  const response = await (handler as Handler)(
    new NextRequest("http://localhost/api/write", {
      method,
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve(params) },
  );
  return response.status;
}

/** Put one cell of the account into `cache` and tell whether it is still there. */
function cell(cache: keyof typeof caches) {
  const target = caches[cache] as unknown as {
    set(key: string, value: unknown): void;
    get(key: string): unknown;
  };
  const key = `${userId}|cell`;
  target.set(key, { from: "before the write" });
  expect(target.get(key)).not.toBeNull();
  return () => target.get(key) !== null;
}

describe("a cached answer after the write that changes it", () => {
  it("is gone for the targets when diabetes is switched on", async () => {
    const cached = cell("insightsTargets");
    const { PATCH } = await import("@/app/api/auth/me/diabetes/route");
    expect(await call(PATCH, "PATCH", { hasDiabetes: true })).toBe(200);
    expect(cached()).toBe(false);
  });

  it("is gone for the medication list when a category is renamed", async () => {
    await getPrismaClient().medicationCategoryLabel.create({
      data: {
        userId,
        key: CATEGORY_KEY,
        labelEncrypted: encryptCategoryLabel("Heart"),
        sortOrder: 1,
      },
    });
    const cached = cell("medications");
    const { PATCH } =
      await import("@/app/api/medications/categories/[key]/route");
    expect(
      await call(PATCH, "PATCH", { label: "Vessels" }, { key: CATEGORY_KEY }),
    ).toBe(200);
    expect(cached()).toBe(false);
  });

  it("is gone for the mood insights when a tag is renamed", async () => {
    const prisma = getPrismaClient();
    const category = await prisma.moodTagCategory.create({
      data: { userId, key: "own", labelKey: "own", sortOrder: 1 },
    });
    await prisma.moodTag.create({
      data: {
        userId,
        categoryId: category.id,
        key: TAG_KEY,
        labelKey: TAG_KEY,
        labelEncrypted: encryptCustomLabel("Garden"),
      },
    });
    const cached = cell("moodInsights");
    const { PATCH } = await import("@/app/api/mood/tags/custom/[key]/route");
    expect(
      await call(PATCH, "PATCH", { label: "Allotment" }, { key: TAG_KEY }),
    ).toBe(200);
    expect(cached()).toBe(false);
  });

  it("is gone for the score grid when an illness day is noted", async () => {
    const episode = await getPrismaClient().illnessEpisode.create({
      data: {
        userId,
        label: "Cold",
        type: "INFECTION",
        lifecycle: "ACUTE",
        onsetAt: new Date(Date.now() - 2 * DAY_MS),
      },
    });
    const cached = cell("insightsDerived");
    const { POST } =
      await import("@/app/api/illness/episodes/[id]/day-logs/route");
    const day = new Date(Date.now() - DAY_MS).toISOString().slice(0, 10);
    expect(
      await call(
        POST,
        "POST",
        { date: day, functionalImpact: 2 },
        { id: episode.id },
      ),
    ).toBeLessThan(300);
    expect(cached()).toBe(false);
  });
});
