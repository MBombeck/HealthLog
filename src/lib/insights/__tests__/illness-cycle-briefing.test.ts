import { describe, it, expect, vi, beforeEach } from "vitest";

const buildIllnessSnapshotBlock = vi.fn();
const buildCycleSnapshotBlock = vi.fn();
const isCycleAvailableForUser = vi.fn();

vi.mock("@/lib/ai/coach/illness-snapshot", () => ({
  buildIllnessSnapshotBlock: (...a: unknown[]) =>
    buildIllnessSnapshotBlock(...a),
}));
vi.mock("@/lib/ai/coach/cycle-snapshot", () => ({
  buildCycleSnapshotBlock: (...a: unknown[]) => buildCycleSnapshotBlock(...a),
}));
vi.mock("@/lib/cycle/gate", () => ({
  isCycleAvailableForUser: (...a: unknown[]) => isCycleAvailableForUser(...a),
}));

import {
  extractNumbers,
  findUngroundedBriefingNumbers,
} from "@/lib/ai/briefing-grounding";
import type { SignalOfDay } from "@/lib/insights/features";
import {
  buildBriefingIllnessCycleContext,
  buildBriefingIllnessCyclePrompt,
} from "@/lib/insights/illness-cycle-briefing";

beforeEach(() => {
  vi.clearAllMocks();
  isCycleAvailableForUser.mockResolvedValue(false);
  buildIllnessSnapshotBlock.mockResolvedValue(null);
  buildCycleSnapshotBlock.mockResolvedValue(null);
});

describe("buildBriefingIllnessCycleContext", () => {
  it("returns null when neither module surfaces anything", async () => {
    const ctx = await buildBriefingIllnessCycleContext("u1", null, "UTC");
    expect(ctx).toBeNull();
    // Cycle disabled → cycle builder never queried.
    expect(buildCycleSnapshotBlock).not.toHaveBeenCalled();
  });

  it("skips the cycle builder when the module is off but keeps illness", async () => {
    buildIllnessSnapshotBlock.mockResolvedValue({
      restMode: true,
      active: [
        { label: "Flu", type: "ACUTE", lifecycle: "ACTIVE", onsetAt: "x" },
      ],
      recentResolved: [],
    });
    const ctx = await buildBriefingIllnessCycleContext("u1", null, "UTC");
    expect(ctx).not.toBeNull();
    expect(ctx?.illness?.restMode).toBe(true);
    expect(ctx?.cycle).toBeNull();
    expect(buildCycleSnapshotBlock).not.toHaveBeenCalled();
  });

  it("queries the cycle builder when the module is on", async () => {
    isCycleAvailableForUser.mockResolvedValue(true);
    buildCycleSnapshotBlock.mockResolvedValue({
      phase: "LUTEAL",
      dayOfCycle: 22,
      goal: "GENERAL",
      cyclesObserved: 3,
      nextEvent: null,
      phaseInsight: null,
    });
    const ctx = await buildBriefingIllnessCycleContext("u1", "FEMALE", "UTC");
    expect(ctx?.cycle?.phase).toBe("LUTEAL");
  });
});

describe("buildBriefingIllnessCyclePrompt", () => {
  it("emits a Rest Mode line for an active illness", () => {
    const out = buildBriefingIllnessCyclePrompt(
      {
        illness: {
          restMode: true,
          active: [
            { label: "Flu", type: "ACUTE", lifecycle: "ACTIVE", onsetAt: "x" },
          ],
          recentResolved: [],
        },
        cycle: null,
      },
      "en",
    );
    expect(out).toContain("Rest Mode");
    expect(out).toContain("Flu");
    expect(out).toContain("SYSTEM CONTEXT");
  });

  it("names a chronic-only condition as context, not Rest Mode (#1216)", () => {
    const out = buildBriefingIllnessCyclePrompt(
      {
        illness: {
          restMode: false,
          active: [
            {
              label: "Sleep apnoea",
              type: "CHRONIC",
              lifecycle: "CHRONIC_ONGOING",
              onsetAt: "x",
            },
          ],
          recentResolved: [],
        },
        cycle: null,
      },
      "en",
    );
    expect(out).toContain("Sleep apnoea");
    expect(out).toContain("chronic condition");
    expect(out).not.toContain("The user is in Rest Mode");
    expect(out).not.toContain("measure more often");
  });

  it("emits a cycle day/phase line", () => {
    const out = buildBriefingIllnessCyclePrompt(
      {
        illness: null,
        cycle: {
          phase: "FOLLICULAR",
          dayOfCycle: 5,
          goal: "GENERAL",
          cyclesObserved: 2,
          nextEvent: null,
          upcoming: [],
          phaseInsight: null,
          pregnancy: null,
        },
      },
      "en",
    );
    expect(out).toContain("day 5");
    expect(out).toContain("FOLLICULAR");
    expect(out).toContain("never causal");
  });

  it("says a pregnancy when it is all the cycle block carries", () => {
    const cycle = {
      phase: null,
      dayOfCycle: null,
      goal: "GENERAL",
      cyclesObserved: 0,
      nextEvent: null,
      upcoming: [],
      phaseInsight: null,
      pregnancy: {
        state: "PREGNANT" as const,
        gestationalWeeks: 17,
        gestationalDays: 2,
        dueDate: "2026-09-01",
        deliveryDate: null,
        postpartumWeek: null,
      },
    };
    const out = buildBriefingIllnessCyclePrompt({ illness: null, cycle }, "en");
    expect(out).toContain("The person is pregnant.");
  });

  it.each([
    ["PREGNANT", "en"],
    ["PREGNANT", "de"],
    ["POSTPARTUM", "en"],
    ["POSTPARTUM", "de"],
  ] as const)(
    "hands the model no %s number the grounding gate sends back (%s)",
    (state, locale) => {
      const prompt = buildBriefingIllnessCyclePrompt(
        {
          illness: null,
          cycle: {
            phase: null,
            dayOfCycle: null,
            goal: "GENERAL",
            cyclesObserved: 0,
            nextEvent: null,
            upcoming: [],
            phaseInsight: null,
            pregnancy: {
              state,
              gestationalWeeks: state === "PREGNANT" ? 24 : null,
              gestationalDays: state === "PREGNANT" ? 2 : null,
              dueDate: "2026-09-01",
              deliveryDate: null,
              postpartumWeek: state === "POSTPARTUM" ? 5 : null,
            },
          },
        },
        locale,
      );
      expect(prompt).not.toBe("");
      const signal = { latest: 72.4, avg30: 71.9 } as unknown as SignalOfDay;
      // The model may repeat whatever the block says.
      expect(
        findUngroundedBriefingNumbers({ paragraph: prompt }, [signal]),
      ).toEqual([]);
      expect(extractNumbers(prompt)).toEqual([]);
    },
  );

  it("returns the empty string when there is nothing to say", () => {
    const out = buildBriefingIllnessCyclePrompt(
      {
        illness: { restMode: false, active: [], recentResolved: [] },
        cycle: null,
      },
      "en",
    );
    expect(out).toBe("");
  });

  it("localises to German", () => {
    const out = buildBriefingIllnessCyclePrompt(
      {
        illness: null,
        cycle: {
          phase: "LUTEAL",
          dayOfCycle: 20,
          goal: "GENERAL",
          cyclesObserved: 4,
          nextEvent: null,
          upcoming: [],
          phaseInsight: null,
          pregnancy: null,
        },
      },
      "de",
    );
    expect(out).toContain("Zyklus");
    expect(out).toContain("Tag 20");
  });
});
