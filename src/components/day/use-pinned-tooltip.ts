"use client";

import { useEffect, useState, type RefObject } from "react";

/** A tap's click follows its pointerup at once; a long press has none. */
const NO_CLICK_MS = 400;

/** Did the tap land on the plot itself, not on an axis, a legend or a dot? */
function onPlotArea(plot: HTMLElement, x: number, y: number): boolean {
  // Recharts clips every cartesian chart to its plot area.
  const area = plot.querySelector('clipPath[id^="recharts"] > rect');
  const svg = area?.closest("svg");
  if (!area || !svg) return false;
  const box = svg.getBoundingClientRect();
  const read = (name: string) => Number(area.getAttribute(name));
  const left = box.left + read("x");
  const top = box.top + read("y");
  return (
    x >= left &&
    x <= left + read("width") &&
    y >= top &&
    y <= top + read("height")
  );
}

/**
 * Recharts never lets go of a clicked point: with `trigger="click"` the
 * tooltip stayed until the page was left, and the Coach button stayed hidden
 * with it. So a tap outside the plot dismisses it here, and the next tap on
 * the plot brings it back. `active: false` hides what Recharts still holds.
 *
 * It goes when the tap has ended, not when the finger lands: the Coach button
 * comes back with the dismissal, and earlier it took the click of the very tap
 * that was meant for what lay under it.
 *
 * The held click also outranks the keyboard inside Recharts, so once the
 * arrow keys take over a dismissed chart the tooltip listens to `hover`, where
 * the keyboard's point counts, until the next tap.
 */
export function usePinnedTooltip(plotRef: RefObject<HTMLDivElement | null>) {
  const [tip, setTip] = useState<"untouched" | "pinned" | "dismissed" | "keys">(
    "untouched",
  );
  const shown = tip === "pinned" || tip === "keys";

  useEffect(() => {
    if (!shown) return;
    let outside = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const down = (event: PointerEvent) => {
      clearTimeout(timer);
      outside = !plotRef.current?.contains(event.target as Node);
    };
    const end = () => {
      if (outside) setTip("dismissed");
    };
    const up = () => {
      clearTimeout(timer);
      timer = setTimeout(end, NO_CLICK_MS);
    };
    document.addEventListener("pointerdown", down, true);
    document.addEventListener("pointerup", up, true);
    document.addEventListener("pointercancel", end, true);
    document.addEventListener("click", end, true);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("pointerdown", down, true);
      document.removeEventListener("pointerup", up, true);
      document.removeEventListener("pointercancel", end, true);
      document.removeEventListener("click", end, true);
    };
  }, [shown, plotRef]);

  const takeKeys = () => {
    if (tip !== "dismissed") return;
    // A tap leaves a hovered point behind too, which would win over the keys.
    plotRef.current
      ?.querySelector("svg.recharts-surface")
      ?.dispatchEvent(new MouseEvent("mouseout", { bubbles: true }));
    setTip("keys");
  };

  return {
    dismiss: () => setTip("dismissed"),
    /**
     * Spread on the element around the chart. On the way up, never in the
     * capture phase: React would draw the chart again before the click
     * reached Recharts, and a tap on a bar was lost.
     */
    plotHandlers: {
      onClick: (event: React.MouseEvent<HTMLElement>) => {
        if (onPlotArea(event.currentTarget, event.clientX, event.clientY))
          setTip("pinned");
      },
      onKeyDown: takeKeys,
      onFocus: (event: React.FocusEvent<HTMLElement>) => {
        if (event.target.matches(":focus-visible")) takeKeys();
      },
    },
    /** Spread on `<Tooltip>`. */
    tooltipProps: {
      trigger: tip === "keys" ? ("hover" as const) : ("click" as const),
      ...(tip === "dismissed" && { active: false as const }),
    },
  };
}
