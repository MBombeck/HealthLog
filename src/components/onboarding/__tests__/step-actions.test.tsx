/**
 * The setup screens' pair is laid out by `ActionPair`, like every dialog's
 * and sheet's, not by a grid of its own.
 */
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

import { StepActions } from "../step-actions";

describe("StepActions", () => {
  it("renders the pair through ActionPair, the secondary first", () => {
    const html = renderToStaticMarkup(
      <StepActions
        secondary={{ label: "Skip", onClick: () => {} }}
        primary={{ label: "Continue", onClick: () => {} }}
      />,
    );
    expect(html).toContain('data-slot="action-pair"');
    expect(html.indexOf("Skip")).toBeLessThan(html.indexOf("Continue"));
    expect(html).toContain('data-slot="onboarding-skip"');
    expect(html).toContain('data-slot="onboarding-next"');
    expect(html).toContain('data-variant="neutral"');
  });

  it("renders nothing without an action", () => {
    expect(renderToStaticMarkup(<StepActions />)).toBe("");
  });
});
