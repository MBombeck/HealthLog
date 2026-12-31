import { describe, expect, it } from "vitest";

import { readSource } from "./helpers/source-files";

/**
 * Layout rules a phone depends on and jsdom cannot measure. Each one was
 * measured at 320 px, on a phone held sideways, or in the installed app.
 */
const read = (file: string, anchor = "className") =>
  readSource(`src/${file}`, anchor);

describe("full-height pages follow the visible height", () => {
  it.each([
    "app/coach/page-client.tsx",
    "app/coach/conversations/page.tsx",
    "app/coach/plans/page.tsx",
  ])("%s has no height floor taller than a small phone", (file) => {
    // A 32rem floor pushed the composer behind the bottom bar at 320x568 and
    // on every phone held sideways.
    expect(read(file, "flex-1")).not.toMatch(/min-h-\[\d+rem\]/);
  });

  it.each(["app/c/error.tsx", "components/clinician/share-unlock-gate.tsx"])(
    "%s is as tall as the visible page, not the page behind the toolbar",
    (file) => {
      expect(read(file)).toContain("min-h-dvh");
      expect(read(file)).not.toContain("min-h-screen");
    },
  );
});

describe("floating panels stay on the screen", () => {
  it("scrolls a popover that is taller than the room beside its trigger", () => {
    const file = read("components/ui/popover.tsx");
    expect(file).toContain("max-h-(--radix-popover-content-available-height)");
    expect(file).toContain("overflow-y-auto");
  });
});
