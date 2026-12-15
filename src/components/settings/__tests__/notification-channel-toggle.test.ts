import { QueryClient } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/api/api-fetch", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/api-fetch")>()),
  apiFetchRaw: vi.fn(),
}));

import { ApiError, apiFetchRaw } from "@/lib/api/api-fetch";
import en from "@/../messages/en.json";
import { getServerTranslator } from "@/lib/i18n/server-translator";
import {
  channelSaveError,
  optimisticallySetChannelEnabled,
  persistChannelEnabled,
  rollbackChannelEnabled,
} from "../notification-channel-toggle";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("notification channel enable-only mutation", () => {
  it.each([
    "/api/settings/webhook",
    "/api/settings/ntfy",
    "/api/settings/email",
    "/api/settings/telegram",
  ])("sends only enabled to %s", async (endpoint) => {
    vi.mocked(apiFetchRaw).mockResolvedValue(
      new Response(JSON.stringify({ data: { saved: true } }), { status: 200 }),
    );

    await persistChannelEnabled(endpoint, true);

    expect(apiFetchRaw).toHaveBeenCalledWith(endpoint, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ enabled: true }),
    });
    expect(
      JSON.parse(vi.mocked(apiFetchRaw).mock.calls[0]![1]!.body as string),
    ).toEqual({ enabled: true });
  });

  it("changes only cached enabled state and leaves configuration fields intact", () => {
    const client = new QueryClient();
    const key = ["settings", "webhook"] as const;
    const settings = {
      enabled: false,
      url: "https://saved.example/hook",
      topic: "saved-topic",
      recipient: "saved@example.com",
      hasHeaderValue: true,
    };
    client.setQueryData(key, settings);

    const previous = optimisticallySetChannelEnabled(client, key, true);

    expect(previous).toEqual(settings);
    expect(client.getQueryData(key)).toEqual({ ...settings, enabled: true });
  });

  it("restores the exact previous cached settings after a failed toggle", () => {
    const client = new QueryClient();
    const key = ["settings", "telegram"] as const;
    const previousSettings = {
      enabled: false,
      hasBotToken: true,
      chatId: "123456",
    };
    client.setQueryData(key, previousSettings);

    const previous = optimisticallySetChannelEnabled(client, key, true);
    expect(client.getQueryData<{ enabled: boolean }>(key)?.enabled).toBe(true);

    rollbackChannelEnabled(client, key, previous);

    expect(client.getQueryData(key)).toEqual(previousSettings);
    expect(client.getQueryData<{ enabled: boolean }>(key)?.enabled).toBe(false);
  });

  it("surfaces the route error so the card mutation can roll back", async () => {
    vi.mocked(apiFetchRaw).mockResolvedValue(
      new Response(
        JSON.stringify({ error: "Stored configuration is missing" }),
        {
          status: 422,
        },
      ),
    );

    await expect(
      persistChannelEnabled("/api/settings/ntfy", true),
    ).rejects.toThrow("Stored configuration is missing");
  });
});

describe("the sentence a refused channel save leaves", () => {
  const { t } = getServerTranslator("en");

  it("names the private-origin policy like the test button does", () => {
    const refusal = new ApiError("Private network target", 422, {
      errorCode: "private_origin_not_approved",
    });
    expect(channelSaveError(refusal, t)).toBe(
      en.settings.testConnection.errors.private_origin_not_approved,
    );
  });

  it("reads any other refusal through the catalogue, never as the server's prose", () => {
    const refusal = new ApiError("Stored configuration is missing", 422, {
      errorCode: "http.invalid",
    });
    expect(channelSaveError(refusal, t)).toBe(en.apiErrors.http.invalid);
  });

  it.each([
    ["telegram.webhook.notHttps", en.apiErrors.telegram.webhook.notHttps],
    ["telegram.webhook.localhost", en.apiErrors.telegram.webhook.localhost],
    [
      "telegram.webhook.portNotAllowed",
      en.apiErrors.telegram.webhook.portNotAllowed,
    ],
    [
      "telegram.webhook.registrationFailed",
      en.apiErrors.telegram.webhook.registrationFailed,
    ],
    [
      "telegram.webhook.hostUnresolved",
      en.apiErrors.telegram.webhook.hostUnresolved,
    ],
    [
      "telegram.webhook.privateAddress",
      en.apiErrors.telegram.webhook.privateAddress,
    ],
    ["telegram.webhook.tls", en.apiErrors.telegram.webhook.tls],
    [
      "telegram.webhook.invalidToken",
      en.apiErrors.telegram.webhook.invalidToken,
    ],
    ["telegram.appUrl.missing", en.apiErrors.telegram.appUrl.missing],
    ["telegram.appUrl.invalid", en.apiErrors.telegram.appUrl.invalid],
    ["telegram.credentials.missing", en.apiErrors.telegram.credentials.missing],
    ["telegram.disabledByOperator", en.apiErrors.telegram.disabledByOperator],
  ])(
    "names the reason a Telegram enable was refused (%s)",
    async (errorCode, sentence) => {
      vi.mocked(apiFetchRaw).mockResolvedValue(
        new Response(
          JSON.stringify({
            data: null,
            error: "server prose",
            meta: { errorCode },
          }),
          { status: 422, headers: { "content-type": "application/json" } },
        ),
      );

      const refusal = await persistChannelEnabled(
        "/api/settings/telegram",
        true,
      ).catch((err: unknown) => err);

      expect(channelSaveError(refusal, t)).toBe(sentence);
      expect(sentence).not.toBe(en.apiErrors.http.invalid);
      expect(sentence).not.toBe(en.settings.savingError);
    },
  );

  it("says could not save when the request never reached the server", () => {
    expect(channelSaveError(new TypeError("Failed to fetch"), t)).toBe(
      en.settings.savingError,
    );
  });
});
