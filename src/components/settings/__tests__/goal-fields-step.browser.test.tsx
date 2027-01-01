/**
 * A goal field accepts every value on its unit's grid, in both goals forms.
 *
 * The managed-record goals form rendered its fields with no `step` and no
 * `min`, so the browser assumed a step of 1 anchored at the seeded value: a
 * child's height-derived weight band seeded 36.26 kg and the browser refused
 * 36.2, offering 35.26 and 36.26 instead. The seed itself was the raw band,
 * 18.5 × h² and 24.9 × h², printed as 36.26 / 48.804, and on the user's own
 * record as 75.381239999999. Both forms now render the same field: the seed
 * reads at the unit's precision and the grid is the unit's own.
 *
 * Runs in a real browser because the refusal is the browser's own
 * constraint validation, which a server render or a DOM shim does not prove.
 */
import { describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";

import { renderWithApp } from "../../../../tests/browser/render";
import { stubFetch } from "../../../../tests/browser/fetch-stub";
import { ThresholdsSettingsForm } from "../managed-record/thresholds-form";
import { ThresholdsEditorSection } from "../thresholds-editor-section";

/** The WHO band for a 140 cm record, unrounded as the server sends it. */
const CHILD_BAND = { greenMin: 18.5 * 1.4 ** 2, greenMax: 24.9 * 1.4 ** 2 };

function input(selector: string): HTMLInputElement {
  return document.querySelector<HTMLInputElement>(selector)!;
}

async function fill(selector: string, value: string): Promise<void> {
  await page.elementLocator(input(selector)).fill(value);
}

describe("managed-record goals form", () => {
  async function renderManaged(onSave = vi.fn()) {
    await renderWithApp(
      <ThresholdsSettingsForm
        settings={{
          overrides: {},
          effective: { WEIGHT: { range: CHILD_BAND } },
        }}
        disabled={false}
        onSave={onSave}
        saveLabel="Save"
      />,
    );
    return onSave;
  }

  it("seeds the height-derived band at the unit's precision", async () => {
    await renderManaged();
    expect(input("#managed-threshold-minimum").value).toBe("36.3");
    expect(input("#managed-threshold-maximum").value).toBe("48.8");
  });

  it("accepts a value with a decimal and saves it", async () => {
    const onSave = await renderManaged();
    await fill("#managed-threshold-minimum", "36.2");
    expect(input("#managed-threshold-minimum").validity.valid).toBe(true);

    input("#managed-threshold-minimum").form!.requestSubmit();
    await expect.poll(() => onSave.mock.calls.length).toBe(1);
    expect(onSave.mock.calls[0][0]).toEqual({
      overrides: { WEIGHT: { min: 36.2, max: 48.8 } },
    });
  });

  it("puts the grid on the unit, not on the seed", async () => {
    await renderManaged();
    // Off the 0.1 kg grid: refused, and the neighbours the browser names
    // are 36.2 and 36.3, not 35.26 and 36.26.
    await fill("#managed-threshold-minimum", "36.21");
    expect(input("#managed-threshold-minimum").validity.stepMismatch).toBe(
      true,
    );
    expect(input("#managed-threshold-minimum").step).toBe("0.1");
    expect(input("#managed-threshold-minimum").min).toBe("1");
  });
});

describe("a metric without a default, as on a child's record", () => {
  it("starts empty and refuses to save until both ends are typed", async () => {
    const onSave = vi.fn();
    await renderWithApp(
      <ThresholdsSettingsForm
        settings={{ overrides: {}, effective: { WEIGHT: { range: null } } }}
        disabled={false}
        onSave={onSave}
        saveLabel="Save"
      />,
    );
    expect(input("#managed-threshold-minimum").value).toBe("");
    expect(input("#managed-threshold-maximum").value).toBe("");
    input("#managed-threshold-minimum").form!.requestSubmit();
    expect(onSave).not.toHaveBeenCalled();
  });

  it("starts empty on the goals card too", async () => {
    stubFetch().on("GET", "/api/user/thresholds", {
      data: {
        effective: {
          WEIGHT: {
            range: null,
            isOverride: false,
            default: null,
            bounds: { min: 1, max: 300, unit: "kg" },
          },
        },
        overrides: {},
      },
    });
    const { screen } = await renderWithApp(
      <ThresholdsEditorSection id="thresholds" />,
    );
    await expect
      .poll(() => document.querySelector("#override-WEIGHT"))
      .not.toBeNull();
    await screen.getByRole("switch", { name: /weight/i }).click();
    await expect
      .poll(() => document.querySelector("#min-WEIGHT"))
      .not.toBeNull();
    expect(input("#min-WEIGHT").value).toBe("");
    expect(input("#max-WEIGHT").value).toBe("");
  });
});

describe("a step goal off the whole hundreds", () => {
  it("is valid as stored and saves unchanged", async () => {
    const onSave = vi.fn();
    await renderWithApp(
      <ThresholdsSettingsForm
        settings={{
          overrides: { ACTIVITY_STEPS: { min: 8050, max: 12345 } },
          effective: {},
        }}
        disabled={false}
        onSave={onSave}
        saveLabel="Save"
      />,
    );
    await page
      .elementLocator(input("#managed-threshold-metric"))
      .selectOptions("ACTIVITY_STEPS");
    await expect
      .poll(() => input("#managed-threshold-minimum").value)
      .toBe("8050");
    expect(input("#managed-threshold-minimum").validity.valid).toBe(true);
    expect(input("#managed-threshold-maximum").validity.valid).toBe(true);

    input("#managed-threshold-minimum").form!.requestSubmit();
    await expect.poll(() => onSave.mock.calls.length).toBe(1);
    expect(onSave.mock.calls[0][0]).toEqual({
      overrides: { ACTIVITY_STEPS: { min: 8050, max: 12345 } },
    });
  });
});

describe("goals card on the user's own record", () => {
  it("seeds the band rounded and accepts 75.4", async () => {
    stubFetch().on("GET", "/api/user/thresholds", {
      data: {
        effective: {
          WEIGHT: {
            range: { greenMin: 56.006, greenMax: 75.381239999999 },
            isOverride: false,
            default: { greenMin: 56.006, greenMax: 75.381239999999 },
            bounds: { min: 1, max: 300, unit: "kg" },
          },
        },
        overrides: {},
      },
    });
    const { screen } = await renderWithApp(
      <ThresholdsEditorSection id="thresholds" />,
    );
    await expect
      .poll(() => document.querySelector("#override-WEIGHT"))
      .not.toBeNull();
    await screen.getByRole("switch", { name: /weight/i }).click();
    await expect
      .poll(() => document.querySelector("#max-WEIGHT"))
      .not.toBeNull();

    expect(input("#min-WEIGHT").value).toBe("56");
    expect(input("#max-WEIGHT").value).toBe("75.4");
    expect(input("#max-WEIGHT").validity.valid).toBe(true);

    await fill("#max-WEIGHT", "75.4");
    expect(input("#max-WEIGHT").validity.valid).toBe(true);
    await fill("#max-WEIGHT", "75.38");
    expect(input("#max-WEIGHT").validity.stepMismatch).toBe(true);
  });
});
