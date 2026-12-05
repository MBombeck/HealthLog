/**
 * v1.18.9 — vision-capability resolution for the Lab-OCR ingestion path.
 *
 * The provider abstraction is text-only by default; only some providers +
 * models can read an uploaded photo / PDF. This module is the single source of
 * truth for "can the user's configured provider read images?", so the upload
 * route and the capability probe endpoint agree.
 *
 * Capability is a function of (providerType, model), evaluated against the
 * documented vision allowlists below. It is PURE and presence-only — it never
 * decrypts a key, constructs a client, or probes liveness. A `true` here can
 * still resolve to a dead provider at call time (revoked key, unreachable
 * local host); the route surfaces that as an extract failure.
 */
import type { AIProvider } from "./types";
import { isAnthropicBaseUrl } from "./anthropic-host";
import {
  adminProviderSpec,
  DEFAULT_ADMIN_BASE_URL,
  DEFAULT_ANTHROPIC_MODEL,
  DEFAULT_OPENAI_MODEL,
} from "./default-models";
import { openAIModelFamily } from "./openai-model-family";

/**
 * Anthropic vision models. The Messages API `image` + `document` blocks are
 * accepted by the whole Claude 3 family (3 / 3.5 / 3.7) and by every family
 * from Claude 4 upward, Fable included. An older `claude-2*` /
 * `claude-instant*` pin is text-only.
 *
 * The bare `claude-3-opus` / `claude-3-sonnet` / `claude-3-haiku` prefixes are
 * listed explicitly: a self-hoster pinned to e.g. `claude-3-opus-20240229`
 * reads images, but the `claude-3-5` prefix does not match it. From Claude 4
 * on the slug is `claude-<tier>-<major>[-<minor>]`, so a rule on the major
 * version covers `claude-sonnet-4-6`, `claude-opus-5`, `claude-haiku-4-5` and
 * whatever ships next without this list growing per release.
 */
function anthropicSupportsVision(model: string): boolean {
  const m = model.toLowerCase();
  if (
    m.startsWith("claude-3-opus") ||
    m.startsWith("claude-3-sonnet") ||
    m.startsWith("claude-3-haiku") ||
    m.startsWith("claude-3-5") ||
    m.startsWith("claude-3.5") ||
    m.startsWith("claude-3-7") ||
    m.startsWith("claude-3.7")
  ) {
    return true;
  }
  if (m.startsWith("claude-fable-")) return true;
  const tiered = m.match(/^claude-(?:sonnet|opus|haiku)-(\d+)/);
  return tiered !== null && Number(tiered[1]) >= 4;
}

/**
 * OpenAI and Codex vision models. Both read the same model families, so both
 * ask `openAIModelFamily`, which owns the list: every GPT from 5 on (the
 * gpt-6 line and the `-codex` specialists included), gpt-4o, gpt-4.1,
 * gpt-4-turbo, the full o1 / o3 / o4 and o4-mini. o1-mini, o1-preview and
 * o3-mini are text-only and must stay excluded, or a user pinned to one is
 * told OCR works and the provider 400s at the image block; so are gpt-4 and
 * gpt-3.5.
 *
 * For Codex (ChatGPT OAuth), image input rides the `codex/responses`
 * endpoint (docs/codex-protocol-spec.md §2b) with no API key. The slug tested
 * is the codex client's resolved working slug (cached or chain head), so a
 * slug rotation onto a model this reading does not know degrades to false
 * rather than 400-ing the user at the image block.
 */
function openAIFamilySupportsVision(model: string): boolean {
  return openAIModelFamily(model)?.vision ?? false;
}

/**
 * Logical provider tags the OCR path reasons about. Mirrors the
 * `ProviderChainType` vocabulary plus the legacy `admin-key` tag the
 * operator-key client carries.
 */
export type VisionProviderType =
  | "anthropic"
  | "openai"
  | "admin-openai"
  | "admin-key"
  | "local"
  | "openai-compatible"
  | "codex"
  | "admin-codex"
  | "none";

/**
 * Whether a base URL is OpenAI's own API, the one host where an OpenAI model
 * name means what `openAIModelFamily` says it means. An unparseable value
 * answers true and keeps the strict allowlist.
 */
function isOpenAIHost(baseUrl: string): boolean {
  try {
    return new URL(baseUrl).hostname.toLowerCase() === "api.openai.com";
  } catch {
    return true;
  }
}

/**
 * The vision rule a client on the operator's key (or any OpenAI-wire client
 * built with a base URL) answers to, decided on its base URL alone:
 *
 *  - an Anthropic base URL → the Anthropic family rule;
 *  - OpenAI's own host, or no base URL saved → the strict OpenAI allowlist;
 *  - any other host (Gemini's OpenAI-compatible endpoint, Mistral, Groq,
 *    OpenRouter, an Azure deployment) → `openai-compatible`, trusted by
 *    default, because the model name there is the host's own vocabulary and
 *    the OpenAI allowlist would reject capable models on the strength of a
 *    name it has never seen. A model that cannot read images then fails at
 *    extract time with a clear error, as for every other gateway.
 *
 * Every place that decides image input for the operator's key reads this one
 * function: the built client (`providerReadsImages`) and the chain presence
 * probe (`chainEntryVisionConfig`).
 */
