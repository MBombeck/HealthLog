import { describe, expect, it } from "vitest";

import { readSource } from "./helpers/source-files";

/**
 * Layout rules a phone depends on and jsdom cannot measure. Each one was
 * measured at 320 px, on a phone held sideways, or in the installed app.
 */
const read = (file: string, anchor = "className") =>
  readSource(`src/${file}`, anchor);

describe("full-height pages follow the visible height", () => {
  it("the Coach has no height floor taller than a small phone", () => {
    // A 32rem floor pushed the composer behind the bottom bar at 320x568 and
    // on every phone held sideways.
    expect(read("app/coach/page-client.tsx", "flex-1")).not.toMatch(
      /min-h-\[\d+rem\]/,
    );
  });

  it("the Coach's opening screen scrolls when a long question fills it", () => {
    const hero = read("components/insights/coach-panel/coach-hero.tsx");
    expect(hero).toContain("overflow-y-auto");
    // Centred by margins: `justify-center` puts the start of tall content
    // where a scroller cannot reach.
    expect(hero).toMatch(/my-auto[^"]*shrink-0/);
    expect(hero).not.toMatch(/overflow-y-auto[^"]*justify-center/);
  });

  it.each(["app/coach/conversations/page.tsx", "app/coach/plans/page.tsx"])(
    "%s scrolls as one page",
    (file) => {
      // A list scrolling under a fixed heading had 39 px on a phone held
      // sideways, less than one row.
      expect(read(file)).not.toMatch(/overflow-y-auto|h-\[calc\(|h-full/);
    },
  );

  it.each(["app/c/error.tsx", "components/clinician/share-unlock-gate.tsx"])(
    "%s is as tall as the visible page, not the page behind the toolbar",
    (file) => {
      expect(read(file)).toContain("min-h-dvh");
      expect(read(file)).not.toContain("min-h-screen");
    },
  );
});

describe("the chrome reaches the edges of the installed app", () => {
  it("keeps the refresh disc below the status bar", () => {
    const file = read("components/ui/pull-to-refresh-indicator.tsx");
    expect(file).toContain("top-[calc(var(--safe-area-top)+0.5rem)]");
  });

  it("paints the top bar across the side insets of a phone held sideways", () => {
    const file = read("components/layout/top-bar.tsx");
    for (const side of ["left", "right"]) {
      expect(file).toContain(`shell-mobile:-m${side[0]}-(--safe-area-${side})`);
      expect(file).toContain(`[calc(1rem+var(--safe-area-${side}))]`);
    }
  });
});

describe("floating panels stay on the screen", () => {
  it("scrolls a popover that is taller than the room beside its trigger", () => {
    const file = read("components/ui/popover.tsx");
    expect(file).toContain(
      "max-h-[max(var(--radix-popover-content-available-height),",
    );
    expect(file).toContain("overflow-y-auto");
  });
});

describe("shared blocks give way at 320 px", () => {
  it.each([
    ["components/ui/back-link.tsx", "max-w-full"],
    ["components/ui/back-link.tsx", "truncate"],
    ["components/ui/segmented.tsx", "max-sm:max-w-full max-sm:flex-wrap"],
    ["components/ui/date-field.tsx", "size={12}"],
    ["components/ui/calendar.tsx", "max-[22rem]:px-1"],
    ["components/settings/_card-header.tsx", "break-words hyphens-auto"],
    ["app/privacy/page.tsx", "break-words hyphens-auto"],
  ])("%s keeps %s", (file, needle) => {
    expect(read(file)).toContain(needle);
  });

  it("draws the three score rings small enough to stand side by side", () => {
    expect(read("components/insights/derived/score-ring.tsx")).toContain(
      'boxClass: "size-20 min-[22rem]:size-22"',
    );
  });

  it("switches the scores and their placeholder to the wide row together", () => {
    const file = read("components/dashboard/today-scores.tsx");
    expect(file.match(/@min-\[56rem\]:grid /g)).toHaveLength(2);
    expect(file.match(/@min-\[56rem\]:hidden/g)).toHaveLength(2);
    expect(file).not.toContain("44.25rem");
  });
});
