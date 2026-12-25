import { restingPulseRange } from "@/lib/insights/derived/norms";

/** How far past the band the amber wing reaches, in bpm. */
export const RESTING_PULSE_WING = 5;

export interface RestingPulseTarget {
  greenMin: number;
  greenMax: number;
  orangeMin: number;
  orangeMax: number;
  /**
   * From here up to `greenMin` a value is unremarkable: no warning tone, and
   * it counts as a day in range. Absent on a person's own target, whose lower
   * edge is the one they set.
   */
  unremarkableMin?: number;
  source: string;
}

export interface PulseTargetClassification {
  category: string;
  color: string;
  severity: "info" | "normal" | "warning" | "danger";
}

/**
 * The resting-pulse band of a person without a target of their own: the
 * normal range for their age (`restingPulseRange`: adults 60 to 100, a child
 * the row of the age table).
 */
export function defaultRestingPulseTarget(
  ageYears: number | null,
): RestingPulseTarget {
  const { low, high, unremarkableLow } = restingPulseRange(ageYears);
  const child = ageYears != null && ageYears < 18;
  return {
    greenMin: low,
    greenMax: high,
    orangeMin: (unremarkableLow ?? low) - RESTING_PULSE_WING,
    orangeMax: high + RESTING_PULSE_WING,
    ...(unremarkableLow === undefined
      ? {}
      : { unremarkableMin: unremarkableLow }),
    source: child ? "Fleming et al. 2011" : "AHA 2024",
  };
}

export function classifyPulseByTarget(
  bpm: number,
  target: RestingPulseTarget,
): PulseTargetClassification {
  if (bpm < target.orangeMin) {
    return {
      category: "Significantly low",
      color: "var(--info)",
      severity: "info",
    };
  }
  if (bpm < (target.unremarkableMin ?? target.greenMin)) {
    return {
      category: "Slightly low",
      color: "var(--warning)",
      severity: "warning",
    };
  }
  if (bpm < target.greenMin) {
    return {
      category: "Normal",
      color: "var(--success)",
      severity: "normal",
    };
  }
  if (bpm <= target.greenMax) {
    return {
      category: "On target",
      color: "var(--success)",
      severity: "normal",
    };
  }
  if (bpm <= target.orangeMax) {
    return {
      category: "Slightly elevated",
      color: "var(--warning)",
      severity: "warning",
    };
  }
  return {
    category: "Significantly elevated",
    color: "var(--destructive)",
    severity: "danger",
  };
}

/**
 * Whether a resting day sits in the resting band, its unremarkable low side
 * included: the one judgement of a resting-pulse value, shared by the pulse
 * assessment and the pulse badges.
 */
export function isRestingPulseInTarget(
  bpm: number,
  target: Pick<RestingPulseTarget, "greenMin" | "greenMax" | "unremarkableMin">,
): boolean {
  return (
    bpm >= (target.unremarkableMin ?? target.greenMin) && bpm <= target.greenMax
  );
}
