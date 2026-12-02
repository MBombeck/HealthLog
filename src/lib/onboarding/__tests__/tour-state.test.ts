import { describe, expect, it } from "vitest";

import {
  buildTourStops,
  currentStop,
  deriveProgress,
  initTourState,
  isTourFinished,
  nextStep,
  prevStep,
  skipTour,
  stepCounter,
  dropRedirectedStop,
  stopRouteRedirected,
} from "../tour-state";

const FULL_ORDER = [
  "dashboardOverview",
  "quickAdd",
  "insights",
  "export",
  "wrapUp",
];

describe("tour-state", () => {
  describe("buildTourStops()", () => {
    it("returns the five stops in order", () => {
      const stops = buildTourStops();
      expect(stops.map((s) => s.id)).toEqual(FULL_ORDER);
    });

    it("keeps all five with every module off: none stands on a module page", () => {
      const stops = buildTourStops({
        modules: {
          insights: false,
          coach: false,
          medications: false,
          labs: false,
          mood: false,
          cycle: false,
          achievements: false,
        },
      });
      expect(stops.map((s) => s.id)).toEqual(FULL_ORDER);
    });

    it("filterToStop narrows to a single stop", () => {
      const stops = buildTourStops({ filterToStop: "export" });
      expect(stops.map((s) => s.id)).toEqual(["export"]);
    });

    it("every stop carries a distinct, namespaced i18n title and body key", () => {
      for (const s of buildTourStops()) {
        expect(s.titleKey).toMatch(/^onboarding\.tour\.steps\./);
        expect(s.bodyKey).toMatch(/^onboarding\.tour\.steps\./);
        expect(s.titleKey).not.toBe(s.bodyKey);
      }
    });

    it("every cross-page stop declares a route; the wrap-up is centred + routeless", () => {
      for (const s of buildTourStops()) {
        if (s.id === "wrapUp") {
          expect(s.targetId).toBeNull();
          expect(s.route).toBeUndefined();
          expect(s.placement).toBe("center");
        } else {
          expect(typeof s.route).toBe("string");
          expect(s.targetId).toBeTruthy();
        }
      }
    });
  });

  describe("navigation", () => {
    it("starts at index 0 with outcome null", () => {
      const state = initTourState(buildTourStops());
      expect(state.index).toBe(0);
      expect(state.outcome).toBeNull();
      expect(currentStop(state)?.id).toBe("dashboardOverview");
    });

    it("resumes from a persisted stop id", () => {
      const state = initTourState(buildTourStops(), "export");
      expect(currentStop(state)?.id).toBe("export");
    });

    it("resumes a stop the tour no longer has at the stop that followed it", () => {
      const stops = buildTourStops();
      expect(currentStop(initTourState(stops, "labs"))?.id).toBe("insights");
      expect(currentStop(initTourState(stops, "integrations"))?.id).toBe(
        "export",
      );
      expect(currentStop(initTourState(stops, "achievements"))?.id).toBe(
        "wrapUp",
      );
    });

    it("starts over on an unknown resume id", () => {
      expect(initTourState(buildTourStops(), "nope").index).toBe(0);
      expect(initTourState(buildTourStops(), "constructor").index).toBe(0);
    });

    it("nextStep advances through the list", () => {
      let state = initTourState(buildTourStops());
      state = nextStep(state);
      expect(currentStop(state)?.id).toBe("quickAdd");
    });

    it("nextStep on the last step finishes with outcome=completed", () => {
      const stops = buildTourStops();
      let state = initTourState(stops);
      for (let i = 0; i < stops.length; i++) state = nextStep(state);
      expect(state.outcome).toBe("completed");
      expect(isTourFinished(state)).toBe(true);
      expect(currentStop(state)).toBeNull();
    });

    it("prevStep is pinned at index 0", () => {
      const state = initTourState(buildTourStops());
      expect(prevStep(state).index).toBe(0);
    });

    it("skipTour from any step finishes with outcome=skipped", () => {
      let state = initTourState(buildTourStops());
      state = nextStep(state);
      const skipped = skipTour(state);
      expect(skipped.outcome).toBe("skipped");
      expect(currentStop(skipped)).toBeNull();
    });
  });

  describe("stepCounter", () => {
    it("reports 1-based current and the resolved total", () => {
      const stops = buildTourStops();
      let state = initTourState(stops);
      expect(stepCounter(state)).toEqual({ current: 1, total: stops.length });
      state = nextStep(state);
      expect(stepCounter(state).current).toBe(2);
    });

    it("counts five", () => {
      expect(stepCounter(initTourState(buildTourStops())).total).toBe(5);
    });
  });

  describe("deriveProgress", () => {
    it("reports the current stop as the resume point while running", () => {
      let state = initTourState(buildTourStops());
      state = nextStep(state);
      state = nextStep(state);
      const p = deriveProgress(state);
      expect(p.lastStopId).toBe("insights");
      expect(p.status).toBe("in_progress");
      expect(p.completedStopIds).toEqual([
        "dashboardOverview",
        "quickAdd",
        "insights",
      ]);
    });

    it("marks completed with every stop reached and a null resume point", () => {
      const stops = buildTourStops();
      let state = initTourState(stops);
      for (let i = 0; i < stops.length; i++) state = nextStep(state);
      const p = deriveProgress(state);
      expect(p.status).toBe("completed");
      expect(p.lastStopId).toBeNull();
      expect(p.completedStopIds).toHaveLength(stops.length);
    });

    it("marks skipped", () => {
      let state = initTourState(buildTourStops());
      state = skipTour(state);
      expect(deriveProgress(state).status).toBe("skipped");
    });
  });
});

