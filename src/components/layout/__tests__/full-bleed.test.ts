import { describe, expect, it } from "vitest";

import { isFullBleedPage, pageWidth } from "../full-bleed";

const open = { outsideSharedRecord: false, moduleOff: false };

describe("isFullBleedPage", () => {
  it("renders /coach edge to edge", () => {
    expect(isFullBleedPage({ pathname: "/coach", ...open })).toBe(true);
  });

  it.each([
    "/coach/plans",
    "/coach/conversations",
    "/coach/",
    "/coaching",
    "/",
    "/insights",
    "/insights/coach",
    "/settings/ai",
    "/documents",
  ])("keeps %s in the padded frame", (pathname) => {
    expect(isFullBleedPage({ pathname, ...open })).toBe(false);
  });

  it("keeps the padded frame for a refusal on /coach", () => {
    expect(
      isFullBleedPage({
        pathname: "/coach",
        outsideSharedRecord: true,
        moduleOff: false,
      }),
    ).toBe(false);
    expect(
      isFullBleedPage({
        pathname: "/coach",
        outsideSharedRecord: false,
        moduleOff: true,
      }),
    ).toBe(false);
  });
});

describe("pageWidth", () => {
  it("widens the timeline and nothing else", () => {
    expect(pageWidth("/timeline")).toBe("wide");
    for (const pathname of [
      "/",
      "/timeline/",
      "/timelines",
      "/insights",
      "/coach",
      "/settings",
      "/labs",
    ]) {
      expect(pageWidth(pathname)).toBe("standard");
    }
  });
});
