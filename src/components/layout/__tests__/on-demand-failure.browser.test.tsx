/**
 * What the shell loads on a tap may fail to arrive: a deploy replaced the
 * file, or the connection is gone. The page must survive that, say so, and
 * open the sheet on the next tap once the file is there. The file is refused
 * on the network (`loseFile`), so the real `import()` fails.
 */
import { useState, type ReactNode } from "react";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { commands, page, userEvent } from "vitest/browser";

import { openDay, toggleDay } from "@/components/day/day-layer-controller";
import { DAY_PANEL_ID, DayLayerMount } from "@/components/day/day-layer";
import { WebVitalsReporter } from "@/components/monitoring/web-vitals-reporter";
import { Toaster } from "@/components/ui/sonner";

import { stubFetch } from "../../../../tests/browser/fetch-stub";
import { renderWithApp } from "../../../../tests/browser/render";

import { BottomNav } from "../bottom-nav";
import { ShellStripOutlet } from "../shell-dock";
import { onDemand, OnDemandPart } from "../on-demand";
import { SheetLoading } from "../sheet-loading";
import { ShellSidePanelOutlet } from "../shell-side-panel";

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

describe("the message", () => {
  function Part({ part }: { part: ReturnType<typeof onDemand<object>> }) {
    const [open, setOpen] = useState(false);
    return (
      <>
        <button onClick={() => setOpen(true)}>Open</button>
        <OnDemandPart
          part={part}
          props={{}}
          wanted={open}
          loading={null}
          onFailed={() => setOpen(false)}
        />
        <Toaster />
      </>
    );
  }
  const failOnce = () =>
    onDemand<object>(
      vi
        .fn()
        .mockRejectedValueOnce(new Error("Failed to load chunk /x.js"))
        .mockResolvedValue(() => <p>The part</p>),
    );

  it("offers a reload online, and goes once the part is there", async () => {
    await renderWithApp(<Part part={failOnce()} />);
    await userEvent.click(page.getByRole("button", { name: "Open" }));
    const reload = page.getByRole("button", { name: "Reload" });
    await expect.element(reload).toBeVisible();

    await userEvent.click(page.getByRole("button", { name: "Open" }));
    await expect.element(page.getByText("The part")).toBeVisible();
    await expect
      .element(page.getByText("Could not load"))
      .not.toBeInTheDocument();
  });

  it("goes when loading ahead brings the part", async () => {
    const part = failOnce();
    await renderWithApp(<Part part={part} />);
    await userEvent.click(page.getByRole("button", { name: "Open" }));
    await expect.element(page.getByText("Could not load")).toBeVisible();
    part.preload();
    await expect
      .element(page.getByText("Could not load"))
      .not.toBeInTheDocument();
  });

  it("offers no reload offline, where it would lose the page", async () => {
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    await renderWithApp(<Part part={failOnce()} />);
    await userEvent.click(page.getByRole("button", { name: "Open" }));
    await expect.element(page.getByText("Could not load")).toBeVisible();
    expect(page.getByRole("button", { name: "Reload" }).query()).toBeNull();
  });
});

describe("a sheet that is still loading", () => {
  const frame = () => document.querySelector('[data-slot="sheet-loading"]');
  const mount = async () => {
    let arrive!: (c: (p: { open: boolean }) => ReactNode) => void;
    const part = onDemand<{ open: boolean }>(
      () => new Promise((resolve) => (arrive = resolve)),
    );
    function Bar() {
      const [open, setOpen] = useState(false);
      const close = () => setOpen(false);
      return (
        <>
          <button onClick={() => setOpen(true)}>Open</button>
          <OnDemandPart
            part={part}
            props={{ open }}
            wanted={open}
            loading={open ? <SheetLoading onCancel={close} /> : null}
            onFailed={close}
          />
        </>
      );
    }
    await renderWithApp(<Bar />);
    await userEvent.click(page.getByRole("button", { name: "Open" }));
    await expect.poll(frame).toBeTruthy();
    return () => arrive(({ open }) => <p>{open ? "It opened" : "It waits"}</p>);
  };

  it.each([
    ["Escape", () => userEvent.keyboard("{Escape}")],
    ["Back", async () => window.dispatchEvent(new PopStateEvent("popstate"))],
    [
      "a tap on it",
      async () => {
        const tap = () =>
          document
            .elementFromPoint(20, 20)
            ?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        // The second half of a double tap changes nothing.
        tap();
        expect(frame()).toBeTruthy();
        await new Promise((resolve) => setTimeout(resolve, 700));
        tap();
      },
    ],
  ])("is taken back by %s and does not open later", async (_name, leave) => {
    const arrive = await mount();
    await leave();
    await expect.poll(frame).toBeNull();
    arrive();
    await expect.element(page.getByText("It waits")).toBeVisible();
  });

  it("covers the tab bar", async () => {
    await page.viewport(390, 844);
    await renderWithApp(
      <>
        <BottomNav />
        <SheetLoading onCancel={() => {}} />
      </>,
    );
    const bar = document
      .querySelector('[data-testid="bottom-nav-more"]')!
      .getBoundingClientRect();
    const hit = document.elementFromPoint(
      bar.x + bar.width / 2,
      bar.y + bar.height / 2,
    );
    expect(frame()?.contains(hit)).toBe(true);
  });
});

describe("the docked day", () => {
  it("asks again when it is opened while it still slides shut", async () => {
    await page.viewport(1440, 900);
    stubFetch();
    // The first opening and the strip's load ahead; the next one is let through.
    await commands.loseFile("day-view.tsx", 2);
    await renderWithApp(
      <div className="flex h-screen">
        <DayLayerMount />
        <ShellSidePanelOutlet />
        <ShellStripOutlet />
        <Toaster />
      </div>,
    );
    const dock = () => document.getElementById(DAY_PANEL_ID);
    await expect.poll(dock).toBeTruthy();
    // Opening and the failure are a few milliseconds apart: watch, not poll.
    const failed = new Promise<void>((resolve) => {
      let opened = false;
      new MutationObserver(() => {
        const state = dock()?.dataset.state;
        if (state === "open") opened = true;
        else if (opened) resolve();
      }).observe(dock()!, { attributeFilter: ["data-state"] });
    });
    const atStrip = new Promise<void>((resolve) => {
      const onFocus = (event: FocusEvent) => {
        if (
          !(event.target as Element).matches('[data-slot="day-strip-toggle"]')
        )
          return;
        document.removeEventListener("focusin", onFocus);
        resolve();
      };
      document.addEventListener("focusin", onFocus);
    });
    openDay("2026-01-05");
    await failed;
    // Closing puts focus on the strip, whose load ahead is refused as well. It
    // is under way now, so the second opening joins a request that will fail.
    await atStrip;
    // The column still holds its day, so nothing has been unmounted.
    expect(
      dock()?.querySelector('[data-slot="day-view-loading"]'),
    ).toBeTruthy();

    toggleDay();
    // The real module, with all it imports: until it is here, however long the
    // machine takes. That the dock shows it is the app's own doing.
    while (!(await import("@/components/day/day-view").catch(() => null)));
    await expect.poll(() => dock()?.querySelector("h2")).toBeTruthy();
    expect(dock()?.dataset.state).toBe("open");
    expect(await commands.findFile("day-view.tsx")).toBe(2);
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
