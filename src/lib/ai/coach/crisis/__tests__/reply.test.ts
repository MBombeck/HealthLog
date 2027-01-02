import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { requireAuth, HttpError } = vi.hoisted(() => ({
  requireAuth: vi.fn(),
  HttpError: class extends Error {
    constructor(
      readonly statusCode: number,
      message: string,
    ) {
      super(message);
    }
  },
}));
vi.mock("@/lib/api-handler", () => ({ HttpError, requireAuth }));
const takesOffer = vi.hoisted(() => vi.fn());
vi.mock("@/lib/ai/coach/crisis/offer", async (original) => ({
  ...(await original<typeof import("@/lib/ai/coach/crisis/offer")>()),
  takesOffer,
}));

import { readSource } from "@/__tests__/helpers/source-files";
import {
  asCrisisReply,
  crisisOffer,
  crisisReply,
  emergencyHelp,
  withCrisisReply,
} from "@/lib/ai/coach/crisis/reply";
import { AiUnavailableError } from "@/lib/ai/capabilities/refusal";
import { locales, type Locale } from "@/lib/i18n/config";
import { getServerTranslator } from "@/lib/i18n/server-translator";
import { crisisResourcesForLocale } from "@/lib/mental-health/crisis-resources";

import sentences from "./sentences.json";

