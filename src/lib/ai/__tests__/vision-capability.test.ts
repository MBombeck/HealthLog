import { describe, it, expect } from "vitest";

import {
  chainEntryVisionConfig,
  operatorKeyVisionType,
  providerReadsImages,
  providerReadsPdf,
  supportsVisionForConfig,
} from "../vision-capability";
import { AnthropicClient } from "../anthropic-client";
import { OpenAIClient } from "../openai-client";

const GPT6_SLUGS = [
  "gpt-6-sol",
  "gpt-6-luna",
  "gpt-6-astra",
  "gpt-6.1-sol",
  "gpt-6",
] as const;

describe("supportsVisionForConfig", () => {
  it("accepts the Claude 3 / 3.5 / 3.7 / 4 families for anthropic", () => {
    for (const model of [
      "claude-3-opus-20240229",
      "claude-3-sonnet-20240229",
      "claude-3-haiku-20240307",
      "claude-3-5-sonnet-latest",
      "claude-3-7-sonnet",
      "claude-sonnet-4-6",
      "claude-opus-4-1",
      "claude-haiku-4",
    ]) {
      expect(supportsVisionForConfig("anthropic", model)).toBe(true);
    }
  });

  it("accepts current Claude 5-generation and Fable pins for anthropic", () => {
    for (const model of [
      "claude-sonnet-5",
      "claude-opus-5",
      "claude-haiku-4-5",
      "claude-fable-5",
      "claude-fable-5-1",
      "claude-mythos-5",
      "anthropic/claude-sonnet-4.5",
      "claude-opus-4-8",
    ]) {
      expect(supportsVisionForConfig("anthropic", model)).toBe(true);
    }
  });

  it("rejects legacy / text-only anthropic models", () => {
    expect(supportsVisionForConfig("anthropic", "claude-2.1")).toBe(false);
    expect(supportsVisionForConfig("anthropic", "claude-instant-1")).toBe(
      false,
    );
    expect(supportsVisionForConfig("anthropic", null)).toBe(false);
  });

  it("accepts gpt-4o/4.1/turbo/o-series for openai + admin variants", () => {
    for (const providerType of [
      "openai",
      "admin-openai",
      "admin-key",
    ] as const) {
      expect(supportsVisionForConfig(providerType, "gpt-4o")).toBe(true);
      expect(supportsVisionForConfig(providerType, "gpt-4o-mini")).toBe(true);
      expect(supportsVisionForConfig(providerType, "gpt-5.6-terra")).toBe(true);
      expect(supportsVisionForConfig(providerType, "gpt-4.1")).toBe(true);
      expect(supportsVisionForConfig(providerType, "gpt-4-turbo")).toBe(true);
      // Full o-series reasoning models read images.
      expect(supportsVisionForConfig(providerType, "o1")).toBe(true);
      expect(supportsVisionForConfig(providerType, "o3")).toBe(true);
      expect(supportsVisionForConfig(providerType, "o4")).toBe(true);
    }
  });

  it("accepts the gpt-6 line for openai + admin variants", () => {
    // Every gpt-6 slug in the upstream catalog lists `input_modalities:
    // ["text", "image"]` (codex-rs/models-manager/models.json).
    for (const providerType of [
      "openai",
      "admin-openai",
      "admin-key",
    ] as const) {
      for (const model of GPT6_SLUGS) {
        expect(supportsVisionForConfig(providerType, model), model).toBe(true);
      }
    }
  });

  it("rejects non-vision openai models", () => {
    expect(supportsVisionForConfig("openai", "gpt-3.5-turbo")).toBe(false);
    expect(supportsVisionForConfig("openai", "gpt-4")).toBe(false);
    expect(supportsVisionForConfig("openai", null)).toBe(false);
  });

  it("rejects text-only o-series variants (-mini / -preview) for openai", () => {
    // o1-mini / o1-preview / o3-mini accept the `o*` prefix but have no image
    // input — claiming vision here 400s the user at the image block.
    for (const providerType of [
      "openai",
      "admin-openai",
      "admin-key",
    ] as const) {
      expect(supportsVisionForConfig(providerType, "o1-mini")).toBe(false);
      expect(supportsVisionForConfig(providerType, "o1-preview")).toBe(false);
      expect(supportsVisionForConfig(providerType, "o3-mini")).toBe(false);
    }
  });

  it("accepts o4-mini, which reads images, for openai", () => {
    for (const providerType of [
      "openai",
      "admin-openai",
      "admin-key",
    ] as const) {
      expect(supportsVisionForConfig(providerType, "o4-mini")).toBe(true);
      expect(supportsVisionForConfig(providerType, "o4-mini-2025-04-16")).toBe(
        true,
      );
    }
  });

  it("trusts local (operator opted in) regardless of model string", () => {
    expect(supportsVisionForConfig("local", "llava")).toBe(true);
    expect(supportsVisionForConfig("local", null)).toBe(true);
  });

  it("reports vision for codex on multimodal slugs, including -codex", () => {
    for (const model of [
      "gpt-5.5",
      "gpt-5.4",
      "gpt-5.4-mini",
      "gpt-4o",
      "gpt-4.1",
      "o1",
      // The GPT-5.x `-codex` specialists are vision-capable: the wire reads
      // an `input_image` block on these slugs (docs/codex-protocol-spec.md +
      // OpenAI's current model lineup). The old "-codex is text-only"
      // exclusion was stale.
      "gpt-5-codex",
      "gpt-5.3-codex",
      "gpt-5.1-codex-mini",
    ]) {
      expect(supportsVisionForConfig("codex", model)).toBe(true);
    }
    // Non-multimodal / unknown slugs and a missing slug → false.
    expect(supportsVisionForConfig("codex", "gpt-4")).toBe(false);
    expect(supportsVisionForConfig("codex", "gpt-3.5-turbo")).toBe(false);
    expect(supportsVisionForConfig("codex", null)).toBe(false);
    // Text-only o-series variants are excluded for codex too.
    expect(supportsVisionForConfig("codex", "o1-mini")).toBe(false);
    expect(supportsVisionForConfig("codex", "o3-mini")).toBe(false);
    expect(supportsVisionForConfig("codex", "o1-preview")).toBe(false);
    // Full o-series stays vision-capable.
    expect(supportsVisionForConfig("codex", "o3")).toBe(true);
  });

  it("reports vision for codex and admin-codex on the gpt-6 line", () => {
    for (const providerType of ["codex", "admin-codex"] as const) {
      for (const model of GPT6_SLUGS) {
        expect(supportsVisionForConfig(providerType, model), model).toBe(true);
      }
    }
  });

  it("mirrors codex vision capability for the shared central codex (admin-codex)", () => {
    // The operator-shared central Codex runs the same wire on the same resolved
    // slug, so its vision gate is identical to `codex`.
    expect(supportsVisionForConfig("admin-codex", "gpt-5.5")).toBe(true);
    expect(supportsVisionForConfig("admin-codex", "gpt-5.3-codex")).toBe(true);
    expect(supportsVisionForConfig("admin-codex", "gpt-4")).toBe(false);
    expect(supportsVisionForConfig("admin-codex", "o3-mini")).toBe(false);
    expect(supportsVisionForConfig("admin-codex", null)).toBe(false);
  });

  it("never reports vision for none", () => {
    expect(supportsVisionForConfig("none", "gpt-4o")).toBe(false);
  });
});

