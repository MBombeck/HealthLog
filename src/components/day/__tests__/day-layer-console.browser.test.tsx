/**
 * The day docks beside a page, but not beside Settings and Admin: their
 * section list stands there already and the column left the page too narrow.
 */
import { afterEach, describe, expect, it } from "vitest";
import { page } from "vitest/browser";

import { ShellStripOutlet } from "@/components/layout/shell-dock";
import { ShellSidePanelOutlet } from "@/components/layout/shell-side-panel";

import { stubFetch } from "../../../../tests/browser/fetch-stub";
import { renderWithApp } from "../../../../tests/browser/render";

import { DayLayerMount } from "../day-layer";
import { openDay } from "../day-layer-controller";

const start = window.location.href;
afterEach(() => window.history.replaceState(null, "", start));

async function openDayOn(path: string) {
  await page.viewport(1280, 800);
  stubFetch();
  window.history.replaceState(null, "", path);
  await renderWithApp(
    <>
      <ShellSidePanelOutlet />
      <ShellStripOutlet />
      <DayLayerMount />
    </>,
  );
  openDay("2026-01-05");
  const panel = () => document.querySelector('[data-slot="day-panel"]');
  await expect.poll(panel).toBeTruthy();
  return panel()!.getAttribute("data-shell");
}

const strip = () => document.querySelector('[data-slot="day-strip"]');

describe("where the day docks at 1280 px", () => {
  it.each(["/insights", "/settingsx"])("beside %s", async (path) => {
    expect(await openDayOn(path)).toBe("docked");
    expect(strip()).not.toBeNull();
  });

  it.each(["/settings/account", "/admin"])(
    "over %s, as a sheet",
    async (path) => {
      expect(await openDayOn(path)).toBe("sheet");
      expect(strip()).toBeNull();
    },
  );
});
