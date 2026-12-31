/**
 * The end of a pull arrives also when the page swaps the touched element out
 * under the finger: from then on the browser reports the touch to an element
 * that is no longer in the page, and the disc stayed in the bar for good.
 */
import { beforeEach, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";

import { usePullToRefresh } from "../use-pull-to-refresh";

const onRefresh = vi.fn(async () => undefined);
beforeEach(() => onRefresh.mockClear());

function List({ loaded, disabled }: { loaded: boolean; disabled?: boolean }) {
  const { pullDistance } = usePullToRefresh({ onRefresh, disabled });
  return (
    <div data-pulled={pullDistance}>
      {loaded ? (
        <p key="rows" id="rows">
          rows
        </p>
      ) : (
        <p key="skeleton" id="skeleton">
          loading
        </p>
      )}
    </div>
  );
}

const pulled = () =>
  Number(document.querySelector<HTMLElement>("[data-pulled]")!.dataset.pulled);

function touch(target: Element, type: string, y: number) {
  const event = new Event(type, { bubbles: true });
  Object.defineProperty(event, "touches", {
    value: type === "touchend" ? [] : [{ clientY: y }],
  });
  target.dispatchEvent(event);
}

it("ends a short pull whose element was replaced", async () => {
  const screen = await render(<List loaded={false} />);
  const target = document.getElementById("skeleton")!;
  touch(target, "touchstart", 100);
  touch(target, "touchmove", 140);
  await expect.poll(pulled).toBe(20);

  await screen.rerender(<List loaded />);
  expect(target.isConnected).toBe(false);
  touch(target, "touchmove", 160);
  await expect.poll(pulled).toBe(30);
  touch(target, "touchend", 160);
  await expect.poll(pulled).toBe(0);
  expect(onRefresh).not.toHaveBeenCalled();
});

it("refreshes once after a long pull, and not again for a stray move", async () => {
  await render(<List loaded />);
  const target = document.getElementById("rows")!;
  touch(target, "touchstart", 100);
  touch(target, "touchmove", 300);
  await expect.poll(pulled).toBe(96);
  touch(target, "touchend", 300);
  await expect.poll(pulled).toBe(0);
  expect(onRefresh).toHaveBeenCalledTimes(1);
  touch(target, "touchmove", 340);
  touch(target, "touchend", 340);
  expect(onRefresh).toHaveBeenCalledTimes(1);
  expect(pulled()).toBe(0);
});

it("lets the disc go when it is suspended in the middle of a pull", async () => {
  const screen = await render(<List loaded />);
  const target = document.getElementById("rows")!;
  touch(target, "touchstart", 100);
  touch(target, "touchmove", 140);
  await expect.poll(pulled).toBe(20);
  await screen.rerender(<List loaded disabled />);
  await expect.poll(pulled).toBe(0);
});
