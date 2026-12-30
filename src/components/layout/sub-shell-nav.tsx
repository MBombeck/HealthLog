"use client";

import { useEffect, useRef } from "react";

import { cn } from "@/lib/utils";

/**
 * The section list of a two-column sub-shell (Settings, Admin): pinned beside
 * the content, and a scroller of its own when the list is longer than the
 * window.
 *
 * Its footprint is the grid floor above, so a long list never makes a short
 * section scroll. The list is padded by 1rem above and 3rem below, and the
 * panel fades out over exactly that padding: a list that runs past the panel
 * dissolves at the edge instead of ending in half a row, and at either end of
 * the scroll the fade lies over the padding, so the first and the last entry
 * are whole. The lower fade is taller than one entry (2.5rem with its gap):
 * a shorter one can fall into the gap between two entries, and the list then
 * looks complete while half of it is out of sight. The negative margins take
 * the padding back out of the layout, which keeps the first entry on the
 * heading's grid line, and the pinned offset is the wrapper's `pt-6` less the
 * upper padding.
 *
 * `useSubShellNavReveal` below scrolls the open section into the panel.
 *
 * Kept out of `shell-metrics.ts`: that module is on every page's first load,
 * and this class belongs to the two sub-shells alone.
 */
export const SUB_SHELL_NAV_CLASS =
  "hidden max-h-[calc(100dvh-1.5rem-var(--floating-action-clearance))] overflow-y-auto pt-4 pb-12 [scrollbar-width:thin] [mask-image:linear-gradient(to_bottom,transparent,black_1rem,black_calc(100%-3rem),transparent)] md:sticky md:top-2 md:col-start-1 md:row-span-2 md:row-start-1 md:-mt-4 md:-mb-12 md:block md:self-start";

/**
 * Keeps the open section in sight in a sub-shell's section list
 * (`SUB_SHELL_NAV_CLASS`). The list scrolls on its own when it is longer than
 * the window, so a section near its end would otherwise open with its own
 * entry out of the panel. Scrolls the panel only, never the page.
 */
export function useSubShellNavReveal(activeKey: string | null | undefined) {
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    const nav = ref.current;
    const current = nav?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!nav || !current) return;
    const box = nav.getBoundingClientRect();
    const item = current.getBoundingClientRect();
    // The panel fades over its upper 1rem and its lower 3rem; keep the
    // entry clear of both.
    const top = box.top + 24;
    const bottom = box.bottom - 56;
    if (item.top < top) {
      nav.scrollTop -= top - item.top;
    } else if (item.bottom > bottom) {
      nav.scrollTop += item.bottom - bottom;
    }
  }, [activeKey]);
  return ref;
}

/**
 * What stands above a group in the list: its name, or for the last entry
 * (the page about the app, in both sub-shells) only a line, because a group
 * of one would repeat its entry.
 */
export function SubShellNavGroup({
  group,
  label,
  first = false,
}: {
  group: string;
  label: string | null;
  /** The list opens with this group: no distance above it. */
  first?: boolean;
}) {
  if (!label) {
    return (
      <li
        aria-hidden="true"
        data-slot="sub-shell-nav-group"
        data-group={group}
        className="border-border my-3 border-t"
      />
    );
  }
  return (
    <li
      data-slot="sub-shell-nav-group"
      data-group={group}
      className={cn(
        "text-muted-foreground px-3 pb-1 text-xs font-medium tracking-wide uppercase",
        !first && "pt-4",
      )}
    >
      {label}
    </li>
  );
}
