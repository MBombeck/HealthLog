/**
 * The score row's rings: the stored choice of three, what the row shows,
 * what the picker offers, and the web row drawing exactly what was resolved.
 */
import { describe, expect, it } from "vitest";

import { scoreTiles } from "@/components/dashboard/today-scores";
import {
  DEFAULT_HERO_RINGS,
  HERO_RING_CHOICES,
  coerceHeroRings,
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

describe("hero ring choice", () => {
  it("offers every hero ring id and no other", () => {
    expect([...HERO_RING_CHOICES].sort()).toEqual([...HERO_RING_IDS].sort());
  });

  it("keeps three distinct known rings and reads anything else as the default", () => {
    const three: HeroRingId[] = ["READINESS", "MED_COMPLIANCE", "HEALTH_SCORE"];
    expect(coerceHeroRings(three)).toEqual(three);
    for (const bad of [
      undefined,
      null,
      [],
      ["READINESS", "MED_COMPLIANCE"],
      ["READINESS", "READINESS", "HEALTH_SCORE"],
      ["READINESS", "MED_COMPLIANCE", "HEALTH_SCORE", "SLEEP_SCORE"],
      ["READINESS", "MED_COMPLIANCE", "STRAIN_SCORE"],
    ]) {
      expect(coerceHeroRings(bad)).toEqual(DEFAULT_HERO_RINGS);
    }
  });

  it("round-trips through the layout and defaults on a legacy blob", () => {
    expect(resolveDashboardLayout(null).heroRings).toEqual(DEFAULT_HERO_RINGS);
    const layout = resolveDashboardLayout({
      version: 1,
      widgets: [],
      heroRings: ["RECOVERY_SCORE", "HEALTH_SCORE", "READINESS"],
    });
    expect(layout.heroRings).toEqual([
      "RECOVERY_SCORE",
      "HEALTH_SCORE",
      "READINESS",
    ]);
    expect(serializeDashboardLayout(layout).heroRings).toEqual(
      layout.heroRings,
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
  const input = {
    healthScored: true,
    heroRingsStored: ["MED_COMPLIANCE", "READINESS", "HEALTH_SCORE"],
  } as unknown as MorningInput;

  it("resolves on the server and paints the chosen order", () => {
    const { heroRings } = withHeroRings(input, scores);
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
