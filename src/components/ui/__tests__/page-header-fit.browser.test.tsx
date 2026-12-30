/**
 * One rule for a page header with any number of controls, on a phone: the
 * title is never broken inside a word, the third control's add button is its
 * plus alone, and actions that still do not fit move under the title.
 */
import { expect, it } from "vitest";
import { page } from "vitest/browser";

import { Button } from "../button";
import { PageAddButton, PageCustomizeButton } from "../page-customize";
import { PageHeader } from "../page-header";
import { renderWithApp } from "../../../../tests/browser/render";

const box = (selector: string) =>
  document.querySelector<HTMLElement>(selector)!.getBoundingClientRect();
const inRow = async (header: React.ReactNode) => {
  document.documentElement.lang = "de";
  await renderWithApp(<div className="px-4 font-sans">{header}</div>);
};

it("keeps a long word whole beside three controls", async () => {
  await page.viewport(390, 844);
  await inRow(
    <PageHeader
      title="Medikamente"
      actions={
        <>
          <Button size="icon" aria-label="Alle fälligen erfassen" />
          <PageCustomizeButton href="/settings" />
          <PageAddButton>Hinzufügen</PageAddButton>
        </>
      }
    />,
  );
  expect(box("h1").height).toBeLessThan(40);
  // One row: the add button is its plus, its word stays its name.
  expect(box('[data-slot="page-add"]').top).toBeLessThan(box("h1").bottom);
  expect(box('[data-slot="page-add"]').width).toBeLessThan(60);
  await expect
    .element(page.getByRole("button", { name: "Hinzufügen" }))
    .toBeVisible();
});

it("keeps the word on the add button beside one other control", async () => {
  await page.viewport(390, 844);
  await inRow(
    <PageHeader
      title="Labor"
      actions={
        <>
          <PageCustomizeButton href="/settings" />
          <PageAddButton>Hinzufügen</PageAddButton>
        </>
      }
    />,
  );
  expect(box('[data-slot="page-add"]').width).toBeGreaterThan(100);
});

it("moves actions under a title they do not fit beside", async () => {
  await page.viewport(390, 844);
  await inRow(
    <PageHeader
      title="Vorsorgeuntersuchungen"
      actions={<Button>Termin hinzufügen</Button>}
    />,
  );
  expect(box("h1").height).toBeLessThan(40);
  expect(box("button").top).toBeGreaterThanOrEqual(box("h1").bottom);
});

it("wraps a title of several words beside its menu", async () => {
  await page.viewport(390, 844);
  await inRow(
    <PageHeader
      title="Hydrocortison 1 % Creme für die Hände"
      actions={<Button size="icon" aria-label="Menü" />}
    />,
  );
  expect(box("h1").height).toBeGreaterThan(40);
  expect(box("button").top).toBeLessThan(box("h1").top + 20);
});
