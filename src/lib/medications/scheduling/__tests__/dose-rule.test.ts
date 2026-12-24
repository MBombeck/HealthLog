/**
 * The table of `dose-rule.ts`, row by row, for the slot write and for the
 * delete the phone reports.
 */
import { describe, expect, it } from "vitest";

import {
  decideDose,
  takenInHealthLog,
  type DoseDecision,
  type RecordedDose,
} from "../dose-rule";

const T = new Date("2026-07-20T08:05:00.000Z");
const OPEN: RecordedDose = {
  takenAt: null,
  skipped: false,
  autoMissed: false,
  autoRecorded: false,
  takenVia: null,
  externalId: null,
};
const HELD = {
  open: OPEN,
  missed: { ...OPEN, autoMissed: true },
  "skipped in HealthLog": { ...OPEN, skipped: true },
  "skipped in Apple Health": { ...OPEN, skipped: true, externalId: "hk-1" },
  automatic: { ...OPEN, takenAt: T, autoRecorded: true, takenVia: "AUTO" },
  "taken on the web": { ...OPEN, takenAt: T, takenVia: "WEB" },
  "taken on the web, known to Apple Health": {
    ...OPEN,
    takenAt: T,
    takenVia: "WEB",
    externalId: "hk-1",
  },
  "taken, origin unknown": { ...OPEN, takenAt: T, externalId: "hk-1" },
  "taken in Apple Health": {
    ...OPEN,
    takenAt: T,
    takenVia: "APPLE_HEALTH",
    externalId: "hk-1",
  },
} satisfies Record<string, RecordedDose>;

type Row = [
  held: keyof typeof HELD,
  healthTake: DoseDecision,
  healthSkip: DoseDecision,
  otherTake: DoseDecision,
  otherSkip: DoseDecision,
  echo: DoseDecision,
  staysWhenDeletedInHealth: boolean,
];

const TABLE: Row[] = [
  ["open", "apply", "apply", "apply", "apply", "apply", false],
  ["missed", "apply", "apply", "apply", "apply", "apply", false],
  ["skipped in HealthLog", "apply", "keep", "apply", "apply", "keep", false],
  [
    "skipped in Apple Health",
    "apply",
    "apply",
    "apply",
    "apply",
    "keep",
    false,
  ],
  ["automatic", "apply", "apply", "apply", "apply", "keep", false],
  [
    "taken on the web",
    "attach",
    "alreadyTaken",
    "alreadyTaken",
    "alreadyTaken",
    "keep",
    true,
  ],
  [
    "taken on the web, known to Apple Health",
    "attach",
    "alreadyTaken",
    "alreadyTaken",
    "alreadyTaken",
    "keep",
    true,
  ],
  [
    "taken, origin unknown",
    "attach",
    "alreadyTaken",
    "alreadyTaken",
    "alreadyTaken",
    "keep",
    true,
  ],
  [
    "taken in Apple Health",
    "apply",
    "apply",
    "alreadyTaken",
    "alreadyTaken",
    "keep",
    false,
  ],
];

describe("the rule for one dose", () => {
  it.each(TABLE)(
    "%s",
    (key, healthTake, healthSkip, otherTake, otherSkip, echo, stays) => {
      const held = HELD[key];
      const decide = (
        outcome: "taken" | "skipped" | "echo",
        fromAppleHealth: boolean,
      ) => decideDose(held, { outcome, fromAppleHealth });
      expect(decide("taken", true)).toBe(healthTake);
      expect(decide("skipped", true)).toBe(healthSkip);
      expect(decide("taken", false)).toBe(otherTake);
      expect(decide("skipped", false)).toBe(otherSkip);
      expect(decide("echo", false)).toBe(echo);
      expect(takenInHealthLog(held)).toBe(stays);
    },
  );

  it("covers every state it names", () => {
    expect(TABLE.map(([key]) => key).sort()).toEqual(Object.keys(HELD).sort());
  });
});
