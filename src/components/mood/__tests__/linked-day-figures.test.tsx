/**
 * The linked-day block reads each figure the way the measurement list reads
 * the same type: a night as hours and minutes, a day count grouped and
 * whole, the unit label in the reader's language. It joined the stored
 * value and the server's unit token, so a German sheet read "432 min",
 * "8234 steps" and "412.73400000000004 kcal".
 */
import { describe, expect, it } from "vitest";

import { makeFormatters } from "@/lib/format-locale";
import { NBSP } from "@/lib/format/unit-join";

import de from "../../../../messages/de.json";
import { formatLinkedFigure } from "../mood-context-fields";

function t(key: string, params?: Record<string, string | number>): string {
  const value = key
    .split(".")
    .reduce<unknown>(
      (node, part) => (node as Record<string, unknown> | undefined)?.[part],
      de,
    );
  if (typeof value !== "string") return key;
  return value.replace(/\{(\w+)\}/g, (_, name: string) =>
    String(params?.[name] ?? `{${name}}`),
  );
}

const fmt = makeFormatters("de", "Europe/Berlin", "AUTO", "AUTO");
const read = (value: number, unit: string, type: string) =>
  formatLinkedFigure({ present: true, value, unit }, type, "–", t, fmt);

describe("formatLinkedFigure", () => {
  it("reads a night as a duration", () => {
    expect(read(432, "min", "SLEEP_DURATION")).toBe(
      `7${NBSP}Std. 12${NBSP}Min.`,
    );
  });

  it("rounds a night before it splits it", () => {
    expect(read(479.6, "min", "SLEEP_DURATION")).toBe(
      `8${NBSP}Std. 0${NBSP}Min.`,
    );
  });

  it("groups a day count and names its unit in the reader's language", () => {
    expect(read(8234, "steps", "ACTIVITY_STEPS")).toBe(`8.234${NBSP}Schritte`);
  });

  it("drops the float noise of a summed energy", () => {
    expect(read(412.73400000000004, "kcal", "ACTIVE_ENERGY_BURNED")).toBe(
      `413${NBSP}kcal`,
    );
  });

  it("writes a decimal with the locale's separator", () => {
    expect(read(71.5, "kg", "WEIGHT")).toBe(`71,5${NBSP}kg`);
  });

  it("reads heart rate variability in whole milliseconds, as everywhere", () => {
    expect(read(41.5, "ms", "HEART_RATE_VARIABILITY")).toBe(`42${NBSP}ms`);
  });

  it("keeps an absent figure absent", () => {
    expect(
      formatLinkedFigure({ present: false }, "ACTIVITY_STEPS", "–", t, fmt),
    ).toBe("–");
    expect(formatLinkedFigure(undefined, "SLEEP_DURATION", "–", t, fmt)).toBe(
      "–",
    );
  });
});
