/**
 * The score row's rings: the person's choice in order, three by default and
 * no cap; what the row shows, what the picker offers, and the web row
 * drawing exactly what the server resolved.
 */
import { describe, expect, it } from "vitest";

import { scoreTiles } from "@/components/dashboard/today-scores";
import {
  DEFAULT_HERO_RINGS,
  HERO_RING_CHOICES,
  HERO_RINGS_VERSION,
  chosenHeroRings,
  heroRingFields,
  legacyScoreRingSelection,
  resolveHeroRings,
} from "@/lib/dashboard/hero-rings";
import {
  HERO_RING_IDS,
  resolveDashboardLayout,
  serializeDashboardLayout,
  type HeroRingId,
} from "@/lib/dashboard-layout";
import { withHeroRings } from "@/lib/daily/morning-scores";
import type { DailyDigest } from "@/lib/daily/digest";
import type { DailyMorning, MorningInput } from "@/lib/daily/morning";
import { getServerTranslator } from "@/lib/i18n/server-translator";

const t = getServerTranslator("en").t;

const layoutOf = (fields: Record<string, unknown>) =>
  resolveDashboardLayout({ version: 1, widgets: [], ...fields });

describe("hero ring choice", () => {
  it("offers every hero ring id and no other", () => {
    expect([...HERO_RING_CHOICES].sort()).toEqual([...HERO_RING_IDS].sort());
  });

  it("keeps the whole order with no cap, and falls back to the default", () => {
    expect(
      chosenHeroRings([
        "READINESS",
        "MED_COMPLIANCE",
        "HEALTH_SCORE",
        "SLEEP_SCORE",
        "CYCLE",
      ]),
    ).toEqual([
      "READINESS",
      "MED_COMPLIANCE",
      "HEALTH_SCORE",
      "SLEEP_SCORE",
      "CYCLE",
    ]);
    expect(chosenHeroRings(["READINESS"])).toEqual(["READINESS"]);
    expect(chosenHeroRings([])).toEqual(DEFAULT_HERO_RINGS);
    expect(chosenHeroRings(["STRAIN_SCORE", "READINESS", "READINESS"])).toEqual(
      ["READINESS"],
    );
    // The untouched 1.50 default is filled to three.
    expect(chosenHeroRings(["HEALTH_SCORE", "MED_COMPLIANCE"])).toEqual([
      "HEALTH_SCORE",
      "MED_COMPLIANCE",
      "SLEEP_SCORE",
    ]);
  });

  it("stores the choice in the existing fields, the Health score only when chosen", () => {
    expect(
      heroRingFields([
        "READINESS",
        "MED_COMPLIANCE",
        "RECOVERY_SCORE",
        "CYCLE",
      ]),
    ).toEqual({
      selectedScoreRings: [
        "READINESS",
        "MED_COMPLIANCE",
        "RECOVERY_SCORE",
        "CYCLE",
      ],
      heroRingOrder: ["READINESS", "MED_COMPLIANCE", "RECOVERY_SCORE", "CYCLE"],
    });
    expect(
      heroRingFields(["MED_COMPLIANCE", "HEALTH_SCORE", "READINESS"]),
    ).toEqual({
      selectedScoreRings: ["MED_COMPLIANCE", "READINESS"],
      heroRingOrder: ["MED_COMPLIANCE", "HEALTH_SCORE", "READINESS"],
    });
  });

  it("defaults to Health, sleep and readiness and keeps a stored order whole", () => {
    const fresh = resolveDashboardLayout(null);
    expect(chosenHeroRings(fresh.heroRingOrder ?? [])).toEqual(
      DEFAULT_HERO_RINGS,
    );
    const four = layoutOf({
      selectedScoreRings: ["READINESS", "RECOVERY_SCORE", "MED_COMPLIANCE"],
      heroRingOrder: [
        "HEALTH_SCORE",
        "READINESS",
        "RECOVERY_SCORE",
        "MED_COMPLIANCE",
      ],
      heroRingsVersion: HERO_RINGS_VERSION,
    });
    expect(four.heroRingOrder).toEqual([
      "HEALTH_SCORE",
      "READINESS",
      "RECOVERY_SCORE",
      "MED_COMPLIANCE",
    ]);
    // The old default (Health score and today's doses) is filled to three.
    const old = layoutOf({
      selectedScoreRings: ["MED_COMPLIANCE"],
      heroRingOrder: ["HEALTH_SCORE", "MED_COMPLIANCE"],
    });
    expect(old.selectedScoreRings).toEqual(["MED_COMPLIANCE", "SLEEP_SCORE"]);
    // Every ring, in a chosen order, round-trips through storage.
    const order: HeroRingId[] = [
      "CYCLE",
      "SLEEP_SCORE",
      "READINESS",
      "MED_COMPLIANCE",
      "RECOVERY_SCORE",
      "HEALTH_SCORE",
    ];
    const stored = resolveDashboardLayout(
      serializeDashboardLayout(layoutOf(heroRingFields(order))),
    );
    expect(stored.heroRingOrder).toEqual(order);
  });

  it("reads a 1.50 choice of the Health score and three rings as the first three", () => {
    const legacy = {
      selectedScoreRings: ["RECOVERY_SCORE", "SLEEP_SCORE", "MED_COMPLIANCE"],
      heroRingOrder: [
        "HEALTH_SCORE",
        "RECOVERY_SCORE",
        "SLEEP_SCORE",
        "MED_COMPLIANCE",
      ],
    };
    const three: HeroRingId[] = [
      "HEALTH_SCORE",
      "RECOVERY_SCORE",
      "SLEEP_SCORE",
    ];
    const read = layoutOf(legacy);
    expect(read.heroRingOrder).toEqual(three);
    expect(read.selectedScoreRings).toEqual(["RECOVERY_SCORE", "SLEEP_SCORE"]);
    expect(read.heroRingsVersion).toBeUndefined();
    // Stored and read again, it stays three.
    expect(
      resolveDashboardLayout(serializeDashboardLayout(read)).heroRingOrder,
    ).toEqual(three);
    // A 1.50 selection without an order reads the same way.
    expect(
      layoutOf({ selectedScoreRings: legacy.selectedScoreRings }).heroRingOrder,
    ).toEqual(three);
  });

  it("keeps every ring a choice under the 1.51 rules holds", () => {
    const five: HeroRingId[] = [
      "HEALTH_SCORE",
      "RECOVERY_SCORE",
      "SLEEP_SCORE",
      "MED_COMPLIANCE",
      "READINESS",
    ];
    const marked = layoutOf({
      ...heroRingFields(five),
      heroRingsVersion: HERO_RINGS_VERSION,
    });
    expect(marked.heroRingOrder).toEqual(five);
    expect(marked.heroRingsVersion).toBe(HERO_RINGS_VERSION);
    // The marker survives storage, and a resolved layout reads the same.
    const stored = serializeDashboardLayout(marked);
    expect(stored.heroRingsVersion).toBe(HERO_RINGS_VERSION);
    expect(resolveDashboardLayout(stored).heroRingOrder).toEqual(five);
    expect(resolveDashboardLayout(marked).heroRingOrder).toEqual(five);
    // No 1.50 save could hold five rings or the cycle ring.
    expect(layoutOf(heroRingFields(five)).heroRingOrder).toEqual(five);
    const withCycle: HeroRingId[] = [
      "HEALTH_SCORE",
      "SLEEP_SCORE",
      "READINESS",
      "CYCLE",
    ];
    expect(layoutOf(heroRingFields(withCycle)).heroRingOrder).toEqual(
      withCycle,
    );
  });

  it("gives a layout without rings the default", () => {
    expect(layoutOf({}).heroRingOrder).toEqual(DEFAULT_HERO_RINGS);
    expect(resolveDashboardLayout(null).heroRingOrder).toEqual(
      DEFAULT_HERO_RINGS,
    );
  });

  it("shows the chosen rings with a value and offers the rings with one", () => {
    const has = new Set<HeroRingId>([
      "HEALTH_SCORE",
      "READINESS",
      "MED_COMPLIANCE",
    ]);
    const r = resolveHeroRings(
      ["SLEEP_SCORE", "MED_COMPLIANCE", "HEALTH_SCORE"],
      (id) => has.has(id),
    );
    expect(r.shown).toEqual(["MED_COMPLIANCE", "HEALTH_SCORE"]);
    // Sleep has no value but is chosen, so it stays in the list; recovery
    // has neither and is not offered, nor is the cycle without its module.
    expect(r.choices).toEqual([
      "HEALTH_SCORE",
      "SLEEP_SCORE",
      "READINESS",
      "MED_COMPLIANCE",
    ]);
  });

  it("offers the cycle ring while it is tracked, never under the discreet mode", () => {
    const has = (id: HeroRingId) => id === "HEALTH_SCORE" || id === "CYCLE";
    expect(resolveHeroRings(["HEALTH_SCORE"], has, "offered").choices).toEqual([
      "HEALTH_SCORE",
      "CYCLE",
    ]);
    const hidden = resolveHeroRings(["HEALTH_SCORE", "CYCLE"], has, "hidden");
    expect(hidden.shown).toEqual(["HEALTH_SCORE"]);
    expect(hidden.choices).toEqual(["HEALTH_SCORE"]);
  });

  it("hands an app built before the row at most three rings it knows", () => {
    expect(
      legacyScoreRingSelection([
        "CYCLE",
        "MED_COMPLIANCE",
        "READINESS",
        "SLEEP_SCORE",
        "RECOVERY_SCORE",
      ]),
    ).toEqual(["MED_COMPLIANCE", "READINESS", "SLEEP_SCORE"]);
  });
});

