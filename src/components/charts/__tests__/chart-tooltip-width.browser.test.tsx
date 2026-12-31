/**
 * The tooltip ends inside the chart on a phone. A real browser, because
 * Recharts places it by its measured width.
 */
import { Line, LineChart, Tooltip, XAxis, YAxis } from "recharts";
import { expect, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import { renderWithApp } from "../../../../tests/browser/render";
import { RichChartTooltip } from "../chart-tooltip";

it.each([320, 390])("ends inside the chart at %i px", async (width) => {
  await page.viewport(width, 700);
  // The insets of a metric page's card, and its y axis with a unit.
  const chart = width - 66;
  const { screen } = await renderWithApp(
    <div data-testid="plot" style={{ marginLeft: 33, width: chart }}>
      <LineChart
        width={chart}
        height={200}
        margin={{ left: 0, right: 0 }}
        data={[{ v: 1 }, { v: 2 }, { v: 3 }]}
      >
        <XAxis />
        <YAxis width={84} />
        <Line dataKey="v" isAnimationActive={false} />
        <Tooltip
          isAnimationActive={false}
          content={({ active }) => (
            <RichChartTooltip
              active={active}
              label="09.11.2026–15.11.2026, Wochendurchschnitt, Messungen: 7"
              rows={[
                {
                  name: "Systolisch",
                  value: "118,1 mmHg",
                  color: "red",
                  delta: "−1,1 mmHg vs. dein Mittel",
                },
              ]}
            />
          )}
        />
      </LineChart>
    </div>,
  );
  await userEvent.hover(screen.getByTestId("plot"), {
    position: { x: chart * 0.7, y: 90 },
  });
  const end = () =>
    document
      .querySelector('[data-slot="rich-chart-tooltip"]')
      ?.getBoundingClientRect().right ?? Infinity;
  await expect.poll(end).toBeLessThanOrEqual(width - 33);
});
