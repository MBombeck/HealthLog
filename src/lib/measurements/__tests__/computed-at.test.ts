import { describe, expect, it } from "vitest";

import { computedLater, sentComputedAt } from "@/lib/measurements/computed-at";

const now = new Date("2026-12-20T10:00:00.000Z");
const at = (iso: string) => new Date(iso);

describe("sentComputedAt", () => {
  it("keeps a time the phone can have reached, a few minutes ahead included", () => {
    for (const iso of [
      "2026-12-20T09:00:00.000Z",
      "2026-12-20T10:05:00.000Z",
    ]) {
      expect(sentComputedAt(iso, now)).toEqual(at(iso));
    }
  });

  it("reads one further ahead as now", () => {
    expect(sentComputedAt("2026-12-20T10:05:00.001Z", now)).toEqual(now);
    expect(sentComputedAt("2031-01-01T00:00:00.000Z", now)).toEqual(now);
  });
});

describe("computedLater", () => {
  const stored = at("2026-12-20T09:00:00.000Z");

  it("orders two times", () => {
    expect(computedLater(stored, at("2026-12-20T08:59:59.999Z"), now)).toBe(
      true,
    );
    expect(computedLater(stored, stored, now)).toBe(false);
    expect(computedLater(stored, now, now)).toBe(false);
  });

  it("knows no order without both, or with a stored time from the future", () => {
    expect(computedLater(null, now, now)).toBe(false);
    expect(computedLater(stored, null, now)).toBe(false);
    expect(computedLater(at("2031-01-01T00:00:00.000Z"), stored, now)).toBe(
      false,
    );
  });
});
