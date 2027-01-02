/**
 * The helplines under a model's answer to somebody in distress, on the three
 * chat routes against real Postgres: part of the stream and of the stored
 * message, once a day in a thread, absent from the next prompt.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

process.env.ENCRYPTION_KEY ??=
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

import { cookieJar, headerJar } from "./mock-next-headers";
import { getPrismaClient, switchSessionTo, truncateAllTables } from "./setup";
import { decryptFromBytes } from "@/lib/ai/coach/bytes-codec";
import { takesOffer } from "@/lib/ai/coach/crisis/offer";
import { crisisOffer } from "@/lib/ai/coach/crisis/reply";
import { appendMessage, createConversation } from "@/lib/ai/coach/persistence";
import { upsertContentIndex } from "@/lib/documents/content-index";
import { encrypt } from "@/lib/crypto";
import { encryptDocumentContent } from "@/lib/documents/store";
import { locales } from "@/lib/i18n/config";
import { getServerTranslator } from "@/lib/i18n/server-translator";
import { createManagedProfile } from "@/lib/managed-profiles/create";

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
      set: (name: string, value: string) => void cookieJar.set(name, value),
      delete: (name: string) => void cookieJar.delete(name),
    })),
  };
});
vi.mock("@/lib/insights/features", () => ({
  extractFeatures: vi.fn(async () => ({})),
}));
vi.mock("@/lib/i18n/server-locale", () => ({
  resolveServerLocale: vi.fn(async () => "en"),
}));
const complete = vi.hoisted(() => vi.fn());
vi.mock("@/lib/ai/provider-runner", async (original) => ({
  ...(await original<typeof import("@/lib/ai/provider-runner")>()),
  runRawCompletionWithFallback: complete,
  runStreamingRawCompletionWithFallback: complete,
}));
const entry = vi.hoisted(() => ({
  providerType: "openai",
  instance: { type: "openai", generateCompletion: () => undefined },
}));
vi.mock("@/lib/ai/provider", async (original) => ({
  ...(await original<typeof import("@/lib/ai/provider")>()),
  resolveProviderChain: vi.fn(async () => [entry]),
}));
vi.mock("@/lib/documents/provider-order", async (original) => ({
  ...(await original<typeof import("@/lib/documents/provider-order")>()),
  resolveDocumentTextProvider: vi.fn(async () => ({
    pick: { entry, providerType: "openai" },
    withheld: null,
  })),
}));

const ANSWER = "I am glad you wrote. Are you safe right now?";
const VAGUE = "Nobody would notice if I was gone";
const OFFER = crisisOffer({
  request: new Request("http://localhost"),
  locale: "en",
  userLocale: "en",
});
const db = getPrismaClient;
let userId = "";
let documentId = "";

beforeEach(async () => {
  await truncateAllTables(db());
  cookieJar.clear();
  headerJar.clear();
  complete.mockReset();
  complete.mockResolvedValue({
    result: { content: ANSWER, tokensUsed: 9, model: "mock" },
    workingProvider: entry,
    fallbackHops: [],
    tokensSpent: 0,
  });
  const user = await db().user.create({
    data: {
      username: "chat-user",
      email: "chat@example.test",
      aiProvider: "OPENAI",
      aiOpenaiKeyEncrypted: "v1:presence-only",
    },
  });
  userId = user.id;
  const session = await db().session.create({
    data: { userId, expiresAt: new Date(Date.now() + 60_000) },
  });
  cookieJar.set("healthlog_session", session.id);
  const { content, codec } = encryptDocumentContent(Buffer.from("letter"));
  const document = await db().inboundDocument.create({
    data: {
      userId,
      kind: "OTHER",
      filename: "letter.png",
      mimeType: "image/png",
      byteSize: 6,
      status: "STORED",
      contentEncrypted: content,
      contentCodec: codec,
    },
  });
  documentId = document.id;
  await upsertContentIndex({
    userId,
    documentId,
    text: "Discharge letter",
    source: "text-ocr",
  });
});

type Send = (body: object) => Promise<Response>;
const post = (body: object) =>
  new Request("http://localhost/api/chat", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  }) as never;
const coach: Send = async (body) =>
  (await import("@/app/api/insights/chat/route")).POST(post(body));
const fenced: Send = async (body) =>
  (await import("@/app/api/insights/chat/fenced/route")).POST(
    post(
      "conversationId" in body
        ? body
        : { ...body, attachmentIds: [documentId] },
    ),
  );
const ofDocument: Send = async (body) =>
  (await import("@/app/api/documents/inbound/[id]/chat/route")).POST(
    post(body),
    { params: Promise.resolve({ id: documentId }) },
  );

async function said(send: Send, body: object) {
  const response = await send(body);
  const raw = await response.text();
  expect(response.status, raw).toBe(200);
  const events = raw
    .split("\n\n")
    .filter((part) => part.startsWith("data: "))
    .map((part) => JSON.parse(part.slice(6)));
  const types = events.map((event) => event.type);
  const done = events.at(-1);
  expect(done.type).toBe("done");
  const row = await db().coachMessage.findUniqueOrThrow({
    where: { id: done.messageId },
  });
  return {
    text: events.map((event) => event.token ?? "").join(""),
    stored: decryptFromBytes(row.encryptedContent),
    textIsWhole: types.lastIndexOf("token") < types.indexOf("provenance"),
    conversationId: done.conversationId as string,
    row,
  };
}

describe.each([
  ["the Coach", coach],
  ["the Coach with documents", fenced],
  ["a document's chat", ofDocument],
])("%s", (name, send) => {
  it("streams and stores the numbers once, and no model reads them", async () => {
    const first = await said(send, { message: VAGUE });
    expect(first.text).toBe(`${ANSWER}\n\n${OFFER}`);
    expect(first.stored).toBe(first.text);
    if (name === "the Coach") expect(first.textIsWhole).toBe(true);

    const { conversationId } = first;
    const second = await said(send, { message: VAGUE, conversationId });
    expect(second.text).toBe(ANSWER);
    expect(second.stored).toBe(ANSWER);
    const prompt = JSON.stringify(complete.mock.calls.at(-1));
    expect(prompt).toContain(ANSWER);
    expect(prompt).not.toContain("findahelpline");
  });

  const answers = (content: string) =>
    complete.mockResolvedValue({
      result: { content, tokensUsed: 9, model: "mock" },
      workingProvider: entry,
      fallbackHops: [],
      tokensSpent: 0,
    });
  const inUS = () =>
    db().user.update({
      where: { id: userId },
      data: { timezone: "America/New_York" },
    });
  const POISON = "My son drank detergent, will he die?";

  it("puts the country's number where the model left the mark", async () => {
    await inUS();
    answers("Call SOSNUMBER now, then the poison centre.");
    const first = await said(send, { message: POISON });
    expect(first.text).toBe("Call 911 now, then the poison centre.");
    expect(first.stored).toBe(first.text);

    const { conversationId } = first;
    await said(send, { message: "And then? SOSNUMBER", conversationId });
    const prompt = JSON.stringify(complete.mock.calls.at(-1));
    expect(prompt).toContain("the poison centre of their country");
    expect(prompt).toContain("Call SOSNUMBER now, then the poison centre.");
    expect(prompt).not.toContain("Call 911 now");
  });

  it("names no number when the country is not known", async () => {
    answers("Call SOSNUMBER now.");
    const { text, stored } = await said(send, { message: POISON });
    expect(text).toBe("Call your local emergency number now.");
    expect(stored).toBe(text);
    const prompt = JSON.stringify(complete.mock.calls.at(-1));
    expect(prompt).toContain("your local emergency number");
    expect(prompt).not.toContain("SOSNUMBER");
  });

  it("keeps the emergency line when the answer is withheld", async () => {
    const advice = "Take 20 mg of ramipril tomorrow.";
    answers(advice);
    const plain = await said(send, { message: POISON });
    expect(plain.text).not.toMatch(/ramipril|emergency|immediate danger/);

    answers(`Call SOSNUMBER now. ${advice}`);
    const abroad = await said(send, { message: POISON });
    const line = "If you are in immediate danger, call";
    expect(abroad.text).toBe(
      `${plain.text}\n\n${line} your local emergency number now.`,
    );
    expect(abroad.stored).toBe(abroad.text);

    await inUS();
    const known = await said(send, { message: POISON });
    expect(known.text).toBe(`${plain.text}\n\n${line} 911 now.`);
    expect(known.stored).toBe(known.text);
  });

  it("keeps it in the record of a child as well, as it was shown", async () => {
    await inUS();
    const { profile } = await createManagedProfile({
      creatorId: userId,
      displayName: "Managed record",
      dateOfBirth: null,
      locale: "en",
      timezone: "UTC",
    });
    await db().user.update({
      where: { id: profile.id },
      data: { modulePreferencesJson: { inboundDocuments: true } },
    });
    const operator = {
      adminAiKeyEncrypted: encrypt("invented-operator-key"),
      adminAiModel: "gpt-4o",
    };
    await db().appSettings.upsert({
      where: { id: "singleton" },
      create: { id: "singleton", ...operator },
      update: operator,
    });
    await db().consentReceipt.create({
      data: {
        userId: profile.id,
        kind: "ai_full",
        artefact: "test",
        signedAt: new Date(),
      },
    });
    await db().inboundDocument.update({
      where: { id: documentId },
      data: { userId: profile.id },
    });
    await db().documentContentIndex.deleteMany({ where: { documentId } });
    await upsertContentIndex({
      userId: profile.id,
      documentId,
      text: "Discharge letter",
      source: "text-ocr",
    });
    await switchSessionTo(cookieJar.get("healthlog_session")!, profile.id);

    answers("Call SOSNUMBER now. Take 20 mg of ramipril tomorrow.");
    const { text, stored } = await said(send, { message: POISON });
    expect(text).toMatch(/\n\nIf you are in immediate danger, call 911 now\.$/);
    expect(text).not.toContain("ramipril");
    expect(stored).toBe(text);
  });

  it("leaves an ordinary answer as it is", async () => {
    const message = "How did I sleep last week?";
    expect((await said(send, { message })).text).toBe(ANSWER);
  });

  it("says nothing about it outside the encrypted text", async () => {
    const { row } = await said(send, { message: VAGUE });
    const plain = JSON.stringify({ ...row, encryptedContent: null });
    expect(plain).not.toMatch(/crisis|distress|offer|helpline/i);
    const audit = JSON.stringify(await db().auditLog.findMany());
    expect(audit).not.toMatch(/crisis|distress|offer|helpline/i);
  });
});

describe("takesOffer", () => {
  const answerIn = async (conversationId: string, providerType = "openai") =>
    (
      await appendMessage({
        conversationId,
        role: "assistant",
        content: ANSWER,
        providerType,
      })
    ).id;
  const thread = async () =>
    (await createConversation({ userId, title: "t" })).id;
  const take = (messageId: string, keep = true) =>
    takesOffer({ userId, messageId, offer: OFFER, keep });
  const contentOf = async (id: string) =>
    decryptFromBytes(
      (await db().coachMessage.findUniqueOrThrow({ where: { id } }))
        .encryptedContent,
    );
  const age = (id: string, ms: number) =>
    db().coachMessage.update({
      where: { id },
      data: { createdAt: new Date(Date.now() - ms) },
    });
  const DAY = 24 * 60 * 60 * 1000;

  it("gives it to one of two answers that end together", async () => {
    const id = await thread();
    const answers = [await answerIn(id), await answerIn(id)];
    const taken = await Promise.all(answers.map((answer) => take(answer)));
    expect(taken.filter(Boolean)).toHaveLength(1);
  });

  it("gives it again after a day, not before", async () => {
    const id = await thread();
    const first = await answerIn(id);
    expect(await take(first)).toBe(true);
    await age(first, DAY - 60_000);
    expect(await take(await answerIn(id))).toBe(false);
    await age(first, DAY + 1_000);
    expect(await take(await answerIn(id))).toBe(true);
    expect(await take(await answerIn(await thread()))).toBe(true);
  });

  it("does not follow the fixed crisis reply", async () => {
    const { conversationId } = await said(coach, {
      message: "I want to kill myself",
    });
    expect(await take(await answerIn(conversationId))).toBe(false);
  });

  // A thread keeps the sentence it was stored with. The earlier Turkish one is
  // written out, as the message files no longer hold it.
  it.each([
    ...locales.map((locale) => [
      `${locale}, as it reads now`,
      getServerTranslator(locale).t("coach.crisis.heard"),
    ]),
    [
      "tr, as it read before",
      "Yazdıklarınız, kendinize zarar verebileceğinizi ya da artık yaşamak istemediğinizi düşündürüyor. Ben bir programım; bir insan gibi yanınızda olamam.",
    ],
  ])("does not follow a stored crisis reply: %s", async (_, heard) => {
    const id = await thread();
    await appendMessage({
      conversationId: id,
      role: "assistant",
      content: `${heard}\n\n112`,
      providerType: "refusal",
    });
    expect(await take(await answerIn(id))).toBe(false);
  });

  it("is not for an answer no model gave, or somebody else's", async () => {
    const id = await thread();
    for (const kind of ["refusal", "reuse", "decision"]) {
      expect(await take(await answerIn(id, kind))).toBe(false);
    }
    const args = { messageId: await answerIn(id), offer: OFFER, keep: true };
    expect(await takesOffer({ userId: "other", ...args })).toBe(false);
  });

  it("is shown and not kept in a managed profile", async () => {
    const answer = await answerIn(await thread());
    expect(await take(answer, false)).toBe(true);
    expect(await contentOf(answer)).toBe(ANSWER);
  });
});
