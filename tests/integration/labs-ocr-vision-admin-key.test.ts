/**
 * The lab scan on the operator's key, against real Postgres and the real
 * chain resolution.
 *
 * Whether a record can scan is decided on the client the chain builds: its
 * wire and the model it sends. The operator's slot speaks the Anthropic wire
 * for an Anthropic base URL, and a personal key with no model saved sends its
 * client's default, so a check on the saved column alone told such an account
 * "no scan" while every other request used a model that reads images. The
 * presence probe (`/api/auth/me`) cannot build a client; it must reach the
 * same answer from the saved columns.
 */
import { beforeEach, describe, expect, it } from "vitest";

process.env.ENCRYPTION_KEY ??=
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

import { getPrismaClient, truncateAllTables } from "./setup";
import { encrypt } from "@/lib/crypto";
import { probeProviderChain } from "@/lib/ai/provider";
import { resolveVisionProvider } from "@/lib/labs/ocr-capability";

let counter = 0;

async function operator(
  values: { adminAiModel?: string; adminAiBaseUrl?: string } = {},
) {
  const data = {
    adminAiKeyEncrypted: encrypt("sk-operator-integration"),
    ...values,
  };
  await getPrismaClient().appSettings.upsert({
    where: { id: "singleton" },
    create: { id: "singleton", ...data },
    update: data,
  });
}

/** A record with no provider of its own unless given one. */
async function makeRecord(overrides: Record<string, unknown> = {}) {
  const n = counter++;
  return getPrismaClient().user.create({
    data: {
      username: `ocr-admin-${n}`,
      email: `ocr-admin-${n}@example.test`,
      role: "USER",
      timezone: "UTC",
      locale: "en",
      onboardingCompletedAt: new Date(),
      ...overrides,
    },
  });
}

async function scanFor(userId: string, slot = "admin-openai") {
  const [{ chain, pick }, presence] = await Promise.all([
    resolveVisionProvider(userId, "labsOcr"),
    probeProviderChain(userId),
  ]);
  expect(chain.map((entry) => entry.providerType)).toEqual([slot]);
  expect(presence.entries.map((entry) => entry.providerType)).toEqual([slot]);
  return {
    pick,
    model: chain[0].instance.model,
    presenceVision: presence.entries[0].vision,
  };
}

beforeEach(async () => {
  await truncateAllTables(getPrismaClient());
});

describe("lab scan on the operator's key", () => {
  it("scans on the model the operator never changed", async () => {
    await operator();
    const record = await makeRecord();
    const { pick, model, presenceVision } = await scanFor(record.id);
    expect(model).toBe("gpt-4o-mini");
    expect(pick?.providerType).toBe("admin-openai");
    expect(pick?.pdfSupported).toBe(false);
    expect(presenceVision).toBe(true);
  });

  it("scans on an Anthropic base URL with a model that reads images", async () => {
    await operator({
      adminAiModel: "claude-sonnet-4-6",
      adminAiBaseUrl: "https://api.anthropic.com/v1",
    });
    const record = await makeRecord();
    const { pick, model, presenceVision } = await scanFor(record.id);
    expect(model).toBe("claude-sonnet-4-6");
    expect(pick?.entry.instance.type).toBe("anthropic");
    // The Anthropic wire takes the PDF itself.
    expect(pick?.pdfSupported).toBe(true);
    expect(presenceVision).toBe(true);
  });

  it("offers no scan on a model that cannot read images", async () => {
    await operator({ adminAiModel: "gpt-3.5-turbo" });
    const record = await makeRecord();
    const { pick, presenceVision } = await scanFor(record.id);
    expect(pick).toBeNull();
    expect(presenceVision).toBe(false);
  });
});

describe("lab scan on a personal key with no model saved", () => {
  it("scans on the OpenAI client's default model", async () => {
    const record = await makeRecord({
      aiProvider: "OPENAI",
      aiModel: null,
      aiOpenaiKeyEncrypted: encrypt("sk-openai-integration"),
    });
    const { pick, model, presenceVision } = await scanFor(record.id, "openai");
    expect(model).toBe("gpt-4o");
    expect(pick?.providerType).toBe("openai");
    expect(presenceVision).toBe(true);
  });

  it("scans on the Anthropic client's default model", async () => {
    const record = await makeRecord({
      aiProvider: "ANTHROPIC",
      aiModel: null,
      aiAnthropicKeyEncrypted: encrypt("sk-ant-integration"),
    });
    const { pick, model, presenceVision } = await scanFor(
      record.id,
      "anthropic",
    );
    expect(model).toBe("claude-sonnet-4-6");
    expect(pick?.pdfSupported).toBe(true);
    expect(presenceVision).toBe(true);
  });
});
