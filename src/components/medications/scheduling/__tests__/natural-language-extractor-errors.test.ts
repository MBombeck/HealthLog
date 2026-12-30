/**
 * The medication text reader says why it could not read, from the refusal's
 * code. Before, a spent daily budget (429 `coach.budget.exceeded`) showed the
 * rate-limit sentence, and a switched-off reader or a missing consent showed
 * "check your connection".
 */
import { describe, expect, it } from "vitest";

import { classifyExtractFailure } from "../natural-language-extractor";

const envelope = (errorCode?: string, error = "refused") => ({
  data: null,
  error,
  ...(errorCode ? { meta: { errorCode } } : {}),
});

describe("classifyExtractFailure", () => {
  it("reads the code before the status", () => {
    expect(
      classifyExtractFailure(429, envelope("coach.budget.exceeded")).kind,
    ).toBe("budget");
    expect(classifyExtractFailure(429, envelope()).kind).toBe("rateLimit");
  });

  it("names a missing provider, a missing consent and a switched-off reader", () => {
    expect(classifyExtractFailure(503, envelope("ai.provider.none")).kind).toBe(
      "noProvider",
    );
    expect(
      classifyExtractFailure(403, envelope("consent.ai.required")).kind,
    ).toBe("consent");
    expect(
      classifyExtractFailure(403, envelope("assistant.disabled.documentAi"))
        .kind,
    ).toBe("unavailable");
    expect(
      classifyExtractFailure(403, envelope("ai.record.notPermitted")).kind,
    ).toBe("unavailable");
  });

  it("names why the provider chain gave nothing, instead of no provider", () => {
    expect(
      classifyExtractFailure(503, envelope("ai.failure.provider_empty")),
    ).toEqual({ kind: "provider", code: "provider_empty" });
    expect(
      classifyExtractFailure(503, envelope("ai.failure.provider_timeout")),
    ).toEqual({ kind: "provider", code: "provider_timeout" });
    expect(
      classifyExtractFailure(503, envelope("ai.failure.not_a_code")).kind,
    ).toBe("network");
  });

  it("keeps the dialog's own rate-limit wording for a rate-limited chain", () => {
    expect(
      classifyExtractFailure(503, envelope("ai.failure.rate_limited")).kind,
    ).toBe("rateLimit");
  });

  // A provider that is set up and failed is not a missing one: the person was
  // sent to connect what they had connected.
  it("reads a 503 without the code as a provider that did not answer", () => {
    expect(classifyExtractFailure(503, null).kind).toBe("network");
    expect(classifyExtractFailure(503, envelope()).kind).toBe("network");
    expect(classifyExtractFailure(500, envelope()).kind).toBe("network");
  });
});
