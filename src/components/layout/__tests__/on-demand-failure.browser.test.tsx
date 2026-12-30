/**
 * What the shell loads on a tap may fail to arrive: a deploy replaced the
 * file, or the connection is gone. The page must survive that, say so, and
 * open the sheet on the next tap once the file is there. The file is refused
 * on the network (`loseFile`), so the real `import()` fails.
 */
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { commands, page, userEvent } from "vitest/browser";

import { WebVitalsReporter } from "@/components/monitoring/web-vitals-reporter";
import { Toaster } from "@/components/ui/sonner";

import { renderWithApp } from "../../../../tests/browser/render";

import { BottomNav } from "../bottom-nav";

beforeEach(() => {
  // No load ahead: the tap is the first to ask.
  vi.spyOn(window, "requestIdleCallback").mockReturnValue(0);
});
afterEach(() => {
  // One test's toast must not answer for the next.
  toast.dismiss();
  vi.restoreAllMocks();
});

const content = (id: string) => document.querySelector(`[data-testid="${id}"]`);

describe("a sheet whose code does not arrive", () => {
  it.each([
    ["bottom-nav-capture", "capture-picker.tsx", "capture-picker-options"],
    ["bottom-nav-more", "more-sheet.tsx", "bottom-nav-more-sheet"],
  ])("%s keeps the page and opens on the next tap", async (id, file, sheet) => {
    await page.viewport(390, 844);
    await commands.loseFile(file);
    await renderWithApp(
      <>
        <BottomNav />
        <Toaster />
      </>,
    );
    const trigger = page.getByTestId(id);

    await userEvent.click(trigger);
    await expect.element(page.getByText("Could not load")).toBeVisible();
    await expect.element(trigger).toBeVisible();
    await expect.element(trigger).toHaveAttribute("aria-expanded", "false");
    expect(content(sheet)).toBeNull();
    await expect
      .poll(() => document.querySelector('[data-slot="sheet-loading"]'))
      .toBeNull();

    expect(await commands.findFile(file)).toBeGreaterThan(0);
    await userEvent.click(trigger);
    await expect.poll(() => content(sheet)).toBeTruthy();
    // Behind the open sheet the bar is hidden from the locator, not the DOM.
    expect(content(id)?.getAttribute("aria-expanded")).toBe("true");
  });
});

// React in the test page swallows the crash a `next/dynamic` failure causes in
// the app, so `client-route-zod-guard.test.ts` also bars it from this file.
describe("the web-vitals library", () => {
  it("leaves the page alone when it does not arrive", async () => {
    await commands.loseFile("web-vitals-beacon.tsx");
    vi.spyOn(Math, "random").mockReturnValue(0.05);
    await renderWithApp(
      <>
        <p>The page</p>
        <WebVitalsReporter />
      </>,
    );
    // The refusal is counted in the runner's process, which can be busy for
    // longer than any fixed wait; lifting it before then would count nothing.
    await expect
      .poll(() => commands.lostFile("web-vitals-beacon.tsx"), {
        timeout: 15_000,
      })
      .toBeGreaterThan(0);
    // Time for the failed import to reach the page.
    await new Promise((resolve) => setTimeout(resolve, 200));
    await commands.findFile("web-vitals-beacon.tsx");
    await expect.element(page.getByText("The page")).toBeVisible();
  });
});