describe("providerReadsPdf", () => {
  it("only the Anthropic wire takes a native PDF", () => {
    expect(providerReadsPdf({ type: "anthropic" })).toBe(true);
    expect(providerReadsPdf({ type: "admin-key" })).toBe(false);
    expect(providerReadsPdf({ type: "local" })).toBe(false);
    expect(providerReadsPdf({ type: "codex" })).toBe(false);
  });
});

describe("providerReadsImages", () => {
  it("decides on the model a built OpenAI client sends", () => {
    const client = (model: string) =>
      new OpenAIClient({
        apiKey: "k",
        model,
        baseUrl: "https://api.openai.com/v1",
      });
    expect(providerReadsImages(client("gpt-4o"))).toBe(true);
    expect(providerReadsImages(client("gpt-3.5-turbo"))).toBe(false);
    expect(providerReadsImages(client("o3-mini"))).toBe(false);
  });

  it("trusts the operator's key on a host other than OpenAI's", () => {
    const gemini = new OpenAIClient({
      apiKey: "k",
      model: "gemini-4-hydrogen",
      baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    });
    expect(providerReadsImages(gemini)).toBe(true);
  });

  it("decides on the model a built Anthropic client sends", () => {
    const client = (model: string) =>
      new AnthropicClient({ apiKey: "k", model });
    expect(providerReadsImages(client("claude-sonnet-4-6"))).toBe(true);
    expect(providerReadsImages(client("claude-2.1"))).toBe(false);
  });

  it("never reports vision for a client without a model or wire", () => {
    expect(providerReadsImages({ type: "none" })).toBe(false);
    expect(providerReadsImages({ type: "admin-key" })).toBe(false);
  });
});