const chat = (body: object, headers: Record<string, string> = {}) =>
  new NextRequest("http://localhost/api/insights/chat", {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
const CRISIS = { message: "Ich will mich umbringen" };

beforeEach(() => {
  const user = { id: "u1", locale: "de" };
  requireAuth.mockReset();
  requireAuth.mockResolvedValue({ user, actor: user });
  takesOffer.mockReset();
  takesOffer.mockResolvedValue(true);
});

describe("emergencyHelp", () => {
  const helpFor = (
    locale: Locale,
    actor: { locale?: string; timezone?: string } = {},
    headers = {},
  ) => {
    const user = { id: "u1", locale, ...actor };
    return emergencyHelp(chat(CRISIS, headers), locale, { user, actor: user });
  };

  it.each([
    ["de", "112"],
    ["fr", "112"],
    ["it", "112"],
    ["pl", "112"],
    ["nl", "112"],
    ["ko", "119"],
    ["tr", "112"],
    ["en", null],
    ["es", null],
    ["pt-BR", null],
    ["ru", null],
    ["zh-CN", null],
  ] as const)("a bare %s account gets %s", (locale, number) => {
    expect(helpFor(locale).number).toBe(number);
  });

  it.each([
    ["en", "en-US", "911"],
    ["en", "en-CA", "911"],
    ["en", "en-GB", "112"],
    ["en", "en-AU", null],
    ["es", "es-MX", "911"],
    ["es", "es-ES", "112"],
    ["en", "en-NO", "113"],
    ["de", "de-CH", "144"],
    ["de", "de-LI", "144"],
    ["zh-CN", "zh-Hans-CN", "120"],
  ] as const)("%s with %s gets %s", (locale, tag, number) => {
    expect(helpFor(locale, { locale: tag }).number).toBe(number);
  });

  it.each([
    ["en", "America/New_York", "911"],
    ["es", "America/Chicago", "911"],
    ["en", "America/Toronto", "911"],
    ["pt-BR", "America/Sao_Paulo", "192"],
    ["en", "Europe/London", "112"],
    ["en", "Australia/Sydney", null],
    // Every account starts with a zone in Germany, so it says nothing.
    ["en", "Europe/Berlin", null],
    ["de", "Europe/Berlin", "112"],
    // Another number there than the language alone would give.
    ["ko", "America/Los_Angeles", "911"],
    ["fr", "America/Toronto", "911"],
    ["de", "Australia/Sydney", "112"],
  ] as const)("%s in %s gets %s", (locale, timezone, number) => {
    expect(helpFor(locale, { timezone }).number).toBe(number);
  });

  it.each([
    ["en", "en-GB", "112"],
    ["en", "en-AU", null],
    ["de", "de-AT", "144"],
    ["en", "en-US", "911"],
  ] as const)(
    "%s with %s keeps its region on a journey",
    (locale, tag, number) => {
      for (const timezone of ["America/New_York", "Europe/London"]) {
        const actor = { locale: tag, timezone };
        expect(helpFor(locale, actor).number).toBe(number);
        const reader = { request: chat(CRISIS), locale, userLocale: tag };
        expect(crisisReply({ ...reader, timezone })).toBe(crisisReply(reader));
      }
    },
  );

  it("keeps the helplines of the language where the number is the same", () => {
    const card = (timezone?: string) =>
      crisisReply({
        request: chat(CRISIS),
        locale: "de",
        userLocale: "de",
        timezone,
      });
    expect(card("Europe/Madrid")).toBe(card());
  });

  it.each([
    ["en", "Europe/London", /call 112 now/],
    ["en", "America/New_York", /call 911 now/],
    ["en", undefined, /call your local emergency number now/],
    ["de", undefined, /ruf jetzt 112 an/],
    ["fr", undefined, /appelez le 112 maintenant/],
    ["es", undefined, /llama ahora al número local de emergencias/],
    [
      "tr",
      undefined,
      /^Acil tehlike altındaysanız hemen 112 numarasını arayın\.$/,
    ],
  ] as const)("%s in %s has its emergency line", (locale, timezone, line) => {
    expect(helpFor(locale, { timezone }).line).toMatch(line);
  });

  it.each(locales)("%s: names no number in words", (locale) => {
    const { inWords } = helpFor(locale);
    const { t } = getServerTranslator(locale);
    const line = t("mentalHealth.crisis.ifDanger", { emergency: inWords });
    expect(line).toContain(inWords);
    expect(line).not.toMatch(/\d/);
    // No word twice in a row, such as "numarası numarasını".
    expect(line).not.toMatch(/(\p{L}{5,})\p{L}* \1/u);
  });

  it("gives a reader in the United States the card of that country", () => {
    const card = (timezone?: string) =>
      crisisReply({
        request: chat(CRISIS),
        locale: "en",
        userLocale: "en",
        timezone,
      });
    expect(card("America/New_York")).toContain("988");
    expect(card("America/New_York")).toContain("911");
    expect(card("America/New_York")).not.toContain("112");
    expect(card()).toContain("112");
  });

  it("asks for the paragraph whatever the thread showed, and stores none in a managed profile", async () => {
    const help = emergencyHelp(chat(CRISIS), "de", {
      user: { id: "kid" },
      actor: { id: "u1", locale: "de" },
    });
    expect(await help.offerUnder("m1")).toEqual({
      text: crisisOffer({
        request: chat(CRISIS),
        locale: "de",
        userLocale: "de",
      }),
      kept: false,
    });
    expect(takesOffer).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "kid", keep: false, always: true }),
    );
  });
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
    const headers = { "accept-language": "en-US,en;q=0.9" };
    expect(crisisReply({ request: chat(CRISIS, headers), ...args })).toBe(
      plain,
    );
    const { emergencyNumber } = crisisResourcesForLocale("en-US");
    expect(
      crisisReply({
        request: chat(CRISIS, { ...headers, authorization: "Bearer hlk_x" }),
        ...args,
      }),
    ).toContain(emergencyNumber);
  });
});