describe("a stop whose page sends the person elsewhere", () => {
  const coach = "/coach";

  it("is not redirected before the tour navigated for it", () => {
    expect(
      stopRouteRedirected({
        stopRoute: coach,
        pathname: "/insights",
        pushedFrom: null,
        arrived: false,
      }),
    ).toBe(false);
  });

  it("is not redirected while the navigation is still on its way", () => {
    expect(
      stopRouteRedirected({
        stopRoute: coach,
        pathname: "/insights",
        pushedFrom: "/insights",
        arrived: false,
      }),
    ).toBe(false);
  });

  it("is not redirected once it stands on its page", () => {
    expect(
      stopRouteRedirected({
        stopRoute: coach,
        pathname: coach,
        pushedFrom: "/insights",
        arrived: true,
      }),
    ).toBe(false);
  });

  it("is redirected when its page sent the person back to where they came from", () => {
    // The Coach page answers an unavailable Coach with a redirect to
    // /insights, the previous stop's page: /insights → /coach → /insights.
    expect(
      stopRouteRedirected({
        stopRoute: coach,
        pathname: "/insights",
        pushedFrom: "/insights",
        arrived: true,
      }),
    ).toBe(true);
  });

  it("is redirected when the navigation landed on a third page", () => {
    expect(
      stopRouteRedirected({
        stopRoute: coach,
        pathname: "/",
        pushedFrom: "/insights",
        arrived: false,
      }),
    ).toBe(true);
  });

  it("is dropped going forward: the next stop takes its place and Back never lands on it", () => {
    const steps = buildTourStops();
    const at = steps.findIndex((s) => s.id === "insights");
    const state = dropRedirectedStop(
      { index: at, steps, outcome: null },
      "forward",
    );
    expect(currentStop(state)?.id).toBe("export");
    expect(state.steps.map((s) => s.id)).not.toContain("insights");
    expect(currentStop(prevStep(state))?.id).toBe("quickAdd");
  });

  it("is dropped going back: the previous stop takes over", () => {
    const steps = buildTourStops();
    const at = steps.findIndex((s) => s.id === "insights");
    const state = dropRedirectedStop(
      { index: at, steps, outcome: null },
      "back",
    );
    expect(currentStop(state)?.id).toBe("quickAdd");
  });

  it("completes the tour when the dropped stop was the last one", () => {
    const steps = buildTourStops().slice(0, 3);
    const state = dropRedirectedStop(
      { index: 2, steps, outcome: null },
      "forward",
    );
    expect(state.outcome).toBe("completed");
  });
});
