/**
 * A figure in a table cell is graded like the same figure in a sentence: the
 * column's heading and the row's first cell say what the sentence would have
 * said around it.
 */
import { describe, expect, it } from "vitest";

import type { Locale } from "@/lib/i18n/config";
import {
  findUnverifiedCoachNumbers,
  stripUnverifiedNumbers,
} from "@/lib/ai/coach/coach-prose-grounding";

const RECORD = [
  { type: "PULSE", value: 62, unit: "bpm" },
  { type: "WEIGHT", value: 80.4, unit: "kg" },
  { bloodPressure: { systolic: 128, diastolic: 82 } },
  { sleep: [{ date: "2026-12-20", asleepMinutes: 432 }] },
];

/** The table as the reader gets it, rows only. */
function shown(rows: string[], locale: Locale = "en"): string[] {
  const separator = rows[0].replace(/[^|]+/g, "---");
  const table = [rows[0], separator, ...rows.slice(1)].join("\n");
  const findings = findUnverifiedCoachNumbers(table, RECORD, locale);
  return stripUnverifiedNumbers(table, findings).prose.split("\n").slice(2);
}

describe("figures in a table cell", () => {
  it("keeps the recorded ones and withholds the invented one", () => {
    expect(
      shown([
        "| Metric | Average |",
        "| Blood pressure | 128/82 mmHg |",
        "| Pulse | **97** bpm |",
        "| Weight | 80.4 kg |",
      ]),
    ).toEqual([
      "| Blood pressure | 128/82 mmHg |",
      "| Pulse | **[…]** bpm |",
      "| Weight | 80.4 kg |",
    ]);
  });

  it("reads a table without outer bars and with tight cells", () => {
    expect(shown(["Metric | Average", "Pulse|97", "Weight|80.4"])).toEqual([
      "Pulse|[…]",
      "Weight|80.4",
    ]);
  });

  it("takes the unit from the heading or the row's name", () => {
    // 80 bpm is no weight, wherever the unit is written.
    expect(findUnverifiedCoachNumbers("Pulse 80 bpm", RECORD)).toHaveLength(1);
    expect(shown(["| Day | Pulse (bpm) |", "| Mon | 80 |"])).toEqual([
      "| Mon | […] |",
    ]);
    expect(shown(["| Metric | Value |", "| Weight, kg | 62 |"])).toEqual([
      "| Weight, kg | […] |",
    ]);
    expect(shown(["| Metric | Range |", "| Pulse (bpm) | 80–97 |"])).toEqual([
      "| Pulse (bpm) | […]–[…] |",
    ]);
  });

  it.each<[string[], Locale, string]>([
    [["| Day | Sleep |", "| Mon | 5:12 |"], "en", "| Mon | […] |"],
    [["| Tag | Schlaf |", "| Mo | 5:12 |"], "de", "| Mo | […] |"],
    [["| Metric | Value |", "| Sleep | 7:30 |"], "en", "| Sleep | […] |"],
    [["| Day | Sleep |", "| Mon | 9h 45m |"], "en", "| Mon | […] |"],
    [["| Day | Sleep |", "| Mon | 7:12 |"], "en", "| Mon | 7:12 |"],
  ])("grades a sleep length: %s", (rows, locale, expected) => {
    expect(shown(rows, locale)).toEqual([expected]);
  });

  it.each<[string[], Locale]>([
    [["| Day | Bedtime | Wake-up |", "| Mon | 23:10 | 6:20 |"], "en"],
    [["| Sleep | Start | End |", "| Mon | 23:10 | 6:20 |"], "en"],
    [["| Tag | Uhrzeit | Schlaf |", "| Mo | 8:15 | 7:12 |"], "de"],
    [["| Datum | Gewicht |", "| 20.12. | 80,4 |"], "de"],
    [["| Datum | Gewicht |", "| 20.12.2026 | 80,4 |"], "de"],
    [["| Datum | Gewicht |", "| Mo, 20.12. | 80,4 |"], "de"],
    [["| Datum | Gewicht |", "| **20.12.** | 80,4 |"], "de"],
    [["| Date | Weight |", "| 12/20 | 80.4 |"], "en"],
    [["| Date | Weight |", "| Monday, 12/20 | 80.4 |"], "en"],
    [["| Date | Weight |", "| 12/20/2026 | 80.4 |"], "en"],
    [["| Datum | Gewicht |", "| 20-12 | 80,4 |"], "nl"],
  ])("leaves clock times and dates: %s", (rows, locale) => {
    expect(shown(rows, locale)).toEqual(rows.slice(1));
  });

  it("reads a date only where a row is named", () => {
    expect(
      shown(["| Metric | Value |", "| Blood pressure | 12/8 |"], "pt-BR"),
    ).toEqual(["| Blood pressure | […]/[…] |"]);
    expect(shown(["| HbA1c | Day |", "| 6.1 | Mon |"])).toEqual([
      "| […] | Mon |",
    ]);
  });

  it("exempts a population norm in its own cell only", () => {
    expect(
      shown([
        "| Metric | You | Normal range for adults |",
        "| Pulse | 97 bpm | 60-100 bpm |",
      ]),
    ).toEqual(["| Pulse | […] bpm | 60-100 bpm |"]);
    expect(
      shown([
        "| Metric | You | Note |",
        "| Pulse | 97 bpm | normal range for adults 60-100 bpm |",
      ]),
    ).toEqual(["| Pulse | […] bpm | normal range for adults 60-100 bpm |"]);
  });
});
