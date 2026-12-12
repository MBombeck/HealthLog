import { describe, it, expect, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

import { I18nProvider } from "@/lib/i18n/context";

/**
 * The Device scores pill. The page leads with a device's own recovery score
 * (WHOOP, Oura, Polar), whose summary type also counts HealthLog's stored
 * readiness, so the type is not in `RECOVERY_SUMMARY_TYPES`. An account
 * whose only recovery data is that device score still needs the pill; the
 * server says so through `hasDeviceRecovery`.
 */

vi.mock("next/navigation", () => ({
  usePathname: () => "/insights",
}));

vi.mock("sonner", () => ({ toast: { success: vi.fn() } }));

import { InsightsTabStrip } from "../insights-tab-strip";

const RECOVERY_HREF = 'href="/insights/recovery"';

function render(node: React.ReactNode) {
  return renderToStaticMarkup(
    <I18nProvider initialLocale="en">{node}</I18nProvider>,
  );
}

const empty = {
  summaries: {},
  hasMood: false,
  hasMedication: false,
  hasWorkouts: false,
  hasNutrients: false,
};

describe("<InsightsTabStrip> Device scores gate", () => {
  it("shows the pill for an account with only a device recovery score", () => {
    const html = render(
      <InsightsTabStrip availability={empty} hasDeviceRecovery={true} />,
    );
    expect(html).toContain(RECOVERY_HREF);
  });

  it("hides the pill with neither a device score nor another recovery type", () => {
    const html = render(
      <InsightsTabStrip availability={empty} hasDeviceRecovery={false} />,
    );
    expect(html).not.toContain(RECOVERY_HREF);
  });

  it("shows the pill for another recovery type without a device score", () => {
    const html = render(
      <InsightsTabStrip
        availability={{ ...empty, summaries: { ANS_CHARGE: { count: 3 } } }}
      />,
    );
    expect(html).toContain(RECOVERY_HREF);
  });

  it("hides the pill while the recovery module is off", () => {
    const html = render(
      <InsightsTabStrip
        availability={empty}
        hasDeviceRecovery={true}
        modules={{ recovery: false }}
      />,
    );
    expect(html).not.toContain(RECOVERY_HREF);
  });
});
