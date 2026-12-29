import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

import { NextDoseAmount } from "@/components/medications/card-parts/next-dose-amount";
import { I18nProvider } from "@/lib/i18n/context";
import type { SlotDose } from "@/lib/medications/slot-dose-text";

const usual: SlotDose = {
  dose: "100 mg",
  units: 1,
  unit: null,
  differs: false,
  ambiguous: false,
};

const render = (slotDose: SlotDose) =>
  renderToStaticMarkup(
    <I18nProvider initialLocale="en">
      <NextDoseAmount slotDose={slotDose} schedules={[{ dose: "100 mg" }]} />
    </I18nProvider>,
  );

describe("<NextDoseAmount>", () => {
  it("leaves the usual amount to the chip on a phone", () => {
    expect(render(usual)).toMatch(/class="[^"]*\bhidden\b[^"]*">, 100/);
  });

  it.each([
    ["another amount", { ...usual, dose: "50 mg", differs: true }, /50/],
    [
      "an amount two plans disagree about",
      { ...usual, dose: null, units: null, ambiguous: true },
      /plan/i,
    ],
  ])("says %s on every width", (_name, slotDose, text) => {
    const html = render(slotDose);
    expect(html).toMatch(text);
    expect(html).not.toMatch(/\bhidden\b/);
  });
});
