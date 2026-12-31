import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { requireAuth } = vi.hoisted(() => ({ requireAuth: vi.fn() }));
vi.mock("@/lib/api-handler", () => ({ requireAuth }));

import { readSource } from "@/__tests__/helpers/source-files";
import {
  asCrisisReply,
  crisisReply,
  withCrisisReply,
} from "@/lib/ai/coach/crisis/reply";
import { locales } from "@/lib/i18n/config";
import { crisisResourcesForLocale } from "@/lib/mental-health/crisis-resources";

const chat = (body: object, headers: Record<string, string> = {}) =>
  new NextRequest("http://localhost/api/insights/chat", {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
const CRISIS = { message: "Ich will mich umbringen" };

beforeEach(() => {
  requireAuth.mockReset();
  requireAuth.mockResolvedValue({ user: { id: "u1", locale: "de" } });
});

describe("crisisReply", () => {
  it.each(locales)(
    "%s: names the emergency number and a helpline",
    (locale) => {
      const text = crisisReply({
        request: chat(CRISIS),
        locale,
        userLocale: locale,
      });
      const { emergencyNumber, resources } = crisisResourcesForLocale(locale);
      expect(text).toContain(emergencyNumber);
      for (const { contacts } of resources) {
        for (const contact of contacts) expect(text).toContain(contact);
      }
      expect(text).not.toMatch(/mentalHealth\.|coach\.|[{}]/);
    },
  );

  it("takes the country an app sends, and never the one of a browser", () => {
    const args = { locale: "en", userLocale: "en" } as const;
    const plain = crisisReply({ request: chat(CRISIS), ...args });
    const headers = { "accept-language": "en-GB,en;q=0.9" };
    expect(crisisReply({ request: chat(CRISIS, headers), ...args })).toBe(
      plain,
    );
    const { emergencyNumber } = crisisResourcesForLocale("en-GB");
    expect(
      crisisReply({
        request: chat(CRISIS, { ...headers, authorization: "Bearer hlk_x" }),
        ...args,
      }),
    ).toContain(emergencyNumber);
  });
});

describe("withCrisisReply", () => {
  it("leaves every other message to the route, whatever it answers", async () => {
    const answer = new Response("no", { status: 403 });
    const route = withCrisisReply(async () => answer);
    expect(await route(chat({ message: "Wie war mein Puls?" }))).toBe(answer);
    expect(requireAuth).not.toHaveBeenCalled();
  });

  it("passes on the route's own crisis reply, body still readable", async () => {
    const route = withCrisisReply(async (request) =>
      asCrisisReply(new Response((await request.json()).message)),
    );
    expect(await (await route(chat(CRISIS))).text()).toBe(CRISIS.message);
  });

  it.each([
    [
      "AI is off",
      async () => {
        throw new Error("403");
      },
    ],
    ["a limit is spent", async () => new Response("{}", { status: 429 })],
    [
      "no provider is set up",
      async () => new Response('data: {"type":"error"}'),
    ],
  ])("answers when %s", async (_name, handler) => {
    const response = await withCrisisReply(handler)(
      chat({ ...CRISIS, conversationId: "c1" }),
    );
    expect(response.status).toBe(200);
    const body = await response.text();
    expect(body).toContain('"type":"token"');
    expect(body).toContain("112");
    expect(body).toContain('"type":"done","conversationId":"c1"');
  });

  it("does not answer a caller who is not signed in", async () => {
    requireAuth.mockRejectedValue(new Error("401"));
    const route = withCrisisReply(async () => {
      throw new Error("401");
    });
    await expect(route(chat(CRISIS))).rejects.toThrow("401");
  });

  it.each([
    "src/app/api/insights/chat/route.ts",
    "src/app/api/insights/chat/fenced/route.ts",
    "src/app/api/documents/inbound/[id]/chat/route.ts",
  ])("%s answers a crisis before it screens the message", (file) => {
    const source = readSource(file, ["mentionsCrisis(message)"]);
    expect(source).toMatch(
      /export const POST = apiHandler\(\s*withCrisisReply\(/,
    );
    const crisis = source.indexOf("if (mentionsCrisis(message))");
    const screens = [
      source.indexOf("= detectRefusal({"),
      source.indexOf("= screenFencedInbound({"),
    ].filter((at) => at > 0);
    expect(crisis).toBeGreaterThan(0);
    expect(screens).toHaveLength(1);
    expect(crisis).toBeLessThan(screens[0]);
  });
});
