/**
 * Saving the OpenAI card leaves the Local provider's address alone. The
 * card's own "Base URL" wrote the Local provider's column: with Local saved
 * and another provider selected it rendered blank and sent `baseUrl: null`,
 * so adding an OpenAI key as a fallback disconnected a working Ollama.
 *
 * Mutation check, run: sending `baseUrl: null` again turns the case red.
 */
import { expect, it } from "vitest";

import { stubFetch } from "../../../../../tests/browser/fetch-stub";
import { renderWithApp } from "../../../../../tests/browser/render";
import { OpenAIProviderForm } from "../openai-provider-form";
import type { UserAIProvider } from "../shared";

const PATH = "/api/user/ai-provider";

const LOCAL: UserAIProvider = {
  provider: "LOCAL",
  model: "gemma3:27b",
  baseUrl: "http://ollama.lan:11434/v1",
  localModel: "gemma3:27b",
  hasAnthropicKey: false,
  anthropicKeyPreview: null,
  hasLocalKey: false,
  hasOpenaiKey: false,
  openaiKeyPreview: null,
  compatBaseUrl: null,
  compatModel: null,
  hasCompatKey: false,
  responseTimeoutSeconds: null,
};

it("sends the provider, its model and its key, and no address", async () => {
  const api = stubFetch().on("PATCH", PATH, { data: {} });
  const { screen } = await renderWithApp(
    <OpenAIProviderForm userProvider={LOCAL} />,
  );
  await screen.getByTestId("ai-openai-api-key").fill("test-key");
  await screen.getByRole("button", { name: "Save" }).click();
  await expect
    .poll(() => api.calls("PATCH", PATH).map((call) => call.body))
    .toEqual([{ provider: "OPENAI", model: null, openaiKey: "test-key" }]);
});
