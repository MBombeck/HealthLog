/**
 * A chosen value too long for its box on a phone takes a second line instead
 * of being cut short. A real browser, because the rule is geometry.
 */
import type { ReactNode } from "react";
import { describe, expect, it } from "vitest";
import { page } from "vitest/browser";

import { Calendar } from "@/components/ui/calendar";
import { NativeSelect } from "@/components/ui/native-select";
import { RowValueSelect } from "@/components/ui/row-value";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

import { renderWithApp } from "../../../../tests/browser/render";

const SHORT = "Auto";
const LONG = "Automatically, the way this browser and its language write it";

const BOXES: [string, (text: string) => ReactNode][] = [
  [
    "NativeSelect",
    (text) => (
      <NativeSelect aria-label="box" defaultValue="a">
        <option value="a">{text}</option>
      </NativeSelect>
    ),
  ],
  [
    "RowValueSelect",
    (text) => (
      <RowValueSelect aria-label="box" defaultValue="a">
        <option value="a">{text}</option>
      </RowValueSelect>
    ),
  ],
  [
    "SelectTrigger",
    (text) => (
      <Select defaultValue="a">
        <SelectTrigger aria-label="box" className="w-full">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="a">{text}</SelectItem>
        </SelectContent>
      </Select>
    ),
  ],
];

async function measure(node: ReactNode) {
  const { screen } = await renderWithApp(
    <div style={{ width: 200 }}>{node}</div>,
  );
  const box = screen.getByLabelText("box").element() as HTMLElement;
  const { height, width } = box.getBoundingClientRect();
  const size = { height, width, cut: box.scrollHeight - box.clientHeight };
  await screen.unmount();
  return size;
}

describe("a chosen value too long for its box", () => {
  it.each(BOXES)("wraps in %s", async (_name, box) => {
    await page.viewport(390, 844);
    const short = await measure(box(SHORT));
    const long = await measure(box(LONG));
    expect(long.height).toBeGreaterThan(short.height + 10);
    expect(long.width).toBeLessThanOrEqual(200);
    expect(long.cut).toBeLessThanOrEqual(1);
  });
});

it("keeps the calendar's month and year selects at their compact 32 px", async () => {
  await page.viewport(1280, 800);
  await renderWithApp(<Calendar captionLayout="dropdown" />);
  const heights = [...document.querySelectorAll("select")].map(
    (select) => select.getBoundingClientRect().height,
  );
  expect(heights).toEqual([32, 32]);
});
