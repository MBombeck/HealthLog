/**
 * #1761 — a briefing cached before the prompt fix, with the Coach evidence
 * block in its paragraph, is served without it.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ prisma: {} }));
vi.mock("@/lib/dashboard/summary-reads", () => ({
  readLatestEver: vi.fn(async () => []),
}));

import { insightsPayloadForToday } from "@/lib/daily/briefing-today-read";
import { withBriefingGeneratedAt } from "@/lib/insights/briefing-generated-at";

const NOW = new Date("2026-11-30T09:00:00Z");

const CACHED_TEXT = JSON.stringify(
  withBriefingGeneratedAt(
    {
      summary: "Podsumowanie.",
      recommendations: [],
      citations: [],
      warnings: [],
      dailyBriefing: {
        paragraph:
          "Krótki akapit z podsumowaniem dnia.\n\n---KEYVALUES---\nKroki: 4200 [kroków/dzień] (ostatnie 7 dni)\nZapisy snu: 5 [zapisów] (ostatnie 7 dni)\n---END---\n",
        signalsOfDay: [],
        keyFindings: [],
      },
    },
    new Date("2026-11-30T06:00:00Z"),
  ),
);

describe("insightsPayloadForToday", () => {
  it("serves a cached briefing without the evidence block", async () => {
    const served = (await insightsPayloadForToday(JSON.parse(CACHED_TEXT), {
      userId: "user-1",
      timezone: "Europe/Warsaw",
      language: "pl",
      now: NOW,
    })) as { dailyBriefing: { paragraph: string } | null };
    expect(served.dailyBriefing?.paragraph).toBe(
      "Krótki akapit z podsumowaniem dnia.",
    );
    expect(JSON.stringify(served)).not.toContain("KEYVALUES");
  });

  it("cleans a payload whose briefing is not today's as well", async () => {
    const cached = JSON.parse(CACHED_TEXT) as Record<string, unknown>;
    cached.summary = "Sum.\n---KEYVALUES---\nKroki: 4200\n---END---";
    delete (cached.dailyBriefing as Record<string, unknown>).paragraph;
    const served = await insightsPayloadForToday(cached, {
      userId: "user-1",
      timezone: "Europe/Warsaw",
      language: "pl",
      now: NOW,
    });
    expect((served as { summary: string }).summary).toBe("Sum.");
  });
});
