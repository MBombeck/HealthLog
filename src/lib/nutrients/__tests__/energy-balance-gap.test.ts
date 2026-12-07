import { describe, expect, it } from "vitest";

import { computeEnergyBalance } from "../energy-balance";
import { energyBalanceGap } from "../energy-balance-gap";

const PROFILE = {
  sex: "MALE" as const,
  heightCm: 180,
  birthDay: "1986-03-01",
};
const DAYS = ["2026-12-04", "2026-12-05", "2026-12-06"];
const TODAY = "2026-12-06";

function balance(args: {
  intake: Record<string, number>;
  active?: Record<string, number>;
  profile?: typeof PROFILE | { sex: null; heightCm: null; birthDay: null };
}) {
  return computeEnergyBalance({
    dayKeys: DAYS,
    today: TODAY,
    intake: new Map(Object.entries(args.intake)),
    resting: new Map(),
    active: new Map(Object.entries(args.active ?? {})),
    weight: new Map(),
    seedWeightKg: 80,
    profile: args.profile ?? PROFILE,
  });
}

describe("energyBalanceGap", () => {
  it("names today, not active energy, when the only intake is today's", () => {
    // Active energy arrived on every day; the intake only today, which is
    // still running and so holds no balance yet.
    const b = balance({
      intake: { [TODAY]: 2400 },
      active: { "2026-12-04": 160, "2026-12-05": 161, [TODAY]: 90 },
    });
    expect(b.summary.daysWithBalance).toBe(0);
    expect(energyBalanceGap(b)).toBe("today");
  });

  it("names active energy when finished days with intake have none", () => {
    const b = balance({
      intake: { "2026-12-05": 2200, [TODAY]: 2400 },
      active: { "2026-12-04": 160 },
    });
    expect(energyBalanceGap(b)).toBe("active");
  });

  it("names the profile when no resting figure can be made", () => {
    const b = balance({
      intake: { "2026-12-05": 2200 },
      active: { "2026-12-05": 161 },
      profile: { sex: null, heightCm: null, birthDay: null },
    });
    expect(energyBalanceGap(b)).toBe("profile");
  });
});
