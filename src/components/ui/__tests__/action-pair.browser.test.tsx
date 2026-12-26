/**
 * The pair stays inside its row: labels too wide for the room side by side
 * stack, each the full width. A real browser, because the rule is measured:
 * the first measurement can fall before the app's font has loaded, and a
 * later one toggles the layout and reads it back at once.
 */
import { expect, it, onTestFinished } from "vitest";
import { page } from "vitest/browser";

import { ActionPair } from "../action-pair";
import { Button } from "../button";
import { renderWithApp } from "../../../../tests/browser/render";

/** The docked day column: 419 px inside its border, the footer's `px-6`. */
const footer = (
  <div className="px-6 font-sans" style={{ width: 419 }}>
    <ActionPair>
      <Button variant="outline">In der Zeitleiste</Button>
      <Button>Für diesen Tag erfassen</Button>
    </ActionPair>
  </div>
);

const pair = () =>
  document.querySelector<HTMLElement>('[data-slot="action-pair"]')!;
const overflow = () => pair().offsetWidth - pair().parentElement!.clientWidth;

async function loadInter() {
  const face = new FontFace(
    "Inter",
    `url(${new URL("../../../app/fonts/inter/inter-latin.woff2", import.meta.url).href})`,
    { weight: "100 900" },
  );
  document.fonts.add(face);
  onTestFinished(() => void document.fonts.delete(face));
  await face.load();
}

it("measures the pair again once the font has loaded", async () => {
  await page.viewport(1440, 900);
  await renderWithApp(footer);
  expect(pair().dataset.stacked).toBe("false");

  await loadInter();
  await expect.poll(() => pair().dataset.stacked).toBe("true");
  expect(overflow()).toBe(0);
});

it("stays stacked when it is measured again under reduced motion", async () => {
  await page.viewport(1440, 900);
  // The rule `globals.css` sets for `prefers-reduced-motion`: with it every
  // property that changes runs a very short transition.
  const style = document.createElement("style");
  style.textContent = "* { transition-duration: 0.01ms !important; }";
  document.head.append(style);
  onTestFinished(() => style.remove());
  await loadInter();
  await renderWithApp(footer);
  // Laid out and at rest, stacked over the whole row.
  await expect.poll(overflow).toBe(0);
  expect(pair().dataset.stacked).toBe("true");

  // Any new measurement; a finished font load is one.
  document.fonts.dispatchEvent(new Event("loadingdone"));
  expect(pair().dataset.stacked).toBe("true");
});
