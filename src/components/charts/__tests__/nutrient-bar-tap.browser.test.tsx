/**
 * A tap on a bar shows that bar's day. The chart builds its data on every
 * render, so a render between the tap and Recharts reading it loses the tap:
 * nothing appeared, or the day tapped before came back.
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { userEvent } from "vitest/browser";

import { renderWithApp } from "../../../../tests/browser/render";
import { NutrientDailyBarChart } from "../nutrient-daily-bar-chart";

const POINTS = [1, 2, 3, 4, 5].map((day) => ({
  key: `2026-01-0${day}`,
  amount: 100 + day,
  count: 1,
}));

const tip = () =>
  document.querySelector('[data-slot="rich-chart-tooltip"]')?.textContent ?? "";
const bars = () => [
  ...document.querySelectorAll<SVGElement>(".recharts-bar-rectangle"),
];

beforeEach(() => {
  const real = window.matchMedia.bind(window);
  vi.spyOn(window, "matchMedia").mockImplementation((query) => {
    const list = real(query);
    if (/pointer: coarse|reduced-motion: reduce/.test(query))
      Object.defineProperty(list, "matches", { value: true });
    return list;
  });
});
afterEach(() => {
  vi.restoreAllMocks();
});

it("shows the tapped bar's day, at first and after a dismissal", async () => {
  const { screen } = await renderWithApp(
    <div style={{ width: 340 }}>
      <p>Beside the chart</p>
      <NutrientDailyBarChart
        points={POINTS}
        bucket="day"
        unit="kcal"
        valueLabel="Energy"
        dayLinks
      />
    </div>,
  );
  await expect.poll(() => bars().length).toBe(5);

  await userEvent.click(bars()[4]!);
  await expect.poll(tip).toContain("105 kcal");
  // The way into the day comes with it.
  expect(
    document.querySelector('[data-slot="chart-tooltip-open-day"]'),
  ).not.toBeNull();

  await userEvent.click(screen.getByText("Beside the chart"));
  await expect.poll(tip).toBe("");

  await userEvent.click(bars()[0]!);
  await expect.poll(tip).toContain("101 kcal");
});
