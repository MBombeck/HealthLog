import { expect, it } from "vitest";

import { stubFetch } from "../../../../../tests/browser/fetch-stub";
import { renderWithApp } from "../../../../../tests/browser/render";
import { CompositionSection } from "../composition-section";

const entry = (code: string, label: string) => ({
  code,
  label,
  unit: "mg",
  labelKey: `nutrients.names.${code}`,
  syncable: true,
  ingredient: true,
  inputUnits: [{ unit: "mg", factorToCanonical: 1 }],
  upperLimit: null,
});

it("lists the ingredients by name and keeps the stored one chosen", async () => {
  stubFetch().on("GET", "/api/nutrients/catalog", {
    data: {
      entries: [
        entry("vitamin_b12", "Vitamin B12"),
        entry("vitamin_b6", "Vitamin B6"),
        entry("zinc", "Zink"),
        entry("iron", "Eisen"),
      ],
    },
  });
  const { screen } = await renderWithApp(
    <CompositionSection
      medicationId="med-1"
      canEdit
      ownRecord
      ingredients={[
        {
          nutrient: "zinc",
          labelKey: "nutrients.names.zinc",
          label: "Zink",
          amountPerUnit: 5,
          unit: "mg",
          enteredAmount: null,
          enteredUnit: null,
        },
      ]}
    />,
    { locale: "de" },
  );
  await screen.getByRole("button", { name: "Bearbeiten" }).click();

  const choice = screen.getByLabelText("Nährstoff");
  await expect.element(choice).toHaveValue("zinc");
  await expect
    .poll(() =>
      Array.from(
        (choice.element() as HTMLSelectElement).options,
        (option) => option.value,
      ),
    )
    .toEqual(["", "iron", "vitamin_b6", "vitamin_b12", "zinc"]);
});
