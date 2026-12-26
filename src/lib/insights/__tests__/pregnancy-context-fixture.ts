import type { BriefingIllnessCycleContext } from "@/lib/insights/illness-cycle-briefing";

/** The briefing's context of an account whose only cycle fact is `state`. */
export function pregnancyContext(
  state: "PREGNANT" | "POSTPARTUM",
): BriefingIllnessCycleContext {
  const pregnant = state === "PREGNANT";
  return {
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
        gestationalWeeks: pregnant ? 24 : null,
        gestationalDays: pregnant ? 2 : null,
        dueDate: pregnant ? "2026-09-01" : null,
        deliveryDate: pregnant ? null : "2026-05-01",
        postpartumWeek: pregnant ? null : 5,
      },
    },
  };
}