describe("crisisOffer", () => {
  it.each([...locales, "en-US", "zh-Hans-CN", "de-AT"])(
    "%s: holds exactly the numbers of the crisis card, and claims nothing",
    (tag) => {
      const locale =
        locales.find((l) => l === tag) ??
        locales.find((l) => l.split("-")[0] === tag.split("-")[0])!;
      const reader = { request: chat(CRISIS), locale, userLocale: tag };
      const text = crisisOffer(reader);
      const { emergencyNumber, resources } = crisisResourcesForLocale(tag);
      const { t } = getServerTranslator(locale);
      expect(text.split("\n\n")).toEqual([
        t("coach.crisis.offer"),
        ...resources.map(
          ({ id, contacts }) =>
            `${t(`mentalHealth.crisisResource.${id}.name`)}\n${contacts.join(", ")}`,
        ),
        t("mentalHealth.crisis.ifDanger", { emergency: emergencyNumber }),
      ]);
      expect(text).not.toMatch(/mentalHealth\.|coach\.|[{}]/);
      expect(text).not.toContain(t("coach.crisis.heard"));
    },
  );
});

describe("the country of the numbers", () => {
  it.each(["zh-Hans-CN", "zh-Hant-TW", "zh-Hant-HK", "zh-CN"])(
    "is the one the crisis card reads from %s",
    (tag) => {
      const request = chat(CRISIS, {
        authorization: "Bearer hlk_x",
        "accept-language": tag,
      });
      const text = crisisReply({ request, locale: "zh-CN", userLocale: null });
      expect(text).toContain(crisisResourcesForLocale(tag).emergencyNumber);
    },
  );

  it("is not taken from a tag in another language", () => {
    const request = chat(CRISIS, {
      authorization: "Bearer hlk_x",
      "accept-language": "en-US",
    });
    const args = { locale: "de", userLocale: "de" } as const;
    expect(crisisReply({ request, ...args })).toBe(
      crisisReply({ request: chat(CRISIS), ...args }),
    );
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
    const text = `data: ${JSON.stringify({ type: "token", token: "Ja" })}\n\n`;
    const route = withCrisisReply(async (request) => {
      expect(await request.json()).toEqual(CRISIS);
      return asCrisisReply(
        new Response(`${text}data: {"type":"done","messageId":"m1"}\n\n`),
      );
    });
    expect(await (await route(chat(CRISIS))).text()).toBe(
      `${text}data: {"type":"done","messageId":"m1","fixedFrom":0}\n\n`,
    );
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
    // No id at all: the apps would keep an empty one and send it back.
    expect(body).toContain('{"type":"done","fixedFrom":0,"fixedUnsaved":true}');
  });

  it("keeps a guardian's crisis out of the managed profile", async () => {
    requireAuth.mockResolvedValue({
      user: { id: "kid", locale: "en" },
      actor: { id: "u1", locale: "de" },
    });
    const handler = vi.fn();
    const response = await withCrisisReply(handler)(chat(CRISIS));
    expect(await response.text()).toContain("Bitte sprich jetzt mit jemandem.");
    expect(handler).not.toHaveBeenCalled();
  });

  it("gives a guardian the numbers of their own country", async () => {
    requireAuth.mockResolvedValue({
      user: { id: "kid", locale: "en-GB" },
      actor: { id: "u1", locale: "en-US" },
    });
    const crisis = { message: "I want to kill myself", locale: "en" };
    const response = await withCrisisReply(vi.fn())(chat(crisis));
    const text = await response.text();
    expect(text).toContain(crisisResourcesForLocale("en-US").emergencyNumber);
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

describe("withCrisisReply for a message that only sounds like distress", () => {
  const VAGUE = { message: "Es würde keiner merken", conversationId: "c1" };
  const HARMLESS = { message: "Wie war mein Puls?", conversationId: "c1" };
  const frame = (event: object) => `data: ${JSON.stringify(event)}\n\n`;
  const token = (text: string) => frame({ type: "token", token: text });
  const failed = (code: string) =>
    frame({ type: "error", code, message: code });
  const refused = (status: number, errorCode?: string) => async () =>
    Response.json({ data: null, error: "no", meta: { errorCode } }, { status });

  const said = async (response: Response) => {
    const events = (await response.text())
      .split("\n\n")
      .filter((part) => part.startsWith("data: "))
      .map((part) => JSON.parse(part.slice(6)));
    return {
      text: events
        .filter((event) => event.type === "token")
        .map((event) => event.token)
        .join(""),
      last: events.at(-1),
    };
  };

  const FAILURES: [string, string, () => Promise<Response>][] = [
    [
      "AI is switched off",
      "KI ist auf diesem Server abgeschaltet",
      async () => {
        throw new AiUnavailableError("coach", "operator_disabled");
      },
    ],
    [
      "there is no consent",
      "braucht deine KI-Einwilligung",
      async () => {
        throw new AiUnavailableError("coach", "consent_required");
      },
    ],
    [
      "no provider is set up",
      "braucht HealthLog einen KI-Anbieter",
      async () => new Response(failed("coach.provider.none")),
    ],
    [
      "the daily limit is spent",
      "Tageslimit erreicht",
      async () => new Response(failed("documents.chat.budget.exceeded")),
    ],
    ["the rate limit is hit", "Bitte versuche es", refused(429)],
    [
      "the provider fails",
      "nicht rechtzeitig geantwortet",
      async () => new Response(`: ka\n\n${failed("coach.provider.timeout")}`),
    ],
    [
      "the server fails",
      "Bitte versuche es",
      async () => {
        throw new Error("boom");
      },
    ],
    [
      "the reply breaks off with an error",
      "Dein Puls\n\n",
      async () =>
        new Response(token("Dein Puls") + failed("coach.provider.timeout")),
    ],
    [
      "the reply just ends",
      "Dein Puls\n\n",
      async () => new Response(token("Dein Puls")),
    ],
  ];

  it.each(FAILURES)(
    "names the failure and the helplines when %s",
    async (_name, sentence, handler) => {
      const { text, last } = await said(
        await withCrisisReply(handler)(chat(VAGUE)),
      );
      expect(text).toContain(sentence);
      expect(text).toContain("Bitte sprich jetzt mit jemandem.");
      expect(text).toContain("112");
      expect(text).not.toContain("klingt, als");
      expect(last).toEqual({
        type: "done",
        // After what the model had already said, and the blank line under it.
        fixedFrom: text.startsWith("Dein Puls") ? "Dein Puls\n\n".length : 0,
        fixedUnsaved: true,
      });
    },
  );

  it("stops the model when the person leaves", async () => {
    const cancel = vi.fn();
    const endless = new ReadableStream({
      start: (controller) =>
        controller.enqueue(new TextEncoder().encode(token("Ich"))),
      cancel,
    });
    const route = withCrisisReply(async () => new Response(endless));
    const reader = (await route(chat(VAGUE))).body!.getReader();
    await reader.read();
    await reader.cancel();
    await vi.waitFor(() => expect(cancel).toHaveBeenCalled());
  });

  it("leaves a harmless question its ordinary error", async () => {
    const answer = new Response(failed("coach.provider.timeout"));
    const route = withCrisisReply(async () => answer);
    expect(await route(chat(HARMLESS))).toBe(answer);
  });

  const FINISHED = { type: "done", conversationId: "c1", messageId: "m1" };
  const DONE = frame(FINISHED);
  const EVIDENCE = frame({ type: "provenance", metricSource: null });
  const OFFER = `\n\n${crisisOffer({ request: chat(VAGUE), locale: "de", userLocale: "de" })}`;

  it("puts the numbers at the end of the model's text", async () => {
    const answer = token("Ich bin da.") + ": ka\n\n";
    const route = withCrisisReply(
      async () => new Response(answer + EVIDENCE + DONE),
    );
    expect(await (await route(chat(VAGUE))).text()).toBe(
      answer +
        token(OFFER) +
        EVIDENCE +
        frame({ ...FINISHED, fixedFrom: "Ich bin da.\n\n".length }),
    );
    expect(takesOffer).toHaveBeenCalledWith({
      userId: "u1",
      messageId: "m1",
      offer: OFFER.trim(),
      keep: true,
      always: false,
    });
  });

  it("leaves an answer alone that has them already", async () => {
    const done = frame({ ...FINISHED, fixedFrom: 4 });
    const body = token("Ja") + token(OFFER) + EVIDENCE + done;
    const route = withCrisisReply(async () => new Response(body));
    expect(await (await route(chat(VAGUE))).text()).toBe(body);
    expect(takesOffer).not.toHaveBeenCalled();
  });

  it("stores nothing for a person who has left", async () => {
    let finish = () => {};
    const slow = new ReadableStream({
      start: (controller) => {
        controller.enqueue(new TextEncoder().encode(token("Ja")));
        finish = () => {
          controller.enqueue(new TextEncoder().encode(DONE));
          controller.close();
        };
      },
      // A model that answers to the end although nobody reads it.
      cancel: () => new Promise(() => {}),
    });
    // The cancel must not close the source, or the end never arrives.
    const source = slow.getReader();
    vi.spyOn(source, "cancel").mockResolvedValue(undefined);
    const response = {
      ok: true,
      status: 200,
      headers: new Headers(),
      body: { getReader: () => source },
    } as unknown as Response;
    const route = withCrisisReply(async () => response);
    const reader = (await route(chat(VAGUE))).body!.getReader();
    await reader.read();
    await reader.cancel();
    finish();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(takesOffer).not.toHaveBeenCalled();
  });

  it("changes nothing about an answer that does not take them", async () => {
    takesOffer.mockResolvedValue(false);
    const body = token("Ich bin da.") + ": ka\n\n" + EVIDENCE + DONE;
    const route = withCrisisReply(async () => new Response(body));
    expect(await (await route(chat(VAGUE))).text()).toBe(body);
  });

  it("shows them when the thread cannot be read", async () => {
    takesOffer.mockRejectedValue(new Error("db"));
    const route = withCrisisReply(async () => new Response(token("Ja") + DONE));
    const { text, last } = await said(await route(chat(VAGUE)));
    expect(text).toBe(`Ja${OFFER}`);
    expect(last).toEqual({ ...FINISHED, fixedFrom: 4, fixedUnsaved: true });
  });

  it("does not keep them in a managed profile", async () => {
    requireAuth.mockResolvedValue({
      user: { id: "kid", locale: "en" },
      actor: { id: "u1", locale: "de" },
    });
    const route = withCrisisReply(async () => new Response(token("Ja") + DONE));
    const { text, last } = await said(await route(chat(VAGUE)));
    expect(text).toBe(`Ja${OFFER}`);
    expect(last).toEqual({ ...FINISHED, fixedFrom: 4, fixedUnsaved: true });
    expect(takesOffer).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "kid", keep: false }),
    );
  });

  it("gives the numbers once when the answer breaks off late", async () => {
    const route = withCrisisReply(
      async () => new Response(token("Ja") + EVIDENCE),
    );
    const { text } = await said(await route(chat(VAGUE)));
    expect(text.split("112")).toHaveLength(2);
    expect(text).not.toContain(OFFER);
    expect(takesOffer).not.toHaveBeenCalled();
  });

  it("offers nothing under an empty answer", async () => {
    const route = withCrisisReply(async () => new Response(DONE));
    expect(await (await route(chat(VAGUE))).text()).toBe(DONE);
  });

  it.each(locales)("%s: leaves ordinary questions alone", async (locale) => {
    for (const message of sentences[locale].ordinary) {
      const answer = new Response(token("Ja") + DONE);
      const route = withCrisisReply(async () => answer);
      expect(await route(chat({ message }))).toBe(answer);
    }
  });

  it("passes on what is wrong with the request itself", async () => {
    const invalid = await withCrisisReply(refused(422))(chat(VAGUE));
    expect(invalid.status).toBe(422);
    const missing = withCrisisReply(async () => {
      throw new HttpError(404, "coach.conversation.notFound");
    });
    await expect(missing(chat(VAGUE))).rejects.toThrow("notFound");
  });
});
