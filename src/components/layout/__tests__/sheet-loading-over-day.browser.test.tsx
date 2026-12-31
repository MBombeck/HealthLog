/**
 * The add menu can be asked for from inside an open day. Its loading frame
 * lies over the day's sheet, not clipped inside it, and taking the request
 * back leaves the day as it was. A file of its own: the day's code stays
 * loaded once a test has opened it, and `on-demand-failure` needs it absent.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";

import { openDay } from "@/components/day/day-layer-controller";
import { DayLayerMount } from "@/components/day/day-layer";

import { stubFetch } from "../../../../tests/browser/fetch-stub";
import { renderWithApp } from "../../../../tests/browser/render";

import { capturePickerPart } from "../capture-picker.lazy";

afterEach(() => vi.restoreAllMocks());

describe("the add menu asked for from an open day", () => {
  it("shows its frame over the day, and Escape leaves the day open", async () => {
    await page.viewport(390, 844);
    stubFetch();
    vi.spyOn(capturePickerPart, "get").mockReturnValue(null);
    vi.spyOn(capturePickerPart, "load").mockReturnValue(new Promise(() => {}));
    await renderWithApp(<DayLayerMount />);
    openDay("2026-01-05");
    const day = () => document.querySelector('[data-slot="day-panel"]');
    const capture = page.getByRole("button", { name: "Log", exact: true });
    await expect.element(capture).toBeVisible();
    await userEvent.click(capture);
    const frame = () => document.querySelector('[data-slot="sheet-loading"]');
    await expect.poll(frame).toBeTruthy();
    const box = frame()!.getBoundingClientRect();
    expect([box.x, box.y, box.width, box.height]).toEqual([0, 0, 390, 844]);
    await new Promise((resolve) => setTimeout(resolve, 700));

    await userEvent.keyboard("{Escape}");
    await expect.poll(frame).toBeNull();
    expect(day()?.getAttribute("data-state")).toBe("open");

    // A tap on the frame too, and focus stays with the button.
    await userEvent.click(capture);
    await expect.poll(frame).toBeTruthy();
    await new Promise((resolve) => setTimeout(resolve, 700));
    await userEvent.click(page.getByRole("button", { name: "Cancel" }));
    await expect.poll(frame).toBeNull();
    expect(day()?.getAttribute("data-state")).toBe("open");
    expect(document.activeElement?.getAttribute("data-slot")).toBe(
      "day-capture",
    );
  });
});
