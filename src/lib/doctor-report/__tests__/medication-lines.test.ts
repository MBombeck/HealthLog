import { describe, expect, it } from "vitest";

import { getServerTranslator } from "@/lib/i18n/server-translator";

import {
  loggedDoseText,
  medicationStateText,
  recentLoggedDoses,
} from "../medication-lines";

const { t } = getServerTranslator("en");
const day = (iso: string) => iso.slice(0, 10);

const dose = (effectiveAt: string) => ({
  medicationName: "Ramipril",
  effectiveAt,
  status: "completed" as const,
  doseText: "5 mg",
  dose: null,
  injectionSite: null,
  atcCode: null,
  rxNormCode: null,
  deliveryForm: null,
});

describe("how a listed medication stood", () => {
  it("names a pause, a one-time dose and as-needed use", () => {
    expect(
      medicationStateText(
        { state: { kind: "PAUSED", since: "2026-04-30" } },
        t,
        day,
      ),
    ).toBe("Paused since 2026-04-30");
    expect(
      medicationStateText({ state: { kind: "PAUSED", since: null } }, t, day),
    ).toBe("Paused");
    expect(
      medicationStateText(
        { state: { kind: "ONE_TIME_TAKEN", on: "2026-04-30" } },
        t,
        day,
      ),
    ).toBe("One-time dose 2026-04-30");
    expect(medicationStateText({ asNeeded: true }, t, day)).toBe("As needed");
    expect(medicationStateText({}, t, day)).toBeNull();
  });
});

describe("the dose log", () => {
  it("shows the newest doses and counts all of them", () => {
    const all = Array.from({ length: 25 }, (_, i) =>
      dose(`2026-04-${String(i + 1).padStart(2, "0")}T08:00:00.000Z`),
    );
    const log = recentLoggedDoses({ medicationAdministrations: all });
    expect(log.shown).toHaveLength(20);
    expect(log.shown[0].effectiveAt).toBe("2026-04-25T08:00:00.000Z");
    expect(log.total).toBe(25);
    expect(
      recentLoggedDoses({
        medicationAdministrations: all,
        medicationAdministrationsTruncation: { total: 6000, included: 25 },
      }).total,
    ).toBe(6000);
  });

  it("prints a site in words, never as the stored key", () => {
    const text = loggedDoseText(
      { ...dose("2026-04-01T08:00:00.000Z"), injectionSite: "ABDOMEN_LEFT" },
      t,
      "en",
      String,
    );
    expect(text).toContain("Abdomen, lower left");
    expect(text).not.toContain("ABDOMEN_LEFT");
  });
});
