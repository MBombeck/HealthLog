/**
 * Which sections of a day a caller sees (v1.42, #613): a switched-off module
 * leaves without a word, a section the grant does not cover is named once,
 * and the environment rows are the owner's alone.
 */
import { describe, expect, it } from "vitest";

import { DAY_SECTION_KEYS } from "@/lib/day/contract";
import { MODULE_KEYS, type ModuleKey } from "@/lib/modules/registry";
import { ENTIRE_RECORD, SHARE_DOMAINS } from "@/lib/sharing/scope";

import {
  DAY_SECTION_SHARE_DOMAIN,
  measurementTypeVisible,
  dayReadingVisible,
  resolveDayAccessFrom,
} from "../sections";

const ALL_ON = Object.fromEntries(MODULE_KEYS.map((k) => [k, true])) as Record<
  ModuleKey,
  boolean
>;

describe("day access", () => {
  it("opens every section to the owner", () => {
    const access = resolveDayAccessFrom({
      modules: ALL_ON,
      domainVisible: () => true,
      owner: true,
    });
    expect([...access.readable].sort()).toEqual([...DAY_SECTION_KEYS].sort());
    expect(access.notShared).toEqual([]);
  });

  it("takes a kind of another section out of the values", () => {
    const readings = resolveDayAccessFrom({
      modules: ALL_ON,
      domainVisible: (d) => d === "measurements",
      owner: false,
    });
    expect(readings.readable.has("values")).toBe(true);
    expect(dayReadingVisible("WEIGHT", readings)).toBe(true);
    expect(dayReadingVisible("PHQ9_SCORE", readings)).toBe(false);
    const withMind = resolveDayAccessFrom({
      modules: ALL_ON,
      domainVisible: (d) => d === "measurements" || d === "mind",
      owner: false,
    });
    expect(dayReadingVisible("PHQ9_SCORE", withMind)).toBe(true);
    expect(dayReadingVisible("MENOPAUSAL_STATE", withMind)).toBe(false);
  });

  it("leaves a switched-off module's section out without naming it", () => {
    const access = resolveDayAccessFrom({
      modules: { ...ALL_ON, mood: false, timeline: false },
      domainVisible: () => true,
      owner: true,
    });
    expect(access.readable.has("mood")).toBe(false);
    expect(access.readable.has("lifeEvents")).toBe(false);
    expect(access.notShared).toEqual([]);
    expect(access.moduleOff).toEqual(
      expect.arrayContaining(["mood", "lifeEvents"]),
    );
  });

  it("reads only the domains a scoped grant covers and names the rest", () => {
    const access = resolveDayAccessFrom({
      modules: ALL_ON,
      domainVisible: (d) => d === "measurements",
      owner: false,
    });
    for (const section of DAY_SECTION_KEYS) {
      const domain = DAY_SECTION_SHARE_DOMAIN[section];
      expect(access.readable.has(section), section).toBe(
        domain === "measurements",
      );
    }
    expect(access.notShared).toEqual(
      expect.arrayContaining([
        "medications",
        "mood",
        "lifeEvents",
        "environment",
      ]),
    );
  });

  it("keeps the environment rows and the life events for the owner even under a full grant", () => {
    const access = resolveDayAccessFrom({
      modules: ALL_ON,
      domainVisible: () => true,
      owner: false,
    });
    expect(access.readable.has("environment")).toBe(false);
    expect(access.readable.has("lifeEvents")).toBe(false);
    expect(access.notShared).toEqual(["ecg", "environment", "lifeEvents"]);
  });

  it("opens the ECG recordings to a manager of the record and to nobody with less", () => {
    const delegate = (manages?: boolean) =>
      resolveDayAccessFrom({
        modules: ALL_ON,
        domainVisible: () => true,
        owner: false,
        manages,
      });
    expect(delegate(true).readable.has("ecg")).toBe(true);
    expect(delegate(true).readable.has("lifeEvents")).toBe(false);
    for (const access of [delegate(false), delegate()]) {
      expect(access.readable.has("ecg")).toBe(false);
      expect(access.notShared).toContain("ecg");
    }
  });

  it("opens the imaging exams with the labs, while their own module is on", () => {
    const labs = (modules: typeof ALL_ON) =>
      resolveDayAccessFrom({
        modules,
        domainVisible: (d) => d === "labs",
        owner: false,
      });
    expect(labs(ALL_ON).readable.has("imaging")).toBe(true);
    // Lab results off does not take the exams along, and the other way round.
    expect(labs({ ...ALL_ON, labs: false }).readable.has("imaging")).toBe(true);
    const off = labs({ ...ALL_ON, imaging: false });
    expect(off.readable.has("imaging")).toBe(false);
    expect(off.moduleOff).toContain("imaging");
  });

  it("opens the life events to the owner", () => {
    const access = resolveDayAccessFrom({
      modules: ALL_ON,
      domainVisible: () => true,
      owner: true,
    });
    expect(access.readable.has("lifeEvents")).toBe(true);
  });

  it("maps every section to a real sharing domain or to the owner", () => {
    for (const section of DAY_SECTION_KEYS) {
      const domain = DAY_SECTION_SHARE_DOMAIN[section];
      if (domain !== null && domain !== "manage" && domain !== ENTIRE_RECORD) {
        expect(SHARE_DOMAINS).toContain(domain);
      }
    }
    // Owner-only in v1.42: no share level reaches them.
    expect(DAY_SECTION_SHARE_DOMAIN.lifeEvents).toBeNull();
    // Composites across sections: only a grant over the whole record.
    expect(DAY_SECTION_SHARE_DOMAIN.scores).toBe(ENTIRE_RECORD);
  });

  it("names the scores as not shared under a scoped grant, even one ticking every section", () => {
    const access = resolveDayAccessFrom({
      modules: ALL_ON,
      domainVisible: (d) => d !== ENTIRE_RECORD,
      owner: false,
    });
    expect(access.readable.has("scores")).toBe(false);
    expect(access.notShared).toContain("scores");
    expect(access.readable.has("values")).toBe(true);
  });

  it("opens the scores under a grant over the whole record", () => {
    const access = resolveDayAccessFrom({
      modules: ALL_ON,
      domainVisible: () => true,
      owner: false,
    });
    expect(access.readable.has("scores")).toBe(true);
  });

  it("narrows readings type by type through their own module", () => {
    expect(measurementTypeVisible("WEIGHT", { ...ALL_ON })).toBe(true);
    expect(
      measurementTypeVisible("HEART_RATE_VARIABILITY", {
        ...ALL_ON,
        recovery: false,
      }),
    ).toBe(false);
  });
});

describe("life-event coverage", () => {
  it("reaches to the end of a coarse date", async () => {
    const { lastDayCovered } = await import("@/lib/life-events/dates");
    expect(lastDayCovered("2023-09-14", "DAY")).toBe("2023-09-14");
    expect(lastDayCovered("2024-02-01", "MONTH")).toBe("2024-02-29");
    expect(lastDayCovered("2023-12-01", "MONTH")).toBe("2023-12-31");
    expect(lastDayCovered("2019-01-01", "YEAR")).toBe("2019-12-31");
  });
});
