"use client";

import { useCallback, useState } from "react";

/**
 * Whether an element is at least `rem` wide, for a component that mounts one
 * of two layouts (a table, or a list of cards) and not both.
 *
 * The element's own width, not the window's: a sidebar, a docked panel or a
 * large text size takes room no breakpoint knows about. Where CSS alone can
 * decide, a container query does it without this hook.
 *
 * The width is read before the first paint, so the other layout never
 * flashes. On the server the answer is `true`, the desktop layout.
 */
export function useHasRoom(
  rem: number,
): [ref: (el: HTMLElement | null) => (() => void) | void, hasRoom: boolean] {
  const [hasRoom, setHasRoom] = useState(true);
  const ref = useCallback(
    (el: HTMLElement | null) => {
      if (!el) return;
      const read = () => {
        const width = el.clientWidth;
        // Not laid out (a closed tab panel): keep the last answer.
        if (width === 0) return;
        const root = getComputedStyle(document.documentElement).fontSize;
        setHasRoom(width >= rem * (parseFloat(root) || 16));
      };
      read();
      const observer = new ResizeObserver(read);
      observer.observe(el);
      return () => observer.disconnect();
    },
    [rem],
  );
  return [ref, hasRoom];
}
