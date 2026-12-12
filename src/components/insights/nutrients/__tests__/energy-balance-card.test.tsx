import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

import { I18nProvider } from "@/lib/i18n/context";
import { computeEnergyBalance } from "@/lib/nutrients/energy-balance";
import type { EnergyBalance } from "@/lib/nutrients/energy-balance";

const state = vi.hoisted(() => ({ data: null as unknown }));

vi.mock("@tanstack/react-query", () => ({
  useQuery: () => ({
    data: state.data,
    isLoading: false,
    isError: false,
    refetch: () => undefined,
  }),
}));

import { EnergyBalanceCard } from "../energy-balance-card";
import en from "../../../../../messages/en.json";

const TODAY = "2026-12-06";

function balance(args: {
  intake: Record<string, number>;
  active: Record<string, number>;
}): EnergyBalance {
  return computeEnergyBalance({
    dayKeys: ["2026-12-04", "2026-12-05", TODAY],
    today: TODAY,
    intake: new Map(Object.entries(args.intake)),
    resting: new Map(),
    active: new Map(Object.entries(args.active)),
    weight: new Map(),
    seedWeightKg: 80,
    profile: { sex: "MALE", heightCm: 180, birthDay: "1986-03-01" },
  });
}

function render(data: EnergyBalance) {
  state.data = data;
  return renderToStaticMarkup(
    <I18nProvider initialLocale="en">
      <EnergyBalanceCard range={30} />
    </I18nProvider>,
  );
}

const text = en.nutrients.energyBalance;

describe("EnergyBalanceCard without a balance", () => {
  it("does not blame active energy when the only intake is today's", () => {
    // Active energy arrived every day; meals only today, which is running.
    const html = render(
      balance({
        intake: { [TODAY]: 2400 },
        active: { "2026-12-04": 160, "2026-12-05": 161, [TODAY]: 90 },
      }),
    );
    expect(html).toContain(text.needsFinishedDay);
    expect(html).not.toContain(text.needsExpenditure);
  });

  it("names active energy when a finished day with intake has none", () => {
    const html = render(
      balance({ intake: { "2026-12-05": 2200 }, active: {} }),
    );
    expect(html).toContain(text.needsExpenditure);
  });
});
