/**
 * The corrective retry must ask for the reply the prompt asks for. It used to
 * carry a format of its own that left out, and by its last rule forbade, the
 * `dailyBriefing` it was sent to repair.
 */
import { describe, expect, it } from "vitest";

import { getStrictInsightsSystemPrompt } from "@/lib/ai/prompts/insight-generator";
import { buildRetryCorrectionMessage } from "@/lib/ai/retry-correction";
import { locales } from "@/lib/i18n/config";

describe("buildRetryCorrectionMessage", () => {
  const message = buildRetryCorrectionMessage("reason", "details");

  it("asks for the briefing block instead of ruling it out", () => {
    expect(message).toContain('"dailyBriefing" is REQUIRED');
    expect(message).not.toMatch(/top-level fields beyond|all seven/);
  });

  it.each(locales)("%s: names no field the prompt does not order", (locale) => {
    const prompt = getStrictInsightsSystemPrompt(locale);
    const named = [...message.matchAll(/\b[a-z]+[A-Z]\w*\b/g)].map(
      (match) => match[0],
    );
    expect(named).toContain("dailyBriefing");
    for (const field of named) expect(prompt, field).toContain(field);
  });

  it("passes the caller's reason and truncated details through", () => {
    const long = buildRetryCorrectionMessage("bad-json", "x".repeat(2000));
    expect(long).toContain("bad-json");
    expect(long).toContain("x".repeat(1024));
    expect(long).not.toContain("x".repeat(1025));
  });
});
