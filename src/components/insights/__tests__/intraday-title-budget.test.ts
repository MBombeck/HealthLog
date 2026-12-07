/**
 * The day charts' titles (pulse, SpO2, HRV) stay on one line beside the icon
 * and the day stepper on a 390 px phone, in every language.
 *
 * The header at 390 px: the card is 390 less the page's 16 px gutters, its
 * border and its `p-4`, 324 px. The stepper takes two 44 px buttons, the
 * 48 px date label and their two `gap-0.5`, 140 px; the icon 20 px and the
 * header's two `gap-2`. That leaves 148 px for the title, measured with
 * Inter's own advances at 16 px semibold, with 2 px of headroom for a
 * rasteriser that sets Inter a hair wider. Korean and Chinese are set in a
 * system face the table does not hold; their titles measured 98 to 114 px.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import advances from "@/lib/daily/__tests__/fixtures/inter-advances.json";
import { locales } from "@/lib/i18n/config";

const TITLE_BUDGET = 324 - (2 * 44 + 48 + 2 * 2) - (20 + 2 * 8) - 2;
const TABLE = advances.weights["600"] as Record<string, number>;
/** The subscript two of SpO₂, which the table does not hold. */
const EXTRA: Record<string, number> = { "₂": 0.35 };
const SYSTEM_FACE = new Set(["ko", "zh-CN"]);

function width(text: string): number {
  let em = 0;
  for (const ch of text) em += TABLE[ch] ?? EXTRA[ch] ?? 1;
  return em * 16;
}

describe("intraday chart titles fit one line at 390 px", () => {
  it.each(locales.filter((l) => !SYSTEM_FACE.has(l)))("%s", (locale) => {
    const insights = JSON.parse(
      readFileSync(join(process.cwd(), "messages", `${locale}.json`), "utf8"),
    ).insights;
    for (const title of [
      insights.intradayPulse.title,
      insights.intradayVital.spo2.title,
      insights.intradayVital.hrv.title,
    ] as string[]) {
      expect(width(title), title).toBeLessThanOrEqual(TITLE_BUDGET);
    }
  });
});
