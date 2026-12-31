/**
 * A popover opens on the side that holds it and is cut only where neither
 * does. A real browser, because the side is measured. The content mounts at
 * its full height a moment later, as the calendar's does.
 */
import { useEffect, useState } from "react";
import { expect, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";

import { renderWithApp } from "../../../../tests/browser/render";

function Late() {
  const [here, setHere] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setHere(true), 50);
    return () => clearTimeout(timer);
  }, []);
  return <div style={{ height: here ? 334 : 20 }}>Calendar</div>;
}

async function open(height: number, top: number) {
  await page.viewport(390, height);
  const { screen } = await renderWithApp(
    <Popover>
      <PopoverTrigger style={{ position: "fixed", top, left: 40, height: 36 }}>
        Open
      </PopoverTrigger>
      <PopoverContent>
        <Late />
      </PopoverContent>
    </Popover>,
  );
  await userEvent.click(screen.getByRole("button", { name: "Open" }));
  await new Promise((done) => setTimeout(done, 400));
  const el = document.querySelector<HTMLElement>(
    '[data-slot="popover-content"]',
  )!;
  const { top: from, bottom: to } = el.getBoundingClientRect();
  return {
    side: el.dataset.side,
    cut: el.scrollHeight - el.clientHeight > 1,
    inside: from >= -1 && to <= height + 1,
  };
}

it.each([
  // Just too little room below, enough above.
  [844, 464, "top"],
  [768, 422, "top"],
  // Enough below.
  [844, 200, "bottom"],
  // Little below.
  [844, 700, "top"],
])(
  "in %i px with the button at %i it opens in full, %s",
  async (h, y, side) => {
    expect(await open(h, y)).toEqual({ side, cut: false, inside: true });
  },
);

it("scrolls inside the window where neither side holds it", async () => {
  expect(await open(390, 180)).toMatchObject({ cut: true, inside: true });
});

it("keeps clear of the notch and the home indicator", async () => {
  const root = document.documentElement.style;
  root.setProperty("--safe-area-left", "47px");
  root.setProperty("--safe-area-bottom", "21px");
  try {
    await open(390, 180);
    const r = document
      .querySelector('[data-slot="popover-content"]')!
      .getBoundingClientRect();
    expect(r.left).toBeGreaterThanOrEqual(47 + 8);
    // It scrolls; its end is not under the home indicator.
    expect(r.bottom).toBeLessThanOrEqual(390 - 21);
  } finally {
    root.removeProperty("--safe-area-left");
    root.removeProperty("--safe-area-bottom");
  }
});

it("gives a calendar the whole width of a 320 px phone", async () => {
  await page.viewport(320, 568);
  const { screen } = await renderWithApp(
    <Popover>
      <PopoverTrigger style={{ position: "fixed", top: 100, left: 230 }}>
        Open
      </PopoverTrigger>
      <PopoverContent align="start" className="w-auto max-w-none p-0">
        {/* Seven 44 px days, the calendar's padding under 22rem. */}
        <div style={{ width: 316, height: 200 }}>Calendar</div>
      </PopoverContent>
    </Popover>,
  );
  await userEvent.click(screen.getByRole("button", { name: "Open" }));
  const box = () =>
    document
      .querySelector('[data-slot="popover-content"]')!
      .getBoundingClientRect();
  await expect.poll(() => Math.round(box().width)).toBe(318);
  expect(box().left).toBeGreaterThanOrEqual(0);
  expect(box().right).toBeLessThanOrEqual(320);
});
