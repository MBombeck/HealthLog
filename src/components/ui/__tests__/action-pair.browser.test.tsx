/**
 * The pair stays inside its row: labels too wide for the room side by side
 * stack, each the full width. A real browser, because the rule is measured:
 * the first measurement can fall before the app's font has loaded, and a
 * later one toggles the layout and reads it back at once.
 */
import { beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { page } from "vitest/browser";

import { ActionMenu } from "../action-menu";
import { ActionPair } from "../action-pair";
import { Button } from "../button";
import { DropdownMenuItem } from "../dropdown-menu";

import { locales, type Locale } from "@/lib/i18n/config";
import { useTranslations } from "@/lib/i18n/context";

import { renderWithApp } from "../../../../tests/browser/render";

/** The docked day column: 419 px inside its border, the footer's `px-6`. */
const footer = (
  <div className="px-6" style={{ width: 419, fontFamily: "Inter, Early" }}>
    <ActionPair>
      <Button variant="outline">In der Zeitleiste</Button>
      <Button>Für diesen Tag erfassen</Button>
    </ActionPair>
  </div>
);

const pair = () =>
  document.querySelector<HTMLElement>('[data-slot="action-pair"]')!;
const overflow = () => pair().offsetWidth - pair().parentElement!.clientWidth;

const inter = (subset: string) =>
  new URL(`../../../app/fonts/inter/inter-${subset}.woff2`, import.meta.url)
    .href;

async function loadInter() {
  for (const [subset, unicodeRange] of [
    ["latin", "U+0000-00FF"],
    ["latin-ext", "U+0100-02BA"],
    ["cyrillic", "U+0400-04FF"],
  ]) {
    const face = new FontFace("Inter", `url(${inter(subset)})`, {
      weight: "100 900",
      unicodeRange,
    });
    document.fonts.add(face);
    onTestFinished(() => void document.fonts.delete(face));
    await face.load();
  }
}

/** What stands in before the font is here: a narrower one on any machine. */
beforeEach(async () => {
  const style = document.createElement("style");
  style.textContent = `@font-face { font-family: Early; src: url(${inter("latin")}); font-weight: 100 900; size-adjust: 75%; }`;
  document.head.append(style);
  onTestFinished(() => style.remove());
  await document.fonts.load("14px Early");
});

it("measures the pair again once the font has loaded", async () => {
  await page.viewport(1440, 900);
  await renderWithApp(footer);
  expect(pair().dataset.stacked).toBe("false");

  await loadInter();
  await expect.poll(() => pair().dataset.stacked).toBe("true");
  expect(overflow()).toBe(0);
});

it.each([["Save"], ["Cancel", "Save"]])(
  "gives way to the menu beside it on a phone (%s)",
  async (...labels) => {
    await page.viewport(390, 844);
    onTestFinished(() => page.viewport(1440, 900));
    await renderWithApp(
      <ActionPair>
        <ActionMenu>
          <DropdownMenuItem>Reset</DropdownMenuItem>
        </ActionMenu>
        {labels.map((label) => (
          <Button key={label}>{label}</Button>
        ))}
      </ActionPair>,
    );
    const row = pair().parentElement!.getBoundingClientRect();
    expect(pair().getBoundingClientRect().right).toBe(row.right);
    expect(pair().dataset.stacked).toBe("false");
    expect(document.documentElement.scrollWidth).toBe(390);
  },
);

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

describe("a label keeps its padding", () => {
  /**
   * A medication card's row on phones of every width. All of them, because a
   * machine draws the same label a few pixels wider or narrower, and the width
   * at which it only fits without its padding moves with that.
   */
  const ROWS = Array.from({ length: 41 }, (_, i) => 280 + 2 * i);

  function CardPairs() {
    const { t } = useTranslations();
    return ROWS.map((width) => (
      <div key={width} className="font-sans" style={{ width }}>
        <ActionPair pairClassName="w-full">
          <Button variant="outline">{t("medications.dose.action.skip")}</Button>
          <Button>{t("medications.dose.action.takeExtra")}</Button>
        </ActionPair>
      </div>
    ));
  }

  /** How far a button's text reaches into its padding, in pixels. */
  function intrusion(button: Element): number {
    const text = document.createRange();
    text.selectNodeContents(button);
    const label = text.getBoundingClientRect();
    const box = button.getBoundingClientRect();
    const style = getComputedStyle(button);
    return Math.max(
      box.left + parseFloat(style.paddingLeft) - label.left,
      label.right - (box.right - parseFloat(style.paddingRight)),
    );
  }

  const show = async (locale: Locale, rootPx: number) => {
    await page.viewport(390, 844);
    document.documentElement.style.fontSize = `${rootPx}px`;
    onTestFinished(() => {
      document.documentElement.style.fontSize = "";
    });
    await loadInter();
    await renderWithApp(<CardPairs />, { locale });
    const pairs = [
      ...document.querySelectorAll<HTMLElement>('[data-slot="action-pair"]'),
    ];
    expect(pairs).toHaveLength(ROWS.length);
    return pairs;
  };

  // 16 px is the default; the others are text at 125, 150 and 200 percent.
  it.each(
    locales.flatMap((locale) =>
      [16, 20, 24, 32].map((rootPx) => [locale, rootPx] as const),
    ),
  )("%s at %i px", async (locale, rootPx) => {
    const cramped = (await show(locale, rootPx)).flatMap((each, i) =>
      [...each.children]
        .filter((button) => intrusion(button) >= 1)
        .map((button) => `${ROWS[i]} px: ${button.textContent}`),
    );
    expect(cramped).toEqual([]);
  });

  it("leaves two short labels side by side", async () => {
    const pairs = await show("zh-CN", 16);
    expect(pairs.map((each) => each.dataset.stacked)).not.toContain("true");
  });
});
