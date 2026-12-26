/**
 * Choosing "application" as the unit (#2278): the form a new medication
 * starts on is "Oral", which no cream is, and the per-time units the choice
 * hides must not hold a later step.
 */
import { describe, expect, it } from "vitest";

import { doseChoice, formChoice } from "../dose-choice";
import { extractorToWizardPartial } from "../nl-bridge";
import { emptyWizardPayload, type WizardPayload } from "../wizard-payload";
import { stepBlocker } from "../wizard-step-gate";

const base = (patch: Partial<WizardPayload> = {}): WizardPayload => ({
  ...emptyWizardPayload(),
  name: "Test cream",
  ...patch,
});

describe("the unit application", () => {
  it("moves the preset Oral to the skin and keeps any other form", () => {
    expect(doseChoice(base(), "1", "applications").deliveryForm).toBe(
      "TOPICAL",
    );
    for (const deliveryForm of ["OTHER", "INJECTION", "TOPICAL"] as const) {
      const next = { ...base({ deliveryForm }) };
      expect({ ...next, ...doseChoice(next, "1", "applications") }).toEqual(
        expect.objectContaining({ deliveryForm }),
      );
    }
    expect(doseChoice(base(), "2", "tablets")).not.toHaveProperty(
      "deliveryForm",
    );
  });

  it("takes the skin back with the unit, unless it was chosen", () => {
    const cream = { ...base(), ...doseChoice(base(), "1", "applications") };
    const back = { ...cream, ...doseChoice(cream, "1", "tablets") };
    expect(back.deliveryForm).toBe("ORAL");
    // Chosen in the field, or stored so: it stays.
    const chosen = { ...cream, ...formChoice("TOPICAL") };
    const stored = base({ deliveryForm: "TOPICAL", doseUnit: "applications" });
    for (const held of [chosen, stored]) {
      expect({ ...held, ...doseChoice(held, "2", "g") }.deliveryForm).toBe(
        "TOPICAL",
      );
    }
    // Picked again after the way back, it is somebody's choice as well.
    const again = { ...back, ...formChoice("TOPICAL") };
    expect({ ...again, ...doseChoice(again, "2", "g") }.deliveryForm).toBe(
      "TOPICAL",
    );
  });

  it("clears the units per time it hides", () => {
    const held = base({ scheduleUnitsPerDose: "x", timesOfDay: ["08:00"] });
    expect(stepBlocker(held, 7)).not.toBeNull();
    const chosen = { ...held, ...doseChoice(held, "1", "applications") };
    expect(stepBlocker(chosen, 7)).toBeNull();
    // Changing the amount alone keeps what the person typed there.
    expect(doseChoice(held, "3", "tablets")).not.toHaveProperty(
      "scheduleUnitsPerDose",
    );
  });

  it("does the same for a dose read from a sentence", () => {
    const read = {
      name: "Test cream",
      dose: "1",
      doseUnit: "applications",
    } as const;
    expect(extractorToWizardPartial(read, base())).toMatchObject({
      doseAmount: "1",
      doseUnit: "applications",
      deliveryForm: "TOPICAL",
      scheduleUnitsPerDose: "",
    });
    expect(
      extractorToWizardPartial(read, base({ deliveryForm: "OTHER" })),
    ).not.toHaveProperty("deliveryForm");
  });

  it("keeps the amount a sentence leaves out, or takes one", () => {
    const read = { doseUnit: "applications" } as const;
    expect(extractorToWizardPartial(read, base()).doseAmount).toBe("1");
    expect(
      extractorToWizardPartial(read, base({ doseAmount: "2" })).doseAmount,
    ).toBe("2");
  });

  it("takes the skin back for a sentence that names another unit", () => {
    const cream = { ...base(), ...doseChoice(base(), "1", "applications") };
    expect(
      extractorToWizardPartial({ dose: "2", doseUnit: "tablets" }, cream),
    ).toMatchObject({ doseUnit: "tablets", deliveryForm: "ORAL" });
  });
});