const tile = (score: number, line: string) => ({
  shortLabel: "x",
  ring: { score, band: "green" as const, fresh: true, asOfDay: "2026-12-12" },
  line,
  href: "/x",
});

describe("the row draws what the server resolved", () => {
  const scores: DailyMorning["scores"] = {
    sleep: tile(76, "7h"),
    readiness: null,
    recovery: tile(58, "WHOOP"),
    medications: tile(67, "2/3"),
  };
  const input = (healthScore: number | null) =>
    ({
      healthScore,
      heroRingOrder: ["MED_COMPLIANCE", "READINESS", "HEALTH_SCORE"],
    }) as unknown as MorningInput;

  it("resolves on the server and paints the chosen order", () => {
    const { heroRings } = withHeroRings(input(82), scores);
    expect(heroRings?.shown).toEqual(["MED_COMPLIANCE", "HEALTH_SCORE"]);
    const morning = { scores, heroRings } as unknown as DailyMorning;
    const digest = {
      score: { value: 82, band: "green" },
    } as unknown as DailyDigest;
    const tiles = scoreTiles(digest, morning, t, "en");
    expect(tiles.map((x) => x.id)).toEqual(["medications", "health"]);
    // The dose ring shows the tally, not a percentage.
    expect(tiles[0]).toMatchObject({ score: 67, valueText: "2/3" });
  });

  it("treats the Health score like every ring: no value, not shown or offered", () => {
    const { heroRings } = withHeroRings(
      {
        ...input(null),
        heroRingOrder: ["SLEEP_SCORE", "READINESS", "MED_COMPLIANCE"],
      } as MorningInput,
      scores,
    );
    expect(heroRings?.shown).toEqual(["SLEEP_SCORE", "MED_COMPLIANCE"]);
    expect(heroRings?.choices).not.toContain("HEALTH_SCORE");
  });

  it("paints five rings, the cycle among them, with the day in its centre", () => {
    const cycle = {
      ...tile(43, "Day 12"),
      ring: { score: 43, band: null, fresh: true, asOfDay: "2026-12-12" },
      cycle: { day: 12, phase: null, nextStart: null },
    };
    const five = { ...scores, readiness: tile(70, "x"), cycle };
    const { heroRings } = withHeroRings(
      {
        healthScore: 82,
        cycleRing: "offered",
        heroRingOrder: [
          "HEALTH_SCORE",
          "SLEEP_SCORE",
          "READINESS",
          "MED_COMPLIANCE",
          "CYCLE",
        ],
      } as unknown as MorningInput,
      five,
    );
    expect(heroRings?.shown).toHaveLength(5);
    const morning = { scores: five, heroRings } as unknown as DailyMorning;
    const digest = {
      score: { value: 82, band: "green" },
    } as unknown as DailyDigest;
    const tiles = scoreTiles(digest, morning, t, "en");
    expect(tiles.map((x) => x.id)).toEqual([
      "health",
      "sleep",
      "readiness",
      "medications",
      "cycle",
    ]);
    expect(tiles[4]).toMatchObject({ score: 43, valueText: "12" });
  });

  it("keeps the old row for a morning cached before the choice", () => {
    const morning = { scores } as unknown as DailyMorning;
    const digest = {
      score: { value: 82, band: "green" },
    } as unknown as DailyDigest;
    expect(scoreTiles(digest, morning, t, "en").map((x) => x.id)).toEqual([
      "health",
      "sleep",
    ]);
  });
});
