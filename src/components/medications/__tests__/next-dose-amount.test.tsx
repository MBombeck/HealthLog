import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

import {
  NextDoseAmount,
  OtherDoseAmount,
} from "@/components/medications/card-parts/next-dose-amount";
import { I18nProvider } from "@/lib/i18n/context";
import type { SlotDose } from "@/lib/medications/slot-dose-text";

const usual: SlotDose = {
  dose: "100 mg",
  units: 1,
  unit: null,
  differs: false,
  ambiguous: false,
};

const inLine = (slotDose: SlotDose) =>
  renderToStaticMarkup(
    <I18nProvider initialLocale="en">
      <NextDoseAmount slotDose={slotDose} schedules={[{ dose: "100 mg" }]} />
    </I18nProvider>,
  );
const ownLine = (slotDose: SlotDose) =>
  renderToStaticMarkup(
    <I18nProvider initialLocale="en">
      <OtherDoseAmount slotDose={slotDose} />
    </I18nProvider>,
  );

describe("the amount of a card's next dose", () => {
  it("leaves the usual amount to the chip on a phone", () => {
    expect(inLine(usual)).toMatch(/class="[^"]*\bhidden\b[^"]*">, 100/);
    expect(ownLine(usual)).toBe("");
  });

  it.each([
    ["another amount", { ...usual, dose: "50 mg", differs: true }, /50/],
    [
      "an amount two plans disagree about",
      { ...usual, dose: null, units: null, differs: true, ambiguous: true },
      /plan/i,
    ],
  ])("says %s once, on every width", (_name, slotDose, text) => {
    expect(inLine(slotDose)).toBe("");
    expect(ownLine(slotDose)).toMatch(text);
    expect(ownLine(slotDose)).not.toMatch(/\bhidden\b/);
  });
});
