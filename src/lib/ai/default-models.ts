/**
 * The models a client sends when nothing is saved, and the wire the operator's
 * key speaks. Every place that builds a client and every place that reasons
 * about one (image input, the admin settings display) reads them here, so a
 * capability can never be decided on a model the request would not use.
 *
 * Client-safe: no server import.
 */
import { isAnthropicBaseUrl } from "./anthropic-host";

/** The OpenAI model a client sends with no model saved. */
export const DEFAULT_OPENAI_MODEL = "gpt-4o";

/** The Anthropic model a client sends with no model saved. */
export const DEFAULT_ANTHROPIC_MODEL = "claude-sonnet-4-6";

/** The base URL the operator's key addresses with none saved. */
export const DEFAULT_ADMIN_BASE_URL = "https://api.openai.com/v1";

/** The model a self-hosted client sends with none saved. */
export const DEFAULT_LOCAL_MODEL = "local-model";

export interface AdminProviderSpec {
  /** `anthropic` when the base URL addresses Anthropic, else the OpenAI wire. */
  wire: "anthropic" | "openai";
  model: string;
  baseUrl: string;
}

/**
 * What the operator's key resolves to: the base URL picks the wire, and the
 * saved model, or that wire's default, is what every request sends.
 */
export function adminProviderSpec(
  settings: {
    adminAiModel?: string | null;
    adminAiBaseUrl?: string | null;
  } | null,
): AdminProviderSpec {
  const baseUrl = settings?.adminAiBaseUrl ?? DEFAULT_ADMIN_BASE_URL;
  const wire = isAnthropicBaseUrl(baseUrl) ? "anthropic" : "openai";
  const model =
    settings?.adminAiModel ??
    (wire === "anthropic" ? DEFAULT_ANTHROPIC_MODEL : DEFAULT_OPENAI_MODEL);
  return { wire, model, baseUrl };
}