export function operatorKeyVisionType(
  baseUrl: string | null | undefined,
): "anthropic" | "admin-openai" | "openai-compatible" {
  const url = baseUrl ?? DEFAULT_ADMIN_BASE_URL;
  if (isAnthropicBaseUrl(url)) return "anthropic";
  return isOpenAIHost(url) ? "admin-openai" : "openai-compatible";
}

/**
 * Pure capability check over a (providerType, model) pair.
 *
 *  - anthropic            → vision when the model is a 3.5+/4 family pin.
 *  - openai / admin-*     → vision when the model is a gpt-5+/4o/4.1/turbo/o*
 *                           pin (the gpt-6 line included). The operator's key
 *                           only takes this arm on OpenAI's own host; see
 *                           `operatorKeyVisionType`.
 *  - local                → trust-by-default true: the operator opted in by
 *                           configuring a self-hosted model and we cannot sniff
 *                           its capabilities; a non-vision local model surfaces
 *                           a clear extract failure rather than a silent gate.
 *  - openai-compatible    → same trust-by-default: a gateway routes whatever
 *                           model name its operator aliased, so the OpenAI
 *                           allowlist would reject perfectly capable models
 *                           (and accept incapable ones) on the strength of a
 *                           string the gateway owner picked.
 *  - codex                → vision when the resolved codex slug is a
 *                           multimodal model (GPT-5.x, gpt-6, gpt-4o-class). Image
 *                           input rides the ChatGPT plan — no API key. A
 *                           non-multimodal slug (or unknown) → false.
 *  - none                 → false (nothing configured).
 */
export function supportsVisionForConfig(
  providerType: VisionProviderType,
  model: string | null,
): boolean {
  switch (providerType) {
    case "anthropic":
      return model ? anthropicSupportsVision(model) : false;
    case "openai":
    case "admin-openai":
    case "admin-key":
      return model ? openAIFamilySupportsVision(model) : false;
    case "local":
    case "openai-compatible":
      return true;
    case "codex":
    // The operator-shared central Codex runs the same `codex/responses` wire on
    // a resolved Codex slug, so its vision capability is identical to `codex`.
    case "admin-codex":
      return model ? openAIFamilySupportsVision(model) : false;
    case "none":
    default:
      return false;
  }
}

/**
 * Whether a built client reads images, decided on what it sends: its wire
 * (`type`) and its model. A chain entry's tag names a slot, not a wire (the
 * operator's `admin-openai` slot builds an Anthropic client for an Anthropic
 * base URL), and a saved model column may be empty while the client sends
 * its default. Reading the client keeps the capability, the display and the
 * request on one answer. Codex picks its slug per request and is asked
 * through its sign-in instead (`chainEntryReadsImages`).
 */
export function providerReadsImages(
  provider: Pick<AIProvider, "type" | "model" | "baseUrl">,
): boolean {
  switch (provider.type) {
    case "anthropic":
      return supportsVisionForConfig("anthropic", provider.model ?? null);
    case "admin-key":
      // The operator's key and a personal OpenAI key build this client; its
      // base URL decides which rule its model name answers to.
      return supportsVisionForConfig(
        operatorKeyVisionType(provider.baseUrl),
        provider.model ?? null,
      );
    case "local":
    case "openai-compatible":
      return supportsVisionForConfig(provider.type, provider.model ?? null);
    default:
      return false;
  }
}

/**
 * Whether a built client takes a PDF natively. Only the Anthropic wire
 * accepts a `document` block over the Messages API, the operator's slot
 * included when its base URL is Anthropic; every other vision client reads a
 * PDF as rasterised page images.
 */
export function providerReadsPdf(provider: Pick<AIProvider, "type">): boolean {
  return provider.type === "anthropic";
}

/**
 * The (wire, model) pair a chain entry's client is built with, from the saved
 * columns and without building it: the presence probe reads no credential.
 * Mirrors `resolveProviderForType` and `resolveAdminProvider` through the
 * shared defaults in `default-models.ts`.
 */
export function chainEntryVisionConfig(
  providerType: string,
  saved: {
    user: string | null;
    local: string | null;
    admin: string | null;
    adminBaseUrl: string | null;
  },
): { type: VisionProviderType; model: string | null } {
  switch (providerType) {
    case "openai":
      return { type: "openai", model: saved.user ?? DEFAULT_OPENAI_MODEL };
    case "anthropic":
      return {
        type: "anthropic",
        model: saved.user ?? DEFAULT_ANTHROPIC_MODEL,
      };
    case "admin-openai": {
      const spec = adminProviderSpec({
        adminAiModel: saved.admin,
        adminAiBaseUrl: saved.adminBaseUrl,
      });
      return {
        type: operatorKeyVisionType(spec.baseUrl),
        model: spec.model,
      };
    }
    case "local":
      return { type: "local", model: saved.local };
    default:
      return {
        type: providerType as VisionProviderType,
        model: saved.user,
      };
  }
}
