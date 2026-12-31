import { expect, it } from "vitest";
import { render } from "vitest-browser-react";

import { I18nProvider } from "@/lib/i18n/context";

import { TooltipDayAction } from "../chart-day";

const Actions = ({ count }: { count: number }) => (
  <I18nProvider initialLocale="en">
    {Array.from({ length: count }, (_, i) => (
      <TooltipDayAction key={i} onOpen={() => {}} />
    ))}
  </I18nProvider>
);

const marked = () =>
  document.documentElement.hasAttribute("data-chart-day-open");

it("marks the page until the last day action is gone", async () => {
  expect(marked()).toBe(false);
  const screen = await render(<Actions count={2} />);
  expect(marked()).toBe(true);
  await screen.rerender(<Actions count={1} />);
  expect(marked()).toBe(true);
  await screen.rerender(<Actions count={0} />);
  expect(marked()).toBe(false);
});
