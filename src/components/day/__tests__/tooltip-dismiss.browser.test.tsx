/**
 * On a touch screen a tapped point's tooltip goes away with a tap outside
 * the chart. A real chart in a real browser: the point is held by Recharts,
 * which never releases a click on its own.
 */
import { Line, LineChart, Tooltip, XAxis, YAxis } from "recharts";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { userEvent } from "vitest/browser";

import type { DateKey } from "@/lib/day/contract";

import { renderWithApp } from "../../../../tests/browser/render";
import { useChartDayLinks } from "../chart-day-links";

const DAYS = ["2026-01-01", "2026-01-02", "2026-01-03"] as DateKey[];
const DATA = DAYS.map((day, i) => ({ day, value: i + 1 }));

const onUnder = vi.fn();
const onCoach = vi.fn();

function Chart() {
  const links = useChartDayLinks({ enabled: true, days: DAYS });
  return (
    <>
      <p>Beside the chart</p>
      <button type="button" data-testid="under" onClick={onUnder}>
        Under the Coach button
      </button>
      <button
        type="button"
        data-slot="coach-fab"
        data-testid="coach"
        style={{
          position: "fixed",
          bottom: 0,
          left: 0,
          width: 300,
          height: 60,
        }}
        onClick={onCoach}
      >
        Coach
      </button>
      <div data-testid="plot" {...links.plotProps}>
        <LineChart width={300} height={160} data={DATA}>
          <XAxis dataKey="day" />
          <YAxis width={60} />
          <Line dataKey="value" isAnimationActive={false} />
          <Tooltip
            {...links.tooltipProps}
            content={({ active, activeIndex }) =>
              active ? (
                <div data-testid="tip" data-index={String(activeIndex)}>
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
  onUnder.mockClear();
  onCoach.mockClear();
  vi.restoreAllMocks();
});

it("closes with a tap outside the chart and opens again with a tap", async () => {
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

it("leaves the closing tap to what lies under the hidden Coach button", async () => {
  const { screen } = await renderWithApp(<Chart />);
  const under = screen.getByTestId("under").element() as HTMLElement;
  Object.assign(under.style, { position: "fixed", bottom: "0", left: "0" });
  await userEvent.click(screen.getByTestId("plot"), {
    position: { x: 150, y: 60 },
  });
  await expect.poll(tip).not.toBeNull();

  // A finger rests for a moment: long enough for the page to draw again.
  await userEvent.click(screen.getByTestId("under"), { delay: 120 });
  expect(onUnder).toHaveBeenCalledTimes(1);
  expect(onCoach).not.toHaveBeenCalled();
  await expect.poll(tip).toBeNull();

  await userEvent.click(screen.getByTestId("coach"));
  expect(onCoach).toHaveBeenCalledTimes(1);
});

it("closes after a press that ends without a click", async () => {
  const { screen } = await renderWithApp(<Chart />);
  await userEvent.click(screen.getByTestId("plot"), {
    position: { x: 150, y: 60 },
  });
  await expect.poll(tip).not.toBeNull();
  const beside = screen.getByText("Beside the chart").element();
  beside.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
  beside.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
  await expect.poll(tip).toBeNull();
});

it("stays closed when the next tap hits an axis and no point", async () => {
  const { screen } = await renderWithApp(<Chart />);
  const plot = screen.getByTestId("plot");
  await userEvent.click(plot, { position: { x: 150, y: 60 } });
  await expect.poll(tip).not.toBeNull();
  await userEvent.click(screen.getByText("Beside the chart"));
  await expect.poll(tip).toBeNull();

  await userEvent.click(plot, { position: { x: 20, y: 60 } });
  await new Promise((done) => setTimeout(done, 100));
  expect(tip()).toBeNull();
});

it("shows the arrow keys' point after a dismissal", async () => {
  const { screen } = await renderWithApp(<Chart />);
  const plot = screen.getByTestId("plot");
  await userEvent.click(plot, { position: { x: 290, y: 60 } });
  await expect.poll(tip).not.toBeNull();
  await userEvent.click(screen.getByText("Beside the chart"));
  await expect.poll(tip).toBeNull();

  plot.element().querySelector<SVGElement>("svg.recharts-surface")!.focus();
  await userEvent.keyboard("{ArrowRight}");
  await expect.poll(() => tip()?.getAttribute("data-index")).toBe("1");

  // The next tap takes over again, and a tap beside the chart closes it.
  await userEvent.click(plot, { position: { x: 290, y: 60 } });
  await expect.poll(() => tip()?.getAttribute("data-index")).toBe("2");
  await userEvent.click(screen.getByText("Beside the chart"));
  await expect.poll(tip).toBeNull();
});
