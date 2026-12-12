/**
 * The illness course card keeps its data line: how many episodes the window
 * holds is a value, not an explanation, so it stays when explaining text is
 * cut.
 */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

import { I18nProvider } from "@/lib/i18n/context";

const state: { episodeCount: number } = { episodeCount: 3 };

vi.mock("../use-illness", () => ({
  useIllnessInsights: (_days: number, opts?: { enabled?: boolean }) =>
    opts?.enabled === false
      ? { data: undefined, isLoading: false, isError: false }
      : {
          data: {
            episodeCount: state.episodeCount,
            typicalRecoveryGapDays: null,
            gapDriverType: null,
          },
          isLoading: false,
          isError: false,
        },
}));

import { IllnessInsightsCard } from "../illness-insights-card";

function render(): string {
  return renderToStaticMarkup(
    <I18nProvider initialLocale="en">
      <IllnessInsightsCard />
    </I18nProvider>,
  );
}

describe("IllnessInsightsCard", () => {
  it("names the episode count of the window", () => {
    state.episodeCount = 3;
    expect(render()).toContain("You logged 3 episodes in this period.");
  });

  it("uses the singular for one episode", () => {
    state.episodeCount = 1;
    expect(render()).toContain("You logged 1 episode in this period.");
  });
});
