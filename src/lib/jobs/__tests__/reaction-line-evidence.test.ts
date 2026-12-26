/**
 * The arrival line's evidence names the health score's weakest pillar when
 * the score's own band leaves it unsaid: "79 (green)" alone over a red
 * blood pressure would hand the model an all-clear the data does not hold.
 */
import { describe, expect, it } from "vitest";

import {
  modelExclusionsFor,
  NO_MODEL_EXCLUSIONS,
} from "@/lib/ai/model-exclusions";
import { buildEvidence } from "@/lib/jobs/reaction-line-evidence";

const base = {
  topSignal: null,
  briefingLead: null,
};

describe("reaction-line evidence: the health score", () => {
  it("carries the pillar in a worse band beside the score", () => {
    const evidence = buildEvidence(
      "- New: a walk.",
      {
        ...base,
        score: {
          value: 79,
          // The wire band folds the red pillar in; the evidence names the
          // number's own band and the pillar beside it.
          band: "red",
          numberBand: "green",
          delta: null,
          composition: ["BLOOD_PRESSURE", "ACTIVITY", "SLEEP"],
          bandSetter: "BLOOD_PRESSURE",
          bandSetterBand: "red",
        },
      },
      NO_MODEL_EXCLUSIONS,
    );
    expect(evidence).toContain(
      "Health score: 79 (green; the BLOOD_PRESSURE area is red)",
    );
  });

  it("says nothing extra without a setter", () => {
    const evidence = buildEvidence(
      "- New: a walk.",
      {
        ...base,
        score: {
          value: 82,
          band: "green",
          delta: 2,
          composition: ["ACTIVITY", "SLEEP"],
          bandSetter: null,
          bandSetterBand: null,
        },
      },
      NO_MODEL_EXCLUSIONS,
    );
    expect(evidence).toContain(
      "Health score: 82 (green), +2 vs their baseline.",
    );
  });
});

describe("reaction-line evidence: what the person keeps from models", () => {
  it("drops the score and a leading signal about an excluded metric", () => {
    const evidence = buildEvidence(
      "- New: a walk.",
      {
        score: { value: 79, band: "green", delta: null, composition: [] },
        topSignal: {
          headline: "Weight 81.4 kg",
          delta: null,
          metric: "weight",
        },
        briefingLead: null,
      } as Parameters<typeof buildEvidence>[1],
      modelExclusionsFor(["weight"]),
    );
    expect(evidence).not.toContain("Health score");
    expect(evidence).not.toContain("81.4");
  });

  const digest = {
    score: {
      value: 79,
      band: "green",
      delta: null,
      composition: ["ACTIVITY", "SLEEP"],
    },
    topSignal: null,
    briefingLead: "Your weight is down 1.2 kg this month.",
  };

  it("drops the standing read once a measure is deselected: it may predate that", () => {
    const evidence = buildEvidence(
      "- New: a walk.",
      digest,
      modelExclusionsFor(["weight"]),
    );
    expect(evidence).toBe("- New: a walk.");
  });

  it("keeps the score and the standing read while only a module is off", () => {
    // Environment, glucose and workouts are no measure of the selection.
    const evidence = buildEvidence(
      "- New: a walk.",
      digest,
      modelExclusionsFor(["skin_temp", "daylight", "glucose", "workouts"]),
    );
    expect(evidence).toContain("Health score: 79 (green)");
    expect(evidence).toContain("1.2 kg");
  });
});
