/**
 * An integration whose area is switched off can still be disconnected, and the
 * stored key is gone afterwards.
 */
import { beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

import { encrypt } from "@/lib/crypto";
import { isModuleEnabled } from "@/lib/modules/gate";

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
    })),
  };
});

const USER = "disconnect-module-off";

beforeEach(async () => {
  const prisma = getPrismaClient();
  await truncateAllTables(prisma);
  cookieJar.clear();
  headerJar.clear();
  await prisma.user.create({
    data: {
      id: USER,
      username: USER,
      email: `${USER}@example.test`,
      modulePreferencesJson: { nutrients: false, environment: false },
      sparkyfitnessUrlEncrypted: encrypt("https://sparky.example.test"),
      sparkyfitnessApiKeyEncrypted: encrypt("placeholder"),
      dawarichUrlEncrypted: encrypt("https://dawarich.example.test"),
      dawarichApiKeyEncrypted: encrypt("placeholder"),
    },
  });
  const session = await prisma.session.create({
    data: { userId: USER, expiresAt: new Date(Date.now() + 86_400_000) },
  });
  cookieJar.set("healthlog_session", session.id);
});

it.each([
  ["sparkyfitness", "nutrients"],
  ["dawarich", "environment"],
] as const)("%s disconnects while %s is off", async (provider, moduleKey) => {
  expect(await isModuleEnabled(USER, moduleKey)).toBe(false);
  const { POST } =
    provider === "dawarich"
      ? await import("@/app/api/dawarich/disconnect/route")
      : await import("@/app/api/sparkyfitness/disconnect/route");
  const res = await POST(
    new NextRequest(`http://localhost/api/${provider}/disconnect`, {
      method: "POST",
    }),
  );
  expect(res.status).toBe(200);
  const user = await getPrismaClient().user.findUniqueOrThrow({
    where: { id: USER },
  });
  expect(user[`${provider}UrlEncrypted`]).toBeNull();
  expect(user[`${provider}ApiKeyEncrypted`]).toBeNull();
});
