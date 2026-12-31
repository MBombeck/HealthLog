/**
 * Every name in the open rail shows in full, in every language.
 *
 * A rail label stays on one line so that folding moves the edge only, and an
 * ellipsis covers what does not fit. It is there for a person's own name and
 * address, not for a destination: a name too long for the rail is reworded in
 * its catalog. All destinations are on here, with a count where one can stand.
 */
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { page } from "vitest/browser";

import { locales } from "@/lib/i18n/config";

import { renderWithApp } from "../../../../tests/browser/render";

vi.mock("@/hooks/use-nav-modules", async () => {
  const registry = await import("@/lib/modules/registry");
  const all = Object.fromEntries(registry.MODULE_KEYS.map((k) => [k, true]));
  return { useNavModules: () => all };
});
vi.mock("@/hooks/use-nav-counts", () => ({
  useNavCounts: () => ({ "/medications": 12, "/care": 12 }),
}));

import { NAV_DESTINATIONS } from "../nav-model";
import { SidebarNav } from "../sidebar-nav";

/** All but the profile summary, which exists only inside a shared record. */
const OWN = NAV_DESTINATIONS.filter((d) => !d.sharedRecordOnly).length;

/** The app's own font: a system font is narrower and would hide a cut name. */
beforeAll(async () => {
  for (const [subset, unicodeRange] of [
    ["latin", "U+0000-00FF"],
    ["latin-ext", "U+0100-02BA"],
    ["cyrillic", "U+0400-04FF"],
  ]) {
    const { href } = new URL(
      `../../../app/fonts/inter/inter-${subset}.woff2`,
      import.meta.url,
    );
    const face = new FontFace("Inter", `url(${href})`, {
      weight: "100 900",
      unicodeRange,
    });
    document.fonts.add(await face.load());
  }
  document.body.classList.add("font-sans");
});

beforeEach(async () => {
  localStorage.clear();
  await page.viewport(1280, 1400);
});
afterEach(() => localStorage.clear());

describe("the open rail", () => {
  it.each([...locales])("cuts no name in %s", async (locale) => {
    await renderWithApp(<SidebarNav />, { locale, user: { role: "ADMIN" } });
    const rail = () => document.querySelector("aside")!;
    await expect.poll(() => rail().querySelectorAll("nav a").length).toBe(OWN);
    expect(rail().getBoundingClientRect().width).toBe(256);

    expect(getComputedStyle(rail()).fontFamily).toContain("Inter");

    const labels = [
      ...rail().querySelectorAll<HTMLElement>(
        "[data-slot=rail-label]:not([data-slot=sidebar-account] *)",
      ),
    ];
    // The destinations, the headings, Collapse, Admin and Settings.
    expect(labels.length).toBeGreaterThan(OWN + 3);
    const cut = labels
      .filter((el) => el.scrollWidth > el.clientWidth)
      .map((el) => `${el.textContent} ${el.scrollWidth} > ${el.clientWidth}`);
    expect(cut).toEqual([]);
  });
});
