/**
 * On a touch screen a tapped point's tooltip goes away with a press outside
 * the chart. A real chart in a real browser: the point is held by Recharts,
 * which never releases a click on its own.
 */
import { Line, LineChart, Tooltip, XAxis } from "recharts";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { userEvent } from "vitest/browser";

import type { DateKey } from "@/lib/day/contract";

import { renderWithApp } from "../../../../tests/browser/render";
import { useChartDayLinks } from "../chart-day-links";

const DAYS = ["2026-01-01", "2026-01-02", "2026-01-03"] as DateKey[];
const DATA = DAYS.map((day, i) => ({ day, value: i + 1 }));

function Chart() {
  const links = useChartDayLinks({ enabled: true, days: DAYS });
  return (
    <>
      <p>Beside the chart</p>
      <div data-testid="plot" {...links.plotProps}>
        <LineChart width={300} height={160} data={DATA}>
          <XAxis dataKey="day" />
          <Line dataKey="value" isAnimationActive={false} />
          <Tooltip
            {...links.tooltipProps}
            content={({ active, activeIndex }) =>
              active ? (
                <div data-testid="tip">
                  {links.tooltipAction(Number(activeIndex))}
                </div>
              ) : null
            }
          />
        </LineChart>
      </div>
    </>
  );
}

const tip = () => document.querySelector('[data-testid="tip"]');
const coachSteppedAside = () =>
  document.documentElement.hasAttribute("data-chart-day-open");

beforeEach(() => {
  const real = window.matchMedia.bind(window);
  vi.spyOn(window, "matchMedia").mockImplementation((query) => {
    const list = real(query);
    if (query === "(pointer: coarse)")
      Object.defineProperty(list, "matches", { value: true });
    return list;
  });
});
afterEach(() => {
  vi.restoreAllMocks();
});

it("closes with a press outside the chart and opens again with a tap", async () => {
  const { screen } = await renderWithApp(<Chart />);
  const plot = screen.getByTestId("plot");
  await userEvent.click(plot, { position: { x: 150, y: 60 } });
  await expect.poll(tip).not.toBeNull();
  expect(coachSteppedAside()).toBe(true);

  // A second tap on the point keeps it.
  await userEvent.click(plot, { position: { x: 150, y: 60 } });
  expect(tip()).not.toBeNull();

  await userEvent.click(screen.getByText("Beside the chart"));
  await expect.poll(tip).toBeNull();
  expect(coachSteppedAside()).toBe(false);

  await userEvent.click(plot, { position: { x: 150, y: 60 } });
  await expect.poll(tip).not.toBeNull();
});
