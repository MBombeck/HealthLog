import { expect, test } from "./setup/test";

import { STORAGE_STATE_PATH } from "./setup/global-setup";

/**
 * Expanding the sidebar must never flash a scrollbar on the nav list.
 *
 * The rail animates `width` from `w-16` to `w-64`. When the labels laid out
 * against the growing width, every row overran the 48 px nav and the
 * multi-word labels wrapped, so the nav's `overflow-y-auto` painted a
 * vertical and a horizontal scrollbar until the transition ended. The fix
 * lays the column out at its final width from the first frame and lets the
 * rail clip it (see `sidebar-column` in `src/components/layout/sidebar-nav.tsx`).
 *
 * This samples the nav on every animation frame of a real expand and a real
 * collapse, so it fails on the overflow itself rather than on a class name.
 * Desktop only: the sidebar is hidden below `md`.
 */
test.describe("sidebar width transition", () => {
  test.use({ storageState: STORAGE_STATE_PATH });

  test.beforeEach(({}, testInfo) => {
    test.skip(
      testInfo.project.name === "chromium-mobile",
      "global sidebar is desktop-only (md+)",
    );
  });

  test("the nav list never overflows while the rail expands or collapses", async ({
    page,
  }) => {
    await page.goto("/", { waitUntil: "domcontentloaded" });
    const toggle = page.locator('[data-slot="sidebar-collapse-toggle"]');
    await expect(toggle).toBeVisible();
    const nav = page.locator("aside nav").first();
    await expect(nav).toBeVisible();

    async function sampleToggle() {
      const heightBefore = await nav.evaluate((el) => el.scrollHeight);
      await page.evaluate(() => {
        const el = document.querySelector("aside nav") as HTMLElement;
        const samples: { sw: number; cw: number; sh: number }[] = [];
        (window as unknown as { __navSamples: typeof samples }).__navSamples =
          samples;
        const t0 = performance.now();
        const tick = () => {
          samples.push({
            sw: el.scrollWidth,
            cw: el.clientWidth,
            sh: el.scrollHeight,
          });
          if (performance.now() - t0 < 600) requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      });
      await toggle.click();
      await page.waitForTimeout(700);
      const samples = await page.evaluate(
        () =>
          (
            window as unknown as {
              __navSamples: { sw: number; cw: number; sh: number }[];
            }
          ).__navSamples,
      );
      const heightAfter = await nav.evaluate((el) => el.scrollHeight);
      return { samples, restHeight: Math.max(heightBefore, heightAfter) };
    }

    // Two round trips, so the run covers both directions whichever state
    // the stored preference started in.
    for (let i = 0; i < 4; i++) {
      const { samples, restHeight } = await sampleToggle();
      // A 200 ms transition yields several frames; too few means the
      // sampler never ran and the assertions below would prove nothing.
      expect(samples.length).toBeGreaterThan(5);
      for (const s of samples) {
        // No horizontal overflow: no row is wider than the nav.
        expect(s.sw).toBeLessThanOrEqual(s.cw + 1);
      }
      // No vertical growth: no label wraps mid-transition, so the list is
      // never taller than at rest and cannot summon a scrollbar.
      const tallest = Math.max(...samples.map((s) => s.sh));
      expect(tallest).toBeLessThanOrEqual(restHeight + 1);
    }
  });

  test("folding moves the edge only: icons and lines stay where they are", async ({
    page,
  }) => {
    await page.addInitScript(() => {
      if (localStorage.getItem("healthlog-sidebar-collapsed") === null)
        localStorage.setItem("healthlog-sidebar-collapsed", "false");
    });
    await page.goto("/", { waitUntil: "domcontentloaded" });
    const toggle = page.locator('[data-slot="sidebar-collapse-toggle"]');
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    // The Admin row lands once the session resolves.
    await expect(
      page.locator('aside a[data-slot="nav-settings-link"]'),
    ).toBeVisible();

    for (const direction of ["fold", "open"]) {
      const frames = await page.evaluate(async () => {
        const rail = document.querySelector("aside")!;
        const read = () => ({
          width: rail.getBoundingClientRect().width,
          // Each icon's place, and each label's height in lines.
          icons: [...rail.querySelectorAll("a > svg, button > svg")]
            .filter((el) => getComputedStyle(el).visibility === "visible")
            .map((el) => {
              const box = el.getBoundingClientRect();
              return [Math.round(box.left), Math.round(box.top)];
            }),
          lines: [
            ...rail.querySelectorAll("a[href] > [data-slot=rail-label]"),
          ].map((el) => Math.round(el.getBoundingClientRect().height)),
        });
        // The kebab hides with the fold; compare against the rows only.
        const out = [read()];
        rail
          .querySelector<HTMLElement>("[data-slot=sidebar-collapse-toggle]")!
          .click();
        const t0 = performance.now();
        while (performance.now() - t0 < 350) {
          await new Promise(requestAnimationFrame);
          out.push(read());
        }
        return out;
      });
      const widths = frames.map((f) => Math.round(f.width));
      expect(widths[0]).toBe(direction === "fold" ? 256 : 64);
      expect(widths.at(-1)).toBe(direction === "fold" ? 64 : 256);
      const rows = Math.min(...frames.map((f) => f.icons.length));
      expect(rows).toBeGreaterThan(5);
      for (const frame of frames) {
        for (let i = 0; i < rows; i++) {
          const [x, y] = frame.icons[i];
          expect(Math.abs(x - frames[0].icons[i][0])).toBeLessThanOrEqual(1);
          expect(Math.abs(y - frames[0].icons[i][1])).toBeLessThanOrEqual(1);
        }
        expect(frame.lines).toEqual(frames[0].lines);
      }
    }

    // Pressed again mid-slide it turns round, and a reload opens folded.
    await toggle.click();
    await toggle.click();
    await toggle.click();
    await expect
      .poll(() => page.locator("aside").evaluate((el) => el.clientWidth))
      .toBeLessThan(65);
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(page.locator("aside")).toHaveCSS("width", "64px");
  });

  test("on a short window the list scrolls behind a visible edge, never under the footer", async ({
    page,
  }) => {
    // Short enough that the list cannot fit between the logo band and the
    // footer group. The rail used to cut the last visible entry off right at
    // the Collapse row with nothing marking the edge, which read as the
    // footer covering the entry.
    await page.setViewportSize({ width: 1280, height: 600 });
    await page.goto("/", { waitUntil: "domcontentloaded" });
    const nav = page.locator("aside nav").first();
    const footer = page.locator('aside [data-slot="sidebar-footer"]');
    await expect(nav).toBeVisible();
    await expect(footer).toHaveAttribute("data-nav-overflows", "true");
    const borderTop = await footer.evaluate(
      (el) => getComputedStyle(el).borderTopWidth,
    );
    expect(borderTop).toBe("1px");

    // Scrolled to its end, the last entry sits wholly inside the list,
    // above the footer, and is the element under its own centre.
    const end = await nav.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
      const links = [...el.querySelectorAll("a")];
      const last = links[links.length - 1] as HTMLElement;
      const r = last.getBoundingClientRect();
      const navBox = el.getBoundingClientRect();
      const footerTop = (
        document.querySelector('aside [data-slot="sidebar-footer"]') as Element
      ).getBoundingClientRect().top;
      const hit = document.elementFromPoint(
        r.left + r.width / 2,
        r.top + r.height / 2,
      );
      return {
        insideList: r.bottom <= navBox.bottom + 0.5,
        aboveFooter: r.bottom <= footerTop + 0.5,
        hitsItself: last.contains(hit),
      };
    });
    expect(end).toEqual({
      insideList: true,
      aboveFooter: true,
      hitsItself: true,
    });

    // With room to spare there is no edge: the default rail is unchanged.
    // No native scrollbar in the rail (a classic one with arrow buttons
    // read as a foreign body); a fade marks the edge that has more.
    expect(
      await nav.evaluate((el) => getComputedStyle(el).scrollbarWidth),
    ).toBe("none");
    expect(
      await nav.evaluate(
        (el) => (el as HTMLElement).offsetWidth - el.clientWidth,
      ),
    ).toBe(0);
    await expect(nav).toHaveAttribute("data-fade-top", "true");
    await expect(nav).not.toHaveAttribute("data-fade-bottom", "true");
    await nav.evaluate((el) => {
      el.scrollTop = 0;
    });
    await expect(nav).toHaveAttribute("data-fade-bottom", "true");
    await expect(nav).not.toHaveAttribute("data-fade-top", "true");

    await page.setViewportSize({ width: 1280, height: 1400 });
    await expect(footer).not.toHaveAttribute("data-nav-overflows", "true");
    await expect(nav).not.toHaveAttribute("data-fade-bottom", "true");
  });

  test("a 1366 × 768 window fits the rail without scrolling, collapsed and expanded", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto("/", { waitUntil: "domcontentloaded" });
    const nav = page.locator("aside nav").first();
    const toggle = page.locator('[data-slot="sidebar-collapse-toggle"]');
    await expect(nav).toBeVisible();
    for (let i = 0; i < 2; i++) {
      await expect
        .poll(() => nav.evaluate((el) => el.scrollHeight - el.clientHeight))
        .toBeLessThanOrEqual(0);
      await toggle.click();
      await page.waitForTimeout(300);
    }
  });
});
