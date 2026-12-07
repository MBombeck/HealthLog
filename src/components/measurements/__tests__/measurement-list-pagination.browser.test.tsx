/**
 * The measurement list's pager, driven by clicking and typing. A long import
 * leaves thousands of pages; the pager has to reach either end in one press
 * and any page by typing its number, not only one step at a time.
 */
import { describe, expect, it } from "vitest";
import { userEvent } from "vitest/browser";
import { useState } from "react";

import { renderWithApp } from "../../../../tests/browser/render";

import {
  MeasurementListPagination,
  parsePageInput,
} from "../list/measurement-list-pagination";

/** The pager over a real page state, the way the list holds it. */
function Harness({ start, total }: { start: number; total: number }) {
  const [page, setPage] = useState(start);
  return (
    <>
      <output data-testid="page">{page}</output>
      <MeasurementListPagination
        page={page}
        totalPages={total}
        goToPage={(updater) => setPage(updater)}
      />
    </>
  );
}

async function mount(start: number, total: number) {
  const { screen } = await renderWithApp(
    <Harness start={start} total={total} />,
  );
  return screen;
}

describe("MeasurementListPagination", () => {
  it("jumps to the last and the first page in one press", async () => {
    const screen = await mount(3, 15660);
    await screen.getByRole("button", { name: "Last page" }).click();
    await expect.element(screen.getByTestId("page")).toHaveTextContent("15660");
    await expect
      .element(screen.getByRole("button", { name: "Last page" }))
      .toBeDisabled();
    await expect
      .element(screen.getByRole("button", { name: "Next page" }))
      .toBeDisabled();

    await screen.getByRole("button", { name: "First page" }).click();
    await expect.element(screen.getByTestId("page")).toHaveTextContent("1");
    await expect
      .element(screen.getByRole("button", { name: "First page" }))
      .toBeDisabled();
  });

  it("goes to a typed page number on Enter", async () => {
    const screen = await mount(1, 400);
    const field = screen.getByRole("textbox", { name: "Page number" });
    await field.fill("250");
    await userEvent.keyboard("{Enter}");
    await expect.element(screen.getByTestId("page")).toHaveTextContent("250");
    await expect.element(field).toHaveValue("250");
  });

  it("clamps a number past the end and ignores text", async () => {
    const screen = await mount(5, 40);
    const field = screen.getByRole("textbox", { name: "Page number" });
    await field.fill("9999");
    await userEvent.keyboard("{Enter}");
    await expect.element(screen.getByTestId("page")).toHaveTextContent("40");

    await field.fill("abc");
    await userEvent.keyboard("{Enter}");
    await expect.element(screen.getByTestId("page")).toHaveTextContent("40");
    await expect.element(field).toHaveValue("40");
  });

  it("shows the page count grouped", async () => {
    const screen = await mount(1, 15660);
    await expect.element(screen.getByText("of 15,660")).toBeVisible();
  });
});

describe("parsePageInput", () => {
  it("accepts whole numbers and clamps them to the list", () => {
    expect(parsePageInput(" 12 ", 40)).toBe(12);
    expect(parsePageInput("0", 40)).toBe(1);
    expect(parsePageInput("41", 40)).toBe(40);
  });

  it("refuses anything that is not a whole number", () => {
    expect(parsePageInput("", 40)).toBeNull();
    expect(parsePageInput("1.5", 40)).toBeNull();
    expect(parsePageInput("-3", 40)).toBeNull();
    expect(parsePageInput("zwölf", 40)).toBeNull();
  });
});
