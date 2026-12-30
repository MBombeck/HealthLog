/**
 * Nothing in the recommended check-ups is cut on a phone: every name and
 * every rhythm line of every rule, in every language, in the row a 390 px
 * screen gives it, next to its source and its two controls. The names also
 * stand uncut as the reminder made from them.
 *
 * Measured in Inter, the app's font. Korean and Chinese fall back to the
 * system's, here as in the app.
 */
import type { CSSProperties } from "react";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { page } from "vitest/browser";

import type { MeasurementReminder } from "@/hooks/use-measurement-reminders";
import { RECOMMENDATION_RULES } from "@/lib/checkups/recommendation-rules";
import { recommendationName } from "@/lib/checkups/recommendation-text";
import type { CheckupRecommendation } from "@/lib/checkups/recommendations";
import { locales } from "@/lib/i18n/config";
import { useTranslations } from "@/lib/i18n/context";

import { stubFetch } from "../../../../../tests/browser/fetch-stub";
import { renderWithApp } from "../../../../../tests/browser/render";
import { VorsorgeCard } from "../checkup-card";
import { RecommendedCheckups } from "../recommended-checkups";

/** What `/care` leaves a card between the page's 16 px margins. */
const COLUMN = 390 - 2 * 16;
/** With the 44 px control a finger gets; this browser has a mouse. */
const PHONE = { width: COLUMN, "--control-h": "44px" } as CSSProperties;

const faces = [
  ["latin-ext", "U+0100-02BA, U+1E00-1E9F, U+20A0-20C0"],
  ["cyrillic", "U+0301, U+0400-045F, U+0490-0491, U+04B0-04B1, U+2116"],
  ["latin", "U+0000-00FF, U+2000-206F"],
].map(
  ([subset, unicodeRange]) =>
    new FontFace(
      "Inter",
      `url(${new URL(`../../../../app/fonts/inter/inter-${subset}.woff2`, import.meta.url).href})`,
      { weight: "100 900", unicodeRange },
    ),
);
beforeAll(async () => {
  for (const face of faces) document.fonts.add(face);
  await Promise.all(faces.map((face) => face.load()));
});
afterAll(() => {
  for (const face of faces) document.fonts.delete(face);
});

/** Every rule, each id once per list as the page has it. */
const lists: CheckupRecommendation[][] = [];
for (const rule of RECOMMENDATION_RULES) {
  let list = lists.find((l) => l.every((item) => item.id !== rule.id));
  if (!list) lists.push((list = []));
  list.push({ ...rule, intervalDays: null });
}

const reminder = (label: string): MeasurementReminder => ({
  id: label,
  label,
  measurementType: null,
  intervalDays: 365,
  rrule: null,
  anchorDate: null,
  endsOn: null,
  origin: "VORSORGE",
  notifyHour: 9,
  location: null,
  nextDueAt: "2026-01-01T09:00:00.000Z",
  lastSatisfiedAt: null,
  snoozedUntil: null,
  lastSkippedAt: null,
  skipCount: 0,
  enabled: true,
  createdAt: "2025-01-01T09:00:00.000Z",
  updatedAt: "2025-01-01T09:00:00.000Z",
});

function Cards({ view }: { view: "cards" | "list" }) {
  const { t } = useTranslations();
  const names = lists.flat().map((item) => recommendationName(item, t));
  return [...new Set(names)].map((name) => (
    <VorsorgeCard
      key={name}
      reminder={reminder(name)}
      now={Date.parse("2026-02-01T09:00:00.000Z")}
      view={view}
      busy={false}
      onPrimaryAction={vi.fn()}
      onFileVisit={vi.fn()}
      onRemove={vi.fn()}
      onEdit={vi.fn()}
      onSkip={vi.fn()}
      onSnooze={vi.fn()}
    />
  ));
}

const text = (el: Element) => el.textContent ?? "";
/** The texts under `root` that do not show in full, with what is missing. */
const cut = (root: Element) =>
  [...root.querySelectorAll<HTMLElement>("*")]
    .filter((el) => getComputedStyle(el).textOverflow === "ellipsis")
    .filter((el) => el.scrollWidth > el.clientWidth)
    .map((el) => `${text(el)} (+${el.scrollWidth - el.clientWidth} px)`);

it.each(locales)("%s: names and rhythm lines fit", async (locale) => {
  await page.viewport(390, 844);
  let measured = 0;
  const missing: string[] = [];
  for (const items of lists) {
    const data = { country: "DE", missing: [], items, hidden: [] };
    stubFetch().on("GET", "/api/measurement-reminders/recommendations", {
      data,
    });
    const { screen } = await renderWithApp(
      <div className="font-sans" style={PHONE}>
        <RecommendedCheckups enabled onAdd={vi.fn()} />
      </div>,
      { locale },
    );
    await expect
      .poll(() => screen.container.querySelectorAll("li").length)
      .toBe(items.length);
    // Both controls are there, so the text has the least room it ever gets.
    const controls = [
      ...screen.container.querySelectorAll<HTMLElement>("li button"),
    ].map((button) => button.offsetWidth);
    expect(controls).toEqual(items.flatMap(() => [44, 44]));
    expect(text(screen.container)).not.toContain("checkups.recommendations");
    missing.push(...cut(screen.container));
    measured += items.length;
    await screen.unmount();
  }
  expect(measured).toBe(RECOMMENDATION_RULES.length);
  expect(missing).toEqual([]);
});

it.each(locales)("%s: the names fit the reminder card", async (locale) => {
  await page.viewport(390, 844);
  for (const view of ["cards", "list"] as const) {
    const { screen } = await renderWithApp(
      <div className="font-sans" style={PHONE}>
        <Cards view={view} />
      </div>,
      { locale },
    );
    expect(cut(screen.container), view).toEqual([]);
    await screen.unmount();
  }
});
