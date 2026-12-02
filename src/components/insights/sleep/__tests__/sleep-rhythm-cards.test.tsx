import { describe, it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { I18nProvider } from "@/lib/i18n/context";
import { SleepDebtCard } from "../sleep-debt-card";
import { ChronotypeCard } from "../chronotype-card";
import type { SleepDebtDto, ChronotypeDto } from "../use-sleep-rhythm";

/**
 * v1.17.0 — sleep-debt + chronotype card rendering, with a focus on the calm
 * NOT-YET-READY states (partial / learning): both must show a "still learning"
 * nudge and NEVER assert a debt total or a chronotype band off thin data.
 */
function render(node: React.ReactNode, locale: "en" | "de" = "en") {
  return renderToStaticMarkup(
    <I18nProvider initialLocale={locale}>{node}</I18nProvider>,
  );
}

const PARTIAL_DEBT: SleepDebtDto = {
  state: "partial",
  debtMinutes: 0,
  needMinutes: 420,
  nightsCounted: 3,
  windowNights: 5,
  nightsUntilReady: 1,
  source: "COMPUTED",
};

const READY_DEBT: SleepDebtDto = {
  state: "ready",
  debtMinutes: 60,
  needMinutes: 420,
  nightsCounted: 5,
  windowNights: 5,
  nightsUntilReady: 0,
  source: "COMPUTED",
};

const LEARNING_CHRONO: ChronotypeDto = {
  state: "learning",
  msfMinutes: null,
  msfScMinutes: null,
  band: null,
  socialJetlagMinutes: null,
  freeNightsCounted: 1,
  workNightsCounted: 5,
  freeNightsUntilReady: 2,
};

const READY_CHRONO: ChronotypeDto = {
  state: "ready",
  msfMinutes: 4 * 60 + 30, // 04:30
  msfScMinutes: 4 * 60, // 04:00
  band: "intermediate",
  socialJetlagMinutes: 75,
  freeNightsCounted: 6,
  workNightsCounted: 14,
  freeNightsUntilReady: 0,
};

describe("<SleepDebtCard>", () => {
  it("shows the learning nudge in the partial state, not a debt total", () => {
    const html = render(<SleepDebtCard debt={PARTIAL_DEBT} />);
    expect(html).toContain("Still learning your sleep");
    expect(html).toContain("3 nights");
    // No asserted "short" figure while partial.
    expect(html).not.toContain("short");
  });

  it("asserts the running debt balance in the ready state", () => {
    const html = render(<SleepDebtCard debt={READY_DEBT} />);
    // 60 min = 1h 0m short — the small, recovering balance a normal sleeper sees.
    expect(html).toContain("1h 0m short");
    expect(html).toContain("5 nights");
  });

  it("inherits the standard Card rhythm (no compact override)", () => {
    const partial = render(<SleepDebtCard debt={PARTIAL_DEBT} />);
    const ready = render(<SleepDebtCard debt={READY_DEBT} />);
    for (const html of [partial, ready]) {
      expect(html).not.toContain("gap-2 py-4 md:gap-2 md:py-4");
      expect(html).toContain("md:py-6");
      // Header rides the canonical TileHeader (foreground icon), never a
      // hand-rolled accent-coloured row or the raw Dracula cyan.
      expect(html).toContain('data-slot="tile-header"');
      expect(html).not.toContain("text-info");
      expect(html).not.toContain("text-dracula-cyan");
    }
  });

  it("shows the caught-up state at zero debt", () => {
    const html = render(
      <SleepDebtCard debt={{ ...READY_DEBT, debtMinutes: 0 }} />,
    );
    expect(html).toContain("All caught up");
  });
});

describe("<ChronotypeCard>", () => {
  it("shows the learning state and asserts NO band off thin data", () => {
    const html = render(<ChronotypeCard chronotype={LEARNING_CHRONO} />);
    expect(html).toContain("Still learning your rhythm");
    expect(html).toContain("1 of 3 free nights");
    // No band label leaks in the learning state — none of the five MCTQ
    // class labels appears.
    expect(html).not.toContain("Intermediate type");
    expect(html).not.toContain("Morning type");
    expect(html).not.toContain("Evening type");
  });

  it("shows the band + mid-sleep clock in the ready state", () => {
    const html = render(<ChronotypeCard chronotype={READY_CHRONO} />);
    expect(html).toContain("Intermediate type");
    expect(html).toContain("04:30");
  });

  it("v1.19.0 — renders the band as the bold primary value, uniform with the debt tile", () => {
    const html = render(<ChronotypeCard chronotype={READY_CHRONO} />);
    // The band is the primary value at the SAME text-2xl scale the debt tile
    // uses for its hours figure; the natural-midpoint clock is the secondary
    // line. The retired top-right corner readout is gone.
    expect(html).not.toContain('data-slot="chronotype-corner"');
    expect(html).toContain('data-slot="chronotype-band"');
    expect(html).toContain("Intermediate type");
    expect(html).toContain("text-2xl");
  });

  it("renders the canonical TileHeader, never the raw Dracula cyan", () => {
    const learning = render(<ChronotypeCard chronotype={LEARNING_CHRONO} />);
    const ready = render(<ChronotypeCard chronotype={READY_CHRONO} />);
    for (const html of [learning, ready]) {
      expect(html).toContain('data-slot="tile-header"');
      expect(html).not.toContain("text-info");
      expect(html).not.toContain("text-dracula-cyan");
    }
  });

  it("keeps social jetlag + MSFsc behind the advanced disclosure (collapsed by default)", () => {
    const html = render(<ChronotypeCard chronotype={READY_CHRONO} />);
    // The toggle is present, the advanced detail is not rendered until opened.
    expect(html).toContain("Advanced");
    expect(html).not.toContain("social jetlag");
    expect(html).not.toContain("Corrected mid-sleep");
  });
});

describe("SleepDebtCard with a device's own debt", () => {
  const WHOOP_DEBT: SleepDebtDto = {
    state: "ready",
    debtMinutes: 65,
    needMinutes: 505,
    nightsCounted: 1,
    windowNights: 1,
    nightsUntilReady: 0,
    source: "WHOOP",
  };

  it("shows the device's figure and names the device where the window stood", () => {
    const html = render(<SleepDebtCard debt={WHOOP_DEBT} />);
    expect(html).toContain("1h 5m short");
    expect(html).toContain("WHOOP");
    // The balance's own wording does not describe a device's figure.
    expect(html).not.toContain("Outstanding balance");
    expect(html).not.toContain("HealthLog&#x27;s own estimate");
  });

  it("keeps the card's anatomy: one figure, one muted line", () => {
    const device = render(<SleepDebtCard debt={WHOOP_DEBT} />);
    const computed = render(<SleepDebtCard debt={READY_DEBT} />);
    const shape = (html: string) => ({
      figures: html.split("text-2xl").length - 1,
      metaLines: html.split("text-muted-foreground text-xs").length - 1,
    });
    expect(shape(device)).toEqual(shape(computed));
  });

  it("reads a settled device debt as caught up", () => {
    const html = render(
      <SleepDebtCard debt={{ ...WHOOP_DEBT, debtMinutes: 0 }} />,
    );
    expect(html).toContain("All caught up");
    expect(html).toContain("WHOOP");
  });
});
