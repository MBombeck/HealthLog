import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * A step slug the flow does not know (a retired one, from a tab left open
 * across an update) goes back to the front door instead of a 404.
 */

const redirectMock = vi.fn((href: string) => {
  throw new Error(`__redirect__:${href}`);
});

vi.mock("next/navigation", () => ({
  redirect: (href: string) => redirectMock(href),
}));

const loadMock = vi.fn();
vi.mock("@/lib/onboarding/load-flow-state", () => ({
  loadOnboardingFlowState: () => loadMock(),
}));

import OnboardingStepPage from "../page";

beforeEach(() => {
  redirectMock.mockClear();
  loadMock.mockReset();
});

describe("/onboarding/[step]", () => {
  it.each(["imports", "measurement", "insights", "nope"])(
    "redirects the unknown slug %s to /onboarding",
    async (step) => {
      await expect(
        OnboardingStepPage({ params: Promise.resolve({ step }) }),
      ).rejects.toThrow("__redirect__:/onboarding");
      expect(redirectMock).toHaveBeenCalledWith("/onboarding");
      expect(loadMock).not.toHaveBeenCalled();
    },
  );
});
