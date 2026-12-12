/**
 * The score row's rings: three, the first three of the layout's existing
 * ring order; what the row shows, what the picker offers, and the web row
 * drawing exactly what the server resolved.
 */
import { describe, expect, it } from "vitest";

import { scoreTiles } from "@/components/dashboard/today-scores";
import {
  DEFAULT_HERO_RINGS,
  HERO_RING_CHOICES,
  chosenHeroRings,
  heroRingFields,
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

  it("takes the first three of an order and fills a shorter one from the default", () => {
    expect(
      chosenHeroRings([
        "READINESS",
        "MED_COMPLIANCE",
        "HEALTH_SCORE",
        "SLEEP_SCORE",
      ]),
    ).toEqual(["READINESS", "MED_COMPLIANCE", "HEALTH_SCORE"]);
    expect(chosenHeroRings(["HEALTH_SCORE", "MED_COMPLIANCE"])).toEqual([
      "HEALTH_SCORE",
      "MED_COMPLIANCE",
      "SLEEP_SCORE",
    ]);
    expect(chosenHeroRings([])).toEqual(DEFAULT_HERO_RINGS);
    expect(chosenHeroRings(["STRAIN_SCORE", "READINESS", "READINESS"])).toEqual(
      ["READINESS", "HEALTH_SCORE", "SLEEP_SCORE"],
    );
  });

  it("stores three in the existing fields, the Health score fourth when not chosen", () => {
    expect(
      heroRingFields(["READINESS", "MED_COMPLIANCE", "RECOVERY_SCORE"]),
    ).toEqual({
      selectedScoreRings: ["READINESS", "MED_COMPLIANCE", "RECOVERY_SCORE"],
      heroRingOrder: [
        "READINESS",
        "MED_COMPLIANCE",
        "RECOVERY_SCORE",
        "HEALTH_SCORE",
      ],
    });
    expect(
      heroRingFields(["MED_COMPLIANCE", "HEALTH_SCORE", "READINESS"]),
    ).toEqual({
      selectedScoreRings: ["MED_COMPLIANCE", "READINESS"],
      heroRingOrder: ["MED_COMPLIANCE", "HEALTH_SCORE", "READINESS"],
    });
  });

  it("defaults to Health, sleep and readiness and keeps the first three of four", () => {
    const fresh = resolveDashboardLayout(null);
    expect(chosenHeroRings(fresh.heroRingOrder ?? [])).toEqual(
      DEFAULT_HERO_RINGS,
    );
    // A layout saved with three selected rings and the Health score.
    const four = layoutOf({
      selectedScoreRings: ["READINESS", "RECOVERY_SCORE", "MED_COMPLIANCE"],
      heroRingOrder: [
        "HEALTH_SCORE",
        "READINESS",
        "RECOVERY_SCORE",
        "MED_COMPLIANCE",
      ],
    });
    expect(four.selectedScoreRings).toEqual(["READINESS", "RECOVERY_SCORE"]);
    expect(chosenHeroRings(four.heroRingOrder ?? [])).toEqual([
      "HEALTH_SCORE",
      "READINESS",
      "RECOVERY_SCORE",
    ]);
    // The old default (Health score and today's doses) is filled to three.
    const old = layoutOf({
      selectedScoreRings: ["MED_COMPLIANCE"],
      heroRingOrder: ["HEALTH_SCORE", "MED_COMPLIANCE"],
    });
    expect(old.selectedScoreRings).toEqual(["MED_COMPLIANCE", "SLEEP_SCORE"]);
    // A choice without the Health score round-trips through storage.
    const noHealth = layoutOf(
      heroRingFields(["SLEEP_SCORE", "READINESS", "MED_COMPLIANCE"]),
    );
    const stored = resolveDashboardLayout(serializeDashboardLayout(noHealth));
    expect(chosenHeroRings(stored.heroRingOrder ?? [])).toEqual([
      "SLEEP_SCORE",
      "READINESS",
      "MED_COMPLIANCE",
    ]);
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
    // has neither and is not offered.
    expect(r.choices).toEqual([
      "HEALTH_SCORE",
      "SLEEP_SCORE",
      "READINESS",
      "MED_COMPLIANCE",
    ]);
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