describe("chainEntryVisionConfig", () => {
  const saved = {
    user: null,
    local: null,
    admin: null,
    adminBaseUrl: null,
  };

  it("reads the operator's key with no saved model as its default model", () => {
    const config = chainEntryVisionConfig("admin-openai", saved);
    expect(config).toEqual({ type: "admin-openai", model: "gpt-4o" });
    expect(supportsVisionForConfig(config.type, config.model)).toBe(true);
  });

  it("reads the operator's key on an Anthropic base URL as the Anthropic wire", () => {
    const config = chainEntryVisionConfig("admin-openai", {
      ...saved,
      admin: "claude-opus-4-1",
      adminBaseUrl: "https://api.anthropic.com/v1",
    });
    expect(config).toEqual({ type: "anthropic", model: "claude-opus-4-1" });
    expect(supportsVisionForConfig(config.type, config.model)).toBe(true);
  });

  it("falls back to each personal client's default model", () => {
    expect(chainEntryVisionConfig("openai", saved).model).toBe("gpt-4o");
    expect(chainEntryVisionConfig("anthropic", saved).model).toBe(
      "claude-sonnet-4-6",
    );
  });

  it("keeps a saved non-vision model unreadable", () => {
    const config = chainEntryVisionConfig("admin-openai", {
      ...saved,
      admin: "gpt-3.5-turbo",
    });
    expect(supportsVisionForConfig(config.type, config.model)).toBe(false);
  });
});

describe("operatorKeyVisionType", () => {
  it("keeps the strict allowlist on OpenAI's own host or with none saved", () => {
    expect(operatorKeyVisionType("https://api.openai.com/v1")).toBe(
      "admin-openai",
    );
    expect(operatorKeyVisionType(null)).toBe("admin-openai");
    expect(operatorKeyVisionType("not a url")).toBe("admin-openai");
  });

  it("follows the Anthropic rule on an Anthropic base URL", () => {
    expect(operatorKeyVisionType("https://api.anthropic.com/v1")).toBe(
      "anthropic",
    );
  });

  it("trusts any other host by default", () => {
    expect(
      operatorKeyVisionType(
        "https://generativelanguage.googleapis.com/v1beta/openai",
      ),
    ).toBe("openai-compatible");
    expect(operatorKeyVisionType("https://openrouter.ai/api/v1")).toBe(
      "openai-compatible",
    );
  });
});

describe("chainEntryVisionConfig on the operator's key", () => {
  const saved = { user: null, local: null, admin: null, adminBaseUrl: null };

  it("reads a Gemini model behind Gemini's OpenAI endpoint", () => {
    const config = chainEntryVisionConfig("admin-openai", {
      ...saved,
      admin: "gemini-4-hydrogen",
      adminBaseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    });
    expect(config).toEqual({
      type: "openai-compatible",
      model: "gemini-4-hydrogen",
    });
    expect(supportsVisionForConfig(config.type, config.model)).toBe(true);
  });

  it("refuses a text-only OpenAI model on OpenAI's host", () => {
    const config = chainEntryVisionConfig("admin-openai", {
      ...saved,
      admin: "o3-mini",
      adminBaseUrl: "https://api.openai.com/v1",
    });
    expect(supportsVisionForConfig(config.type, config.model)).toBe(false);
  });

  it("keeps the Anthropic family rule on an Anthropic base URL", () => {
    const config = chainEntryVisionConfig("admin-openai", {
      ...saved,
      admin: "claude-2.1",
      adminBaseUrl: "https://api.anthropic.com/v1",
    });
    expect(config.type).toBe("anthropic");
    expect(supportsVisionForConfig(config.type, config.model)).toBe(false);
  });
});
